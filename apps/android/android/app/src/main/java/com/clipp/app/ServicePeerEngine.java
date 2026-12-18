package com.clipp.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Message;
import android.os.Messenger;
import android.os.ParcelFileDescriptor;
import android.os.RemoteException;
import android.util.Log;

import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.Consumer;

final class ServicePeerEngine implements ServiceConnection {
    private static final String TAG = "ClippServicePeerEngine";
    private static final long START_TIMEOUT_MS = 30_000;
    private static final long GRACEFUL_STOP_MS = 5_000;
    private static ServicePeerEngine active;
    private static String inactivePhase = "stopped";

    static ServicePeerEngine active() { return active; }
    static String phase() { return active == null ? inactivePhase : active.phase; }
    static boolean signalActive(String method, JSONObject params) {
        if (active == null) return false;
        active.signal(method, params);
        return true;
    }

    private final Context context;
    private final Handler owner;
    private final ServicePeerNativeOperations nativeOperations;
    private final Consumer<JSONObject> state;
    private final Runnable ready;
    private final Consumer<Boolean> terminated;
    private final Map<String, JSONObject> startupSignals = new LinkedHashMap<>();
    private final List<Runnable> stopCompletions = new ArrayList<>();
    private final Runnable startupTimeout = () -> startupFailed("timeout");
    private final Runnable stopTimeout = this::killWorker;

    private String phase = "starting";
    private boolean bound;
    private boolean sentDescriptor;
    private boolean unexpected;
    private String networkActivity = "active";
    private ServicePeerRpc rpc;
    private IBinder binder;
    private IBinder.DeathRecipient death;

    ServicePeerEngine(Context context, Handler owner, Consumer<JSONObject> state, Runnable ready, Consumer<Boolean> terminated) {
        this.context = context.getApplicationContext();
        this.owner = owner;
        this.nativeOperations = new ServicePeerNativeOperations(this.context);
        this.state = state;
        this.ready = ready;
        this.terminated = terminated;
    }

    void start() {
        if (active != null) throw new IllegalStateException("service_peer_owner_exists");
        active = this;
        reportPhase("starting");
        Intent intent = new Intent(context, ServicePeerEngineWorker.class);
        try {
            bound = true;
            if (!context.bindService(intent, this, Context.BIND_AUTO_CREATE | Context.BIND_IMPORTANT)) {
                failed();
                return;
            }
        } catch (SecurityException | IllegalStateException error) {
            failed();
            return;
        }
        owner.postDelayed(startupTimeout, START_TIMEOUT_MS);
    }

    @Override
    public void onServiceConnected(ComponentName name, IBinder remote) {
        if (active != this || !"starting".equals(phase) || sentDescriptor) return;
        binder = remote;
        death = () -> owner.post(this::workerDied);
        ParcelFileDescriptor[] pair = null;
        try {
            binder.linkToDeath(death, 0);
            pair = ParcelFileDescriptor.createSocketPair();
            rpc = new ServicePeerRpc(pair[0], owner, this::dispatch, this::channelLost);
            pair[0] = null; // Ownership transferred to the channel.
            Message request = Message.obtain(null, ServicePeerEngineWorker.START);
            Bundle data = new Bundle();
            data.putParcelable(ServicePeerEngineWorker.SOCKET, pair[1]);
            request.setData(data);
            sentDescriptor = true;
            new Messenger(binder).send(request);
            com.getcapacitor.JSObject params = new com.getcapacitor.JSObject();
            params.put("appVersion", TroubleshootingLogsPlugin.packageVersion(context));
            params.put("networkActivity", networkActivity);
            if (!BuildConfig.SERVICE_PEER_RELAY_TRANSPORT.isEmpty())
                params.put("relayTransport", BuildConfig.SERVICE_PEER_RELAY_TRANSPORT);
            rpc.request("start", params, (result, error) -> {
                if (!"starting".equals(phase)) return;
                if (error != null) {
                    startupFailed(error);
                    return;
                }
                owner.removeCallbacks(startupTimeout);
                Log.i(TAG, "owner_ready");
                reportPhase("running");
                for (Map.Entry<String, JSONObject> signal : startupSignals.entrySet())
                    signal(signal.getKey(), signal.getValue());
                startupSignals.clear();
                ready.run();
            });
        } catch (RemoteException | IOException error) {
            failed();
        } finally {
            if (pair != null) {
                for (ParcelFileDescriptor fd : pair) {
                    if (fd != null) try { fd.close(); } catch (IOException ignored) {}
                }
            }
        }
    }

    @Override
    public void onServiceDisconnected(ComponentName name) {
        if (binder == null || !binder.isBinderAlive()) workerDied();
    }

    @Override
    public void onBindingDied(ComponentName name) {
        if (binder == null || !binder.isBinderAlive()) workerDied();
        else failed();
    }

    @Override
    public void onNullBinding(ComponentName name) { failed(); }

    void invoke(String method, JSONObject params, ServicePeerRpc.Completion done) {
        if (!"running".equals(phase) || rpc == null) {
            done.complete(null, "service_peer_owner_unavailable");
            return;
        }
        rpc.request(method, params, done);
    }

    void setNetworkActivity(String activity, boolean routeChanged) {
        if ("stopping".equals(phase) || (activity.equals(networkActivity) && !routeChanged)) return;
        networkActivity = activity;
        if (rpc == null) return;
        // Dispatch during startup too, so a changed route can be applied before dials start.
        com.getcapacitor.JSObject params = new com.getcapacitor.JSObject();
        params.put("activity", activity);
        params.put("routeChanged", routeChanged);
        rpc.request("networkActivity", params, (result, error) -> {});
    }

    void signal(String method, JSONObject params) {
        if ("starting".equals(phase)) {
            startupSignals.put(method, params);
        } else if ("running".equals(phase) && rpc != null) {
            rpc.request(method, params, (result, error) -> {});
        }
    }

    void stop(Runnable complete) {
        if (active != this) {
            complete.run();
            return;
        }
        stopCompletions.add(complete);
        if ("stopping".equals(phase)) return;
        boolean canStopGracefully = "running".equals(phase) && rpc != null;
        reportPhase("stopping");
        owner.removeCallbacks(startupTimeout);
        if (!sentDescriptor || binder == null || !binder.isBinderAlive()) {
            finish();
            return;
        }
        if (canStopGracefully) {
            owner.postDelayed(stopTimeout, GRACEFUL_STOP_MS);
            rpc.request("stop", new JSONObject(), (result, error) -> {
                if (error != null) killWorker();
            });
        } else killWorker();
    }

    private void dispatch(String method, JSONObject parameters, ServicePeerRpc.Completion reply) {
        if (active != this) {
            reply.complete(null, "service_peer_owner_unavailable");
            return;
        }
        if ("event".equals(method)) {
            String name = parameters.optString("name");
            JSONObject data = parameters.optJSONObject("data");
            if ("state".equals(name) && data != null) state.accept(data);
            if ("changed".equals(name)) ServicePeerEnginePlugin.notifyChanged();
            if ("relayTransport".equals(name) && data != null) {
                String transport = data.optString("transport");
                if ("wss".equals(transport) || "webrtc_direct".equals(transport))
                    Log.i(TAG, "authenticated_relay_transport=" + transport);
            }
            if ("restartRequired".equals(name)) owner.post(this::failed);
            reply.complete(null, null);
            return;
        }
        nativeOperations.dispatch(method, parameters, value -> reply.complete(value, null), error -> reply.complete(null, error));
    }

    private void startupFailed(String reason) {
        Log.w(TAG, "startup_failed=" + (reason.matches("[a-z0-9_-]{1,80}") ? reason : "unknown"));
        failed();
    }

    private void failed() {
        if (active != this || "stopping".equals(phase)) return;
        unexpected = true;
        stop(() -> {});
    }

    private void channelLost() {
        if (active != this) return;
        if ("stopping".equals(phase)) killWorker();
        else failed();
    }

    private void killWorker() {
        if (active != this) return;
        if (binder == null || !binder.isBinderAlive()) {
            finish();
            return;
        }
        try {
            new Messenger(binder).send(Message.obtain(null, ServicePeerEngineWorker.TERMINATE));
        } catch (RemoteException error) {
            if (!binder.isBinderAlive()) finish();
        }
    }

    private void workerDied() {
        if (active != this) return;
        if (!"stopping".equals(phase)) unexpected = true;
        finish();
    }

    private void finish() {
        if (active != this) return;
        // Once a descriptor may have been delivered, only process death releases
        // this Device Identity for the renderer.
        if (sentDescriptor && binder != null && binder.isBinderAlive()) return;
        owner.removeCallbacks(startupTimeout);
        owner.removeCallbacks(stopTimeout);
        active = null;
        inactivePhase = unexpected ? "failed" : "stopped";
        if (binder != null && death != null) {
            try { binder.unlinkToDeath(death, 0); } catch (java.util.NoSuchElementException ignored) {}
        }
        if (bound) {
            bound = false;
            try { context.unbindService(this); } catch (IllegalArgumentException ignored) {}
        }
        if (rpc != null) rpc.close();
        nativeOperations.close();
        terminated.accept(unexpected);
        for (Runnable completion : stopCompletions) completion.run();
        stopCompletions.clear();
        ServicePeerEnginePlugin.notifyOwnership(inactivePhase);
    }

    private void reportPhase(String value) {
        phase = value;
        ServicePeerEnginePlugin.notifyOwnership(value);
    }
}
