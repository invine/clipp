package com.clipp.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import com.capacitorjs.plugins.clipboard.Clipboard;
import com.capacitorjs.plugins.clipboard.ClipboardData;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** Gives the private Node process access to the app-process Android authorities. */
final class ServicePeerNativeOperations {
    private static final int MAX_PREFERENCE_BYTES = 1024 * 1024;
    private final Context context;
    private final NativeIdentityResetFence fence;
    private final String generation;
    private final IdentityResetPersistence preferences;
    private final ManagedRelayCredentialStore relayCredentials;
    private final Handler mainThread = new Handler(Looper.getMainLooper());
    private final ThreadPoolExecutor storageRequests = new ThreadPoolExecutor(
        1, 1, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(64));
    private final ThreadPoolExecutor relayRequests = new ThreadPoolExecutor(
        2, 2, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(16));
    private boolean closed;

    ServicePeerNativeOperations(Context context) {
        this.context = context.getApplicationContext();
        fence = NativeIdentityResetFence.forContext(this.context);
        generation = NativeIdentityResetFence.generation();
        preferences = IdentityResetPersistence.forContext(this.context);
        relayCredentials = new ManagedRelayCredentialStore(this.context);
    }

    void dispatch(String method, JSONObject params, Consumer<JSONObject> resolve, Consumer<String> reject) {
        Runnable operation = () -> run(method, params, resolve, reject);
        if (isRelayHttp(method)) {
            try {
                relayRequests.execute(operation);
            } catch (RejectedExecutionException unavailable) {
                reject.accept("relay_request_not_sent");
            }
        } else if ("clipboard.read".equals(method) || "clipboard.write".equals(method) ||
            "continuity.showExplicitTextFeedback".equals(method) || "relay.openBrowser".equals(method)) {
            if (!mainThread.post(operation)) reject.accept("peer_native_operation_unavailable");
        } else {
            try {
                storageRequests.execute(operation);
            } catch (RejectedExecutionException unavailable) {
                reject.accept("peer_native_operation_unavailable");
            }
        }
    }

    void close() {
        synchronized (NativeIdentityResetFence.LOCK) { closed = true; }
        relayRequests.shutdownNow();
        storageRequests.shutdownNow();
    }

    private void run(String method, JSONObject params, Consumer<JSONObject> resolve, Consumer<String> reject) {
        JSONObject result;
        try {
            if (isRelayHttp(method)) {
                synchronized (NativeIdentityResetFence.LOCK) { requireAdmission(); }
                result = relayHttp(method, params);
                synchronized (NativeIdentityResetFence.LOCK) { requireAdmission(); }
            } else {
                synchronized (NativeIdentityResetFence.LOCK) {
                    requireAdmission();
                    result = dispatchAdmitted(method, params);
                }
            }
        } catch (Rejected | ManagedRelayPlugin.RelayExchangeException error) {
            reject.accept(error.getMessage());
            return;
        } catch (Exception error) {
            reject.accept("peer_native_operation_unavailable");
            return;
        }
        resolve.accept(result);
    }

    private void requireAdmission() throws Rejected {
        if (closed || !generation.equals(NativeIdentityResetFence.generation()) || fence.isBlocked()) {
            throw new Rejected("identity_runtime_retired");
        }
    }

    private JSONObject dispatchAdmitted(String method, JSONObject params) throws Exception {
        switch (method) {
            case "preferences.get":
                return object("value", preferences.get(preferenceKey(params, true)));
            case "preferences.set":
                String key = preferenceKey(params, false);
                String value = string(params, "value");
                if (value == null || value.getBytes(StandardCharsets.UTF_8).length > MAX_PREFERENCE_BYTES)
                    throw new Rejected("invalid_peer_preference_value");
                preferences.set(key, value);
                return null;
            case "preferences.remove":
                preferences.remove(preferenceKey(params, false));
                return null;
            case "relay.readCredential":
                return readCredential(endpoint(params));
            case "relay.writeCredential":
                writeCredential(endpoint(params), string(params, "credential"));
                return null;
            case "relay.eraseCredential":
                eraseCredential(endpoint(params));
                return null;
            case "relay.openBrowser":
                Uri uri = ManagedRelayPlugin.browserUri(string(params, "url"));
                if (uri == null) throw new Rejected("invalid_browser_url");
                try {
                    if (!MainActivity.openRelayBrowser(uri)) throw new Rejected("custom_tab_unavailable");
                } catch (RuntimeException error) {
                    throw new Rejected("custom_tab_unavailable");
                }
                return null;
            case "clipboard.read":
                if (!MainActivity.isClipboardCaptureEligible()) throw new Rejected("clipboard_capture_ineligible");
                ClipboardData clip = new Clipboard(context).read();
                if (clip == null || clip.getValue() == null) throw new Rejected("clipboard_read_unavailable");
                return new JSONObject().put("type", clip.getType()).put("value", clip.getValue());
            case "clipboard.write":
                return writeClipboard(params);
            case "diagnostics.read":
                return object("value", TroubleshootingLogsPlugin.readServicePeerSnapshot(context));
            case "diagnostics.write":
                TroubleshootingLogsPlugin.writeServicePeerSnapshot(context, string(params, "value"));
                return null;
            case "history.get":
            case "history.scan":
            case "history.apply":
                return ServicePeerStoragePlugin.history(context, method, params);
            case "continuity.getPlatformInfo":
                return platformInfo();
            case "continuity.showExplicitTextFeedback":
                showExplicitTextFeedback(string(params, "state"));
                return null;
            case "continuity.getExplicitTextActions":
                return object("actions", new ExplicitTextIngressStore(context).actionsJson());
            case "continuity.prepareExplicitTextAction":
                prepareExplicitTextAction(params);
                return null;
            case "continuity.completeExplicitTextAction":
                String actionId = string(params, "actionId");
                if (actionId == null || !new ExplicitTextIngressStore(context).complete(actionId))
                    throw new Rejected("explicit_text_action_completion_failed");
                return null;
            case "continuity.getPendingClipboardApplication":
                return object("clipId", new PendingClipboardApplicationStore(context).read());
            case "continuity.setPendingClipboardApplication":
                String clipId = string(params, "clipId");
                if (clipId == null || !new PendingClipboardApplicationStore(context).write(clipId))
                    throw new Rejected("pending_clipboard_application_persistence_failed");
                return null;
            case "continuity.clearPendingClipboardApplication":
                if (!new PendingClipboardApplicationStore(context).clear())
                    throw new Rejected("pending_clipboard_application_clear_failed");
                return null;
            default:
                throw new Rejected("unknown_peer_native_operation");
        }
    }

    private JSONObject writeClipboard(JSONObject params) throws Rejected {
        String text = string(params, "string");
        if (text == null || !new Clipboard(context).write(string(params, "label"), text).isSuccess())
            throw new Rejected("clipboard_write_unavailable");
        return null;
    }

    private JSONObject platformInfo() throws org.json.JSONException {
        BackgroundContinuityDiagnostics diagnostics = new BackgroundContinuityDiagnostics(context);
        SharedPreferences settings = BackgroundContinuityService.preferences(context);
        boolean notifications = BackgroundContinuityService.notificationsAvailable(context);
        JSONObject health = diagnostics.statusJson();
        return new JSONObject()
            .put("apiLevel", Build.VERSION.SDK_INT)
            .put("enabledPersistenceKnown", BackgroundContinuityService.enabledPersistenceKnown())
            .put("enabled", settings.getBoolean(BackgroundContinuityService.ENABLED, false))
            .put("userStopped", settings.getBoolean(BackgroundContinuityService.USER_STOPPED, false))
            .put("serviceRunning", BackgroundContinuityService.isRunning())
            .put("actionToken", nullable(BackgroundContinuityService.currentActionToken()))
            .put("notificationAvailability", notifications ? "available" : "blocked")
            .put("observedBackgroundFailureCount", health.optInt("observedBackgroundFailureCount"))
            .put("supportState", health.optString("supportState"))
            .put("batteryOptimizationGuidance", health.optBoolean("batteryOptimizationGuidance"));
    }

    private void showExplicitTextFeedback(String state) {
        int message = "accepted".equals(state) ? R.string.explicit_text_accepted :
            ("queued".equals(state) ? R.string.explicit_text_queued : R.string.explicit_text_failed);
        Toast.makeText(context, message, Toast.LENGTH_SHORT).show();
    }

    private static boolean isRelayHttp(String method) {
        return "relay.postToken".equals(method) || "relay.getTokenCapability".equals(method) ||
            "relay.getDiscovery".equals(method);
    }

    private static JSONObject relayHttp(String method, JSONObject params) throws Exception {
        String endpoint = endpoint(params);
        if ("relay.postToken".equals(method)) {
            String form = string(params, "form");
            if (!ManagedRelayPlugin.validTokenForm(form)) throw new Rejected("invalid_token_form");
            return ManagedRelayPlugin.exchange(endpoint, "/oauth/token", "POST", form, null);
        }
        if ("relay.getTokenCapability".equals(method)) {
            return ManagedRelayPlugin.exchange(endpoint, "/oauth/token", "GET", null, null);
        }
        String token = string(params, "accessToken");
        if (!ManagedRelayPlugin.validAccessToken(token)) throw new Rejected("invalid_access_token");
        return ManagedRelayPlugin.exchange(endpoint, "/v1/relay", "GET", null, token);
    }

    private JSONObject readCredential(String endpoint) throws Rejected {
        try {
            ManagedRelayCredentialStore.ReadResult result = relayCredentials.readResult(endpoint);
            return object("credential", result.credential).put("lost", result.lost);
        } catch (Exception error) {
            throw new Rejected("credential_read_failed");
        }
    }

    private void writeCredential(String endpoint, String value) throws Rejected {
        try {
            relayCredentials.write(endpoint, value);
        } catch (Exception error) {
            throw new Rejected("credential_save_failed");
        }
    }

    private void eraseCredential(String endpoint) throws Rejected {
        try {
            relayCredentials.erase(endpoint);
        } catch (Exception error) {
            throw new Rejected("credential_erase_failed");
        }
    }

    private void prepareExplicitTextAction(JSONObject params) throws Rejected {
        String actionId = string(params, "actionId");
        String clipId = string(params, "clipId");
        Long capturedAt = safeInteger(params, "capturedAt");
        Long sharingLifetimeMs = safeInteger(params, "sharingLifetimeMs");
        if (actionId == null || clipId == null || capturedAt == null || sharingLifetimeMs == null ||
            sharingLifetimeMs <= 0 || sharingLifetimeMs > 2_592_000_000L)
            throw new Rejected("invalid_explicit_text_action");
        if (!new ExplicitTextIngressStore(context).prepare(actionId, clipId, capturedAt, sharingLifetimeMs))
            throw new Rejected("explicit_text_action_persistence_failed");
    }

    private static String endpoint(JSONObject params) throws Rejected {
        String endpoint = string(params, "discoveryUrl");
        if (!ManagedRelayPlugin.validEndpoint(endpoint)) throw new Rejected("invalid_discovery_url");
        return endpoint;
    }

    private static String preferenceKey(JSONObject params, boolean reading) throws Rejected {
        String key = string(params, "key");
        if (key == null || !key.startsWith(NativeIdentityResetFence.PREFIX) ||
            key.length() <= NativeIdentityResetFence.PREFIX.length() || key.length() > 255 ||
            NativeIdentityResetFence.MARKER.equals(key))
            throw new Rejected("invalid_peer_preference_key");
        String journal = NativeIdentityResetFence.JOURNAL;
        if (key.startsWith(journal) &&
            !(reading && (key.equals(journal) || key.equals(journal + "Receipt") || key.equals(journal + "Completed"))))
            throw new Rejected("invalid_peer_preference_key");
        return key;
    }

    private static String string(JSONObject value, String field) {
        Object raw = value.opt(field);
        return raw instanceof String ? (String) raw : null;
    }

    private static Long safeInteger(JSONObject value, String field) {
        Object raw = value.opt(field);
        if (!(raw instanceof Number)) return null;
        double number = ((Number) raw).doubleValue();
        if (!Double.isFinite(number) || number != Math.rint(number) || Math.abs(number) > 9_007_199_254_740_991d)
            return null;
        return (long) number;
    }

    private static JSONObject object(String key, Object value) throws org.json.JSONException {
        return new JSONObject().put(key, nullable(value));
    }

    private static Object nullable(Object value) { return value == null ? JSONObject.NULL : value; }

    private static final class Rejected extends Exception {
        Rejected(String code) { super(code); }
    }
}
