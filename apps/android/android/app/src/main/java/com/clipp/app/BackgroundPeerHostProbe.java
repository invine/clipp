package com.clipp.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Handler;
import android.os.IBinder;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;

import java.util.function.BooleanSupplier;

/** Scopes the acceptance-only Node worker to this foreground service instance. */
final class BackgroundPeerHostProbe implements ServiceConnection {
    static final String ACTION_RESULT = "com.clipp.app.background.PEER_HOST_PROBE_RESULT";
    static final String EXTRA_RESULT = "result";
    static final int RUN = 1;
    static final int RESULT = 2;
    private static final int WORKER_FAILURE = 18;
    private static final long TIMEOUT_MS = 25_000L;

    private final Context app;
    private final Handler owner;
    private final BooleanSupplier stillActive;
    private final Messenger receiver;
    private final Runnable timeout = () -> finish(WORKER_FAILURE);
    private boolean bindingRequested;
    private boolean stopped;
    private boolean disconnected;
    private Integer result;

    BackgroundPeerHostProbe(Context context, Handler owner, BooleanSupplier stillActive) {
        this.app = context.getApplicationContext();
        this.owner = owner;
        this.stillActive = stillActive;
        receiver = new Messenger(new Handler(owner.getLooper(), message -> {
            if (!stopped && message.what == RESULT) {
                result = message.arg1;
                if (disconnected) finish(result);
            }
            return true;
        }));
    }

    void start() {
        Intent worker = new Intent().setClassName(app, "com.clipp.app.PeerHostProbeService");
        bindingRequested = true;
        try {
            if (app.bindService(worker, this, Context.BIND_AUTO_CREATE | Context.BIND_IMPORTANT)) {
                owner.postDelayed(timeout, TIMEOUT_MS);
                return;
            }
        } catch (SecurityException | IllegalStateException unavailable) {
            // Treat platform binding failures as a probe result.
        }
        finish(WORKER_FAILURE);
    }

    @Override
    public void onServiceConnected(ComponentName name, IBinder service) {
        if (stopped || !bindingRequested) return;
        Message request = Message.obtain(null, RUN);
        request.replyTo = receiver;
        try {
            new Messenger(service).send(request);
        } catch (RemoteException failure) {
            finish(WORKER_FAILURE);
        }
    }

    @Override
    public void onServiceDisconnected(ComponentName name) {
        // A subsequent opt-in must get a fresh process. Unbind before reporting
        // the result so Android cannot automatically restart the same worker.
        disconnected = true;
        unbind();
        if (result != null) finish(result);
    }

    @Override
    public void onBindingDied(ComponentName name) {
        finish(WORKER_FAILURE);
    }

    @Override
    public void onNullBinding(ComponentName name) {
        finish(WORKER_FAILURE);
    }

    private void finish(int code) {
        if (stopped) return;
        close();
        if (stillActive.getAsBoolean()) {
            app.sendBroadcast(new Intent(ACTION_RESULT)
                .setPackage(app.getPackageName()).putExtra(EXTRA_RESULT, code));
        }
    }

    void close() {
        stopped = true;
        owner.removeCallbacks(timeout);
        unbind();
    }

    private void unbind() {
        if (!bindingRequested) return;
        bindingRequested = false;
        try {
            app.unbindService(this);
        } catch (IllegalArgumentException unavailable) {
            // The platform may have rejected the request before registration.
        }
    }
}
