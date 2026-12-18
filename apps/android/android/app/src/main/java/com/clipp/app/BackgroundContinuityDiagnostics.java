package com.clipp.app;

import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.PowerManager;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * Bounded, local-only lifecycle evidence for the Android background experiment.
 * Every writer is typed so Clip values and identity/protocol material have no
 * path into the diagnostic schema.
 */
final class BackgroundContinuityDiagnostics {
    static final int MAX_EVENTS = 512;
    private static final int LIMITED_FAILURE_THRESHOLD = 3;
    private static final String PREFERENCES = "clipp_background_continuity_diagnostics";
    private static final String EVENTS = "events";
    private static final String REPORT_EVENTS = "reportEvents";
    private static final int MAX_EVENT_BYTES = 128 * 1024;
    // Both rings and their metadata share the native 256 KiB allocation.
    private static final int MAX_REPORT_EVENT_BYTES = 126 * 1024;
    private static final long MAX_EVENT_AGE = 7L * 24 * 60 * 60 * 1_000;
    private static final String AGED_OUT = "reportAgedOut";
    private static final String ROTATED = "reportRotated";
    private static final String DROPPED = "reportDropped";
    private static final String LEGACY_AGED_OUT = "continuityAgedOut";
    private static final String LEGACY_ROTATED = "continuityRotated";
    private static final String LEGACY_DROPPED = "continuityDropped";
    private static final String REPORT_ELIGIBLE = "reportEligible";
    private static final String VERSION = "version";
    private static final Set<String> EVENT_NAMES = new HashSet<>(Arrays.asList(
        "service_transition", "heartbeat_transition", "lifecycle_transition",
        "connection_transition", "pending_action_count", "pending_application_presence",
        "clipboard_capture_eligibility", "notification_availability", "environment_snapshot",
        "observed_background_failure"
    ));
    private static final Set<String> EVENT_VALUES = new HashSet<>(Arrays.asList(
        "start_requested", "stop_requested", "running", "stopped_by_user",
        "stopped_runtime_lost", "stopped_task_removed", "destroyed", "awaiting",
        "healthy", "expired", "notification_stop", "notification_pause", "notification_resume",
        "task_removed", "boot_completed", "boot_reconnect_offered", "connected",
        "waiting", "reconnecting", "paused", "disconnected", "heartbeat_expired"
    ));
    private static final String FAILURE_COUNT = "observedBackgroundFailureCount";
    private static final String RECONNECT_STARTED_AT = "reconnectStartedAt";
    private static final String LAST_CONNECTION_STATE = "lastConnectionState";
    private static final String LAST_CONNECTED_COUNT = "lastConnectedCount";
    private static final Object LOCK = new Object();
    private static boolean storageUnconfirmed;
    private static boolean continuityStorageUnconfirmed;

    enum ServiceTransition {
        START_REQUESTED("start_requested"),
        STOP_REQUESTED("stop_requested"),
        RUNNING("running"),
        STOPPED_BY_USER("stopped_by_user"),
        STOPPED_RUNTIME_LOST("stopped_runtime_lost"),
        STOPPED_TASK_REMOVED("stopped_task_removed"),
        DESTROYED("destroyed");

        private final String wireValue;

        ServiceTransition(String wireValue) {
            this.wireValue = wireValue;
        }
    }

    enum HeartbeatTransition {
        AWAITING("awaiting"),
        HEALTHY("healthy"),
        EXPIRED("expired");

        private final String wireValue;

        HeartbeatTransition(String wireValue) {
            this.wireValue = wireValue;
        }
    }

    enum LifecycleTransition {
        NOTIFICATION_STOP("notification_stop"),
        NOTIFICATION_PAUSE("notification_pause"),
        NOTIFICATION_RESUME("notification_resume"),
        TASK_REMOVED("task_removed"),
        BOOT_COMPLETED("boot_completed"),
        BOOT_RECONNECT_OFFERED("boot_reconnect_offered");

        private final String wireValue;

        LifecycleTransition(String wireValue) {
            this.wireValue = wireValue;
        }
    }

    enum FailureReason {
        HEARTBEAT_EXPIRED("heartbeat_expired");

        private final String wireValue;

        FailureReason(String wireValue) {
            this.wireValue = wireValue;
        }
    }

    private final Context context;
    private final SharedPreferences preferences;

    BackgroundContinuityDiagnostics(Context context) {
        this.context = context.getApplicationContext();
        this.preferences = this.context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    void recordServiceTransition(ServiceTransition state) {
        synchronized (LOCK) {
            if (
                state == ServiceTransition.START_REQUESTED
                    || state == ServiceTransition.STOPPED_BY_USER
                    || state == ServiceTransition.STOPPED_RUNTIME_LOST
                    || state == ServiceTransition.STOPPED_TASK_REMOVED
                    || state == ServiceTransition.DESTROYED
            ) {
                preferences.edit().remove(RECONNECT_STARTED_AT).commit();
            }
            appendLocked(valueEvent("service_transition", state.wireValue));
        }
    }

    void recordHeartbeatTransition(HeartbeatTransition state) {
        append(valueEvent("heartbeat_transition", state.wireValue));
    }

    void recordLifecycleTransition(LifecycleTransition state) {
        append(valueEvent("lifecycle_transition", state.wireValue));
    }

    void recordConnectionTransition(BackgroundContinuityConnectionState state, int connectedCount) {
        synchronized (LOCK) {
            String wireState = state.wireValue;
            int safeCount = Math.max(0, connectedCount);
            String previousState = preferences.getString(LAST_CONNECTION_STATE, null);
            int previousCount = preferences.getInt(LAST_CONNECTED_COUNT, -1);
            if (wireState.equals(previousState) && safeCount == previousCount) return;

            long now = System.currentTimeMillis();
            Long reconnectDurationMs = null;
            SharedPreferences.Editor editor = preferences.edit()
                .putString(LAST_CONNECTION_STATE, wireState)
                .putInt(LAST_CONNECTED_COUNT, safeCount);
            if (state == BackgroundContinuityConnectionState.RECONNECTING && !preferences.contains(RECONNECT_STARTED_AT)) {
                editor.putLong(RECONNECT_STARTED_AT, now);
            } else if (state == BackgroundContinuityConnectionState.CONNECTED && preferences.contains(RECONNECT_STARTED_AT)) {
                reconnectDurationMs = Math.max(0L, now - preferences.getLong(RECONNECT_STARTED_AT, now));
                editor.remove(RECONNECT_STARTED_AT);
            } else if (state != BackgroundContinuityConnectionState.RECONNECTING) {
                editor.remove(RECONNECT_STARTED_AT);
            }
            editor.commit();

            JSONObject event = event("connection_transition");
            put(event, "value", wireState);
            put(event, "count", safeCount);
            if (reconnectDurationMs != null) put(event, "durationMs", reconnectDurationMs);
            appendLocked(event);
        }
    }

    void recordPendingActionCount(int count) {
        JSONObject event = event("pending_action_count");
        put(event, "count", Math.max(0, count));
        append(event);
    }

    void recordPendingApplication(boolean present) {
        JSONObject event = event("pending_application_presence");
        put(event, "present", present);
        append(event);
    }

    void recordCaptureEligibility(boolean eligible) {
        JSONObject event = event("clipboard_capture_eligibility");
        put(event, "eligible", eligible);
        append(event);
    }

    void recordNotificationAvailability(boolean available) {
        JSONObject event = event("notification_availability");
        put(event, "available", available);
        append(event);
    }

    void recordEnvironmentSnapshot() {
        JSONObject event = event("environment_snapshot");
        copyEnvironmentFields(environment(), event);
        append(event);
    }

    void recordObservedFailure(FailureReason reason) {
        synchronized (LOCK) {
            int failures = preferences.getInt(FAILURE_COUNT, 0) + 1;
            preferences.edit().putInt(FAILURE_COUNT, failures).commit();
            appendLocked(valueEvent("observed_background_failure", reason.wireValue));
        }
    }

    JSONObject statusJson() {
        int failures = preferences.getInt(FAILURE_COUNT, 0);
        JSONObject status = new JSONObject();
        put(status, "observedBackgroundFailureCount", failures);
        put(status, "supportState", failures >= LIMITED_FAILURE_THRESHOLD ? "limited" : "unqualified");
        put(status, "batteryOptimizationGuidance", failures >= LIMITED_FAILURE_THRESHOLD);
        return status;
    }

    JSONObject troubleshootingSnapshot() {
        synchronized (LOCK) {
            JSONArray reportEntries = readTroubleshootingRing(REPORT_EVENTS);
            JSONArray continuityEntries = readTroubleshootingRing(EVENTS);
            JSONObject snapshot = new JSONObject();
            put(snapshot, "entries", combinedEvents(reportEntries, continuityEntries));
            put(snapshot, "historyIncomplete", storageUnconfirmed || continuityStorageUnconfirmed);
            put(snapshot, "exportedAt", System.currentTimeMillis());
            put(snapshot, "environment", environment());
            JSONObject status = statusJson();
            put(snapshot, "observedBackgroundFailureCount", status.optInt("observedBackgroundFailureCount"));
            put(snapshot, "supportState", status.optString("supportState"));
            // A row previously kept in both rings may be aged out from each.
            put(snapshot, "agedOut", Math.max(readRingCounter(AGED_OUT), readRingCounter(LEGACY_AGED_OUT)));
            put(snapshot, "rotated", readRingCounter(ROTATED) + readRingCounter(LEGACY_ROTATED));
            put(snapshot, "dropped", Math.max(readRingCounter(DROPPED), readRingCounter(LEGACY_DROPPED)));
            return snapshot;
        }
    }

    private long readRingCounter(String key) {
        try {
            return preferences.getLong(key, 0);
        } catch (ClassCastException unavailable) {
            return 0;
        }
    }

    private JSONArray readTroubleshootingRing(String key) {
        try {
            return retainedEvents(key, null);
        } catch (RuntimeException unavailable) {
            if (REPORT_EVENTS.equals(key)) storageUnconfirmed = true;
            else continuityStorageUnconfirmed = true;
            return new JSONArray();
        }
    }

    private static JSONArray combinedEvents(JSONArray report, JSONArray continuity) {
        ArrayList<JSONObject> combined = new ArrayList<>();
        ArrayList<JSONObject> versionlessContinuity = new ArrayList<>();
        Map<String, Integer> unmatchedByObservation = new HashMap<>();
        Map<String, Integer> unmatchedByVersion = new HashMap<>();
        for (int index = 0; index < report.length(); index++) {
            JSONObject row = report.optJSONObject(index);
            String key = observationKey(row);
            unmatchedByObservation.merge(key, 1, Integer::sum);
            unmatchedByVersion.merge(key + "|" + row.optString(VERSION), 1, Integer::sum);
            combined.add(row);
        }
        for (int index = 0; index < continuity.length(); index++) {
            JSONObject row = continuity.optJSONObject(index);
            row.remove(REPORT_ELIGIBLE);
            String version = row.optString(VERSION);
            if (version.isEmpty()) {
                versionlessContinuity.add(row);
                continue;
            }
            String key = observationKey(row);
            if (consumeMatch(unmatchedByVersion, key + "|" + version)) {
                consumeMatch(unmatchedByObservation, key);
            } else combined.add(row);
        }
        // Match the old rows lacking a version only after matching exact copies.
        for (JSONObject row : versionlessContinuity) {
            if (!consumeMatch(unmatchedByObservation, observationKey(row))) combined.add(row);
        }
        combined.sort(Comparator.comparingLong(row -> row.optLong("timestamp")));
        JSONArray entries = new JSONArray();
        for (JSONObject entry : combined) entries.put(entry);
        return entries;
    }

    private static boolean consumeMatch(Map<String, Integer> unmatched, String key) {
        int count = unmatched.getOrDefault(key, 0);
        if (count == 0) return false;
        if (count == 1) unmatched.remove(key);
        else unmatched.put(key, count - 1);
        return true;
    }

    private static String observationKey(JSONObject row) {
        JSONObject observation = validatedEvent(row);
        observation.remove(VERSION);
        observation.remove(REPORT_ELIGIBLE);
        return observation.toString();
    }

    void clearForTesting() {
        synchronized (LOCK) {
            preferences.edit().clear().commit();
            storageUnconfirmed = false;
            continuityStorageUnconfirmed = false;
        }
    }

    private JSONObject environment() {
        PowerManager power = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        ActivityManager activity = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        JSONObject environment = new JSONObject();
        put(environment, "androidApiLevel", Build.VERSION.SDK_INT);
        put(environment, "androidRelease", Build.VERSION.RELEASE);
        put(environment, "manufacturer", Build.MANUFACTURER);
        put(environment, "model", Build.MODEL);
        put(environment, "powerSaveMode", power != null && power.isPowerSaveMode());
        put(
            environment,
            "ignoringBatteryOptimizations",
            power != null && power.isIgnoringBatteryOptimizations(context.getPackageName())
        );
        put(environment, "backgroundRestricted", activity != null && Build.VERSION.SDK_INT >= 28 && activity.isBackgroundRestricted());
        return environment;
    }

    private static void copyEnvironmentFields(JSONObject source, JSONObject target) {
        for (String key : new String[] {
            "androidApiLevel",
            "powerSaveMode",
            "ignoringBatteryOptimizations",
            "backgroundRestricted"
        }) {
            put(target, key, source.opt(key));
        }
    }

    private static JSONObject valueEvent(String name, String value) {
        JSONObject event = event(name);
        put(event, "value", value);
        return event;
    }

    private static JSONObject event(String name) {
        JSONObject event = new JSONObject();
        put(event, "timestamp", System.currentTimeMillis());
        put(event, "event", name);
        return event;
    }

    private void append(JSONObject event) {
        synchronized (LOCK) {
            appendLocked(event);
        }
    }

    private void appendLocked(JSONObject event) {
        try {
            put(event, VERSION, TroubleshootingLogsPlugin.packageVersion(context));
        } catch (RuntimeException ignored) {
            // Version metadata is optional when the package manager is unavailable.
        }
        try {
            if (includeInTroubleshooting(event)) {
                retainedEvents(REPORT_EVENTS, event);
            } else if (!preferences.contains(REPORT_EVENTS) || storageUnconfirmed) {
                retainedEvents(REPORT_EVENTS, null);
            }
        } catch (RuntimeException ignored) {
            storageUnconfirmed = true;
        }
        try {
            retainedEvents(EVENTS, event);
        } catch (RuntimeException ignored) {
            continuityStorageUnconfirmed = true;
            // This local recorder remains best effort and independent of report storage.
        }
    }

    private boolean includeInTroubleshooting(JSONObject event) {
        // The Capacitor Preferences write is the Android Settings authority.
        String selected = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE)
            .getString("clipp-android:logLevel", "\"info\"");
        String name = event.optString("event");
        boolean debug = name.equals("environment_snapshot");
        boolean warning = name.equals("observed_background_failure") ||
            (name.equals("heartbeat_transition") && event.optString("value").equals("expired"));
        if ("\"error\"".equals(selected)) return false;
        if ("\"warn\"".equals(selected)) return warning;
        return "\"debug\"".equals(selected) || !debug;
    }

    private JSONArray retainedEvents(String key, JSONObject next) {
        boolean report = key.equals(REPORT_EVENTS);
        boolean migrate = report && !preferences.contains(REPORT_EVENTS);
        long now = System.currentTimeMillis();
        String agedOutKey = report ? AGED_OUT : LEGACY_AGED_OUT;
        String rotatedKey = report ? ROTATED : LEGACY_ROTATED;
        String droppedKey = report ? DROPPED : LEGACY_DROPPED;
        long agedOut = preferences.getLong(agedOutKey, 0);
        long rotated = preferences.getLong(rotatedKey, 0);
        long dropped = preferences.getLong(droppedKey, 0);
        String raw = preferences.getString(migrate ? EVENTS : key, "[]");
        JSONArray current;
        try {
            if (raw.length() > 2 * MAX_EVENT_BYTES) throw new JSONException("diagnostic_record_too_large");
            current = new JSONArray(raw);
        } catch (JSONException ignored) {
            current = new JSONArray();
            if (!migrate) dropped++;
        }
        ArrayList<JSONObject> events = new ArrayList<>();
        for (int index = 0; index < current.length(); index += 1) {
            JSONObject event = validatedEvent(current.optJSONObject(index));
            if (event == null) {
                if (!migrate) dropped++;
                continue;
            }
            if (report) {
                if (migrate && !event.optBoolean(REPORT_ELIGIBLE, true)) continue;
                event.remove(REPORT_ELIGIBLE);
            }
            if (event.optLong("timestamp") <= now - MAX_EVENT_AGE) agedOut++;
            else events.add(event);
        }
        if (next != null) events.add(next);
        events.sort(Comparator.comparingLong(event -> event.optLong("timestamp")));
        int limit = report ? MAX_REPORT_EVENT_BYTES : MAX_EVENT_BYTES;
        int bytes = 2;
        int first = events.size();
        while (first > 0 && events.size() - first < MAX_EVENTS) {
            int rowSize = events.get(first - 1).toString().getBytes(StandardCharsets.UTF_8).length;
            if (bytes + rowSize + 1 > limit) break;
            first--;
            bytes += rowSize + 1;
        }
        rotated += first;
        JSONArray bounded = new JSONArray();
        for (int index = first; index < events.size(); index++) bounded.put(events.get(index));
        String encoded = bounded.toString();
        boolean unconfirmed = report ? storageUnconfirmed : continuityStorageUnconfirmed;
        if (next != null || migrate || !encoded.equals(raw) || unconfirmed) {
            boolean committed = preferences.edit().putString(key, encoded)
                .putLong(agedOutKey, agedOut)
                .putLong(rotatedKey, rotated)
                .putLong(droppedKey, dropped)
                .commit();
            if (report) storageUnconfirmed = !committed;
            else continuityStorageUnconfirmed = !committed;
        }
        return bounded;
    }

    private static JSONObject validatedEvent(JSONObject input) {
        if (input == null || !EVENT_NAMES.contains(input.optString("event"))) return null;
        long timestamp = input.optLong("timestamp", -1);
        if (timestamp <= 0) return null;
        JSONObject safe = new JSONObject();
        put(safe, "timestamp", timestamp);
        put(safe, "event", input.optString("event"));
        String value = input.optString("value");
        if (EVENT_VALUES.contains(value)) put(safe, "value", value);
        for (String key : new String[] { "count", "durationMs", "androidApiLevel" }) {
            long number = input.optLong(key, -1);
            if (number >= 0 && number <= MAX_EVENT_AGE) put(safe, key, number);
        }
        for (String key : new String[] {
            "present", "eligible", "available", "powerSaveMode",
            "ignoringBatteryOptimizations", "backgroundRestricted", REPORT_ELIGIBLE
        }) {
            Object flag = input.opt(key);
            if (flag instanceof Boolean) put(safe, key, flag);
        }
        String version = input.optString(VERSION);
        if (version.matches("\\d{1,6}(?:\\.\\d{1,6}){1,3}(?:[-+][a-zA-Z0-9.-]{1,32})?"))
            put(safe, VERSION, version);
        return safe;
    }

    private static void put(JSONObject target, String key, Object value) {
        try {
            target.put(key, value);
        } catch (JSONException error) {
            throw new IllegalStateException("diagnostic_serialization_failed", error);
        }
    }
}
