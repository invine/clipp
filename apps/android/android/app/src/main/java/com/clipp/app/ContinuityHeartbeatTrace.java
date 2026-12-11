package com.clipp.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class ContinuityHeartbeatTrace {
    static final String TICK_AT_MS = "tickAtMs";
    private static final int NATIVE_LIMIT = 128;
    private static final int WEBVIEW_LIMIT = 120;
    private static final Object LOCK = new Object();

    enum Stage {
        ACTIVITY_CREATED, ACTIVITY_STARTED, ACTIVITY_RESUMED, ACTIVITY_PAUSED,
        ACTIVITY_STOPPED, ACTIVITY_DESTROYED, RENDERER_CRASHED, RENDERER_KILLED,
        RENDERER_UNRESPONSIVE, RENDERER_RESPONSIVE, BRIDGE_RECEIVED, BRIDGE_FENCED,
        SERVICE_START_REJECTED, SERVICE_HEARTBEAT_RECEIVED, WATCHDOG_ARMED,
        HEARTBEAT_APPLIED, WATCHDOG_EXPIRED
    }

    static void record(Context context, Stage stage, long tickAtMs) {
        record(context, stage, tickAtMs, -1);
    }

    static void record(Context context, Stage stage, long tickAtMs, long heartbeatAgeMs) {
        if (!BuildConfig.CONTINUITY_TRACE) return;
        JSONObject entry = new JSONObject();
        try {
            entry.put("stage", stage.name());
            entry.put("timestamp", System.currentTimeMillis());
            entry.put("elapsedRealtimeMs", SystemClock.elapsedRealtime());
            entry.put("uptimeMs", SystemClock.uptimeMillis());
            if (tickAtMs > 0) entry.put(TICK_AT_MS, tickAtMs);
            if (heartbeatAgeMs >= 0) entry.put("heartbeatAgeMs", heartbeatAgeMs);
            PowerManager power = context.getSystemService(PowerManager.class);
            if (power != null && (stage == Stage.ACTIVITY_STOPPED
                || stage == Stage.WATCHDOG_ARMED || stage == Stage.HEARTBEAT_APPLIED
                || stage == Stage.WATCHDOG_EXPIRED)) {
                entry.put("interactive", power.isInteractive());
                entry.put("deviceIdle", power.isDeviceIdleMode());
                if (Build.VERSION.SDK_INT >= 33) entry.put("lightDeviceIdle", power.isDeviceLightIdleMode());
            }
            synchronized (LOCK) {
                SharedPreferences preferences = preferences(context);
                JSONArray previous = nativeEntries(preferences);
                JSONArray retained = new JSONArray();
                for (int index = Math.max(0, previous.length() - NATIVE_LIMIT + 1); index < previous.length(); index++) {
                    retained.put(previous.getJSONObject(index));
                }
                retained.put(entry);
                SharedPreferences.Editor write = preferences.edit().putString("events", retained.toString());
                // The default Capacitor renderer-exit behavior may terminate the app immediately.
                if (stage == Stage.RENDERER_CRASHED || stage == Stage.RENDERER_KILLED) write.commit();
                else write.apply();
            }
        } catch (JSONException ignored) {
            // Diagnostic capture cannot change runtime behavior.
        }
    }

    static JSONObject export(Context context, JSONArray webView) throws JSONException {
        synchronized (LOCK) {
            return new JSONObject()
                .put("schemaVersion", 1)
                .put("native", nativeEntries(preferences(context)))
                .put("webView", validatedWebViewEntries(webView));
        }
    }

    static JSONArray validatedWebViewEntries(JSONArray input) throws JSONException {
        JSONArray result = new JSONArray();
        if (input == null) return result;
        for (int index = Math.max(0, input.length() - WEBVIEW_LIMIT); index < input.length(); index++) {
            JSONObject entry = input.optJSONObject(index);
            if (entry == null) continue;
            String stage = entry.optString("stage");
            if (!stage.equals("timer_tick") && !stage.equals("bridge_send")
                && !stage.equals("bridge_resolved") && !stage.equals("bridge_rejected")) continue;
            long timestamp = entry.optLong("timestamp", 0);
            long tickAtMs = entry.optLong(TICK_AT_MS, 0);
            if (timestamp <= 0 || tickAtMs <= 0) continue;
            JSONObject sanitized = new JSONObject()
                .put("stage", stage)
                .put("timestamp", timestamp)
                .put(TICK_AT_MS, tickAtMs);
            for (String field : new String[] { "visible", "focused" }) {
                if (entry.opt(field) instanceof Boolean) sanitized.put(field, entry.getBoolean(field));
            }
            result.put(sanitized);
        }
        return result;
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("clipp_continuity_heartbeat_trace", Context.MODE_PRIVATE);
    }

    private static JSONArray nativeEntries(SharedPreferences preferences) {
        try {
            return new JSONArray(preferences.getString("events", "[]"));
        } catch (JSONException ignored) {
            return new JSONArray();
        }
    }
}
