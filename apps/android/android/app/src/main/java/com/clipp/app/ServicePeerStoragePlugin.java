package com.clipp.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/** Renderer access to the service-aware history. Android keeps one database authority. */
@CapacitorPlugin(name = "ServicePeerStorage")
public final class ServicePeerStoragePlugin extends Plugin {
    private String generation;

    @Override public void load() { generation = NativeIdentityResetFence.generation(); }

    @PluginMethod public void available(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", BuildConfig.SERVICE_PEER_ENGINE);
        call.resolve(result);
    }

    @PluginMethod public void historyGet(PluginCall call) {
        access(call, "history.get");
    }

    @PluginMethod public void historyScan(PluginCall call) {
        access(call, "history.scan");
    }

    @PluginMethod public void historyApply(PluginCall call) {
        access(call, "history.apply");
    }

    @PluginMethod public void historyReset(PluginCall call) {
        resetAccess(call, false);
    }

    @PluginMethod public void historyVerifyEmpty(PluginCall call) {
        resetAccess(call, true);
    }

    private void access(PluginCall call, String method) {
        if (!BuildConfig.SERVICE_PEER_ENGINE) {
            call.reject("peer_history_unavailable");
            return;
        }
        getBridge().execute(() -> {
            try {
                JSONObject result;
                synchronized (NativeIdentityResetFence.LOCK) {
                    if (!generation.equals(NativeIdentityResetFence.generation()))
                        throw new IllegalStateException("identity_runtime_retired");
                    NativeIdentityResetFence.forContext(getContext()).requireOpen();
                    result = history(getContext(), method, call.getData());
                }
                if (result == null) call.resolve();
                else call.resolve(JSObject.fromJSONObject(result));
            } catch (Exception error) {
                call.reject("peer_history_unavailable");
            }
        });
    }

    private void resetAccess(PluginCall call, boolean verifyOnly) {
        if (!BuildConfig.SERVICE_PEER_ENGINE) {
            call.reject("peer_history_unavailable");
            return;
        }
        getBridge().execute(() -> {
            try {
                synchronized (NativeIdentityResetFence.LOCK) {
                    if (!NativeIdentityResetFence.forContext(getContext()).isSealed())
                        throw new IllegalStateException("identity_reset_native_fence_required");
                    ServicePeerHistoryStore store = ServicePeerHistoryStore.forContext(getContext());
                    if (verifyOnly) {
                        if (!store.isEmpty()) throw new IllegalStateException("identity_reset_history_remaining");
                    } else store.reset();
                }
                call.resolve();
            } catch (Exception error) {
                call.reject("peer_history_identity_reset_unconfirmed");
            }
        });
    }

    static JSONObject history(android.content.Context context, String method, JSONObject parameters)
        throws org.json.JSONException {
        ServicePeerHistoryStore store = ServicePeerHistoryStore.forContext(context);
        switch (method) {
            case "history.get": return store.get(parameters);
            case "history.scan": return store.scan(parameters);
            case "history.apply": store.apply(parameters); return null;
            default: throw new IllegalArgumentException("unknown_peer_history_operation");
        }
    }
}
