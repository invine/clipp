package com.clipp.app;

import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.lang.ref.WeakReference;

@CapacitorPlugin(name = "ServicePeerEngine")
public final class ServicePeerEnginePlugin extends Plugin {
    private static WeakReference<ServicePeerEnginePlugin> observer = new WeakReference<>(null);
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    public void load() { observer = new WeakReference<>(this); }

    @Override
    protected void handleOnDestroy() {
        if (observer.get() == this) observer.clear();
        super.handleOnDestroy();
    }

    static boolean supported() {
        if (!BuildConfig.SERVICE_PEER_ENGINE || Build.VERSION.SDK_INT < 31) return false;
        for (String abi : Build.SUPPORTED_ABIS) if ("arm64-v8a".equals(abi)) return true;
        return false;
    }

    @PluginMethod
    public void available(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", supported());
        call.resolve(result);
    }

    @PluginMethod
    public void state(PluginCall call) {
        main.post(() -> call.resolve(ownershipState(ServicePeerEngine.phase())));
    }

    @PluginMethod
    public void invoke(PluginCall call) {
        if (!supported()) {
            call.reject("service_peer_unavailable");
            return;
        }
        main.post(() -> {
            ServicePeerEngine current = ServicePeerEngine.active();
            JSONObject args = call.getData();
            if (current == null || call.getString("method") == null) {
                call.reject("service_peer_owner_unavailable");
                return;
            }
            current.invoke("invoke", args, (value, error) -> {
                if (error != null) call.reject(error);
                else {
                    JSObject result = new JSObject();
                    result.put("value", value == null ? JSONObject.NULL : value);
                    call.resolve(result);
                }
            });
        });
    }

    static void notifyChanged() {
        ServicePeerEnginePlugin current = observer.get();
        if (current != null) current.notifyListeners("changed", new JSObject());
    }

    static void notifyOwnership(String phase) {
        ServicePeerEnginePlugin current = observer.get();
        if (current != null) current.notifyListeners("ownershipChanged", ownershipState(phase));
    }

    private static JSObject ownershipState(String phase) {
        JSObject state = new JSObject();
        state.put("phase", phase);
        return state;
    }
}
