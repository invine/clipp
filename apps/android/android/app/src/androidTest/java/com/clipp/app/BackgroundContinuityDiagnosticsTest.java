package com.clipp.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static com.clipp.app.BackgroundContinuityConnectionState.CONNECTED;
import static com.clipp.app.BackgroundContinuityConnectionState.RECONNECTING;
import static com.clipp.app.BackgroundContinuityDiagnostics.FailureReason.HEARTBEAT_EXPIRED;
import static com.clipp.app.BackgroundContinuityDiagnostics.HeartbeatTransition.EXPIRED;
import static com.clipp.app.BackgroundContinuityDiagnostics.ServiceTransition.DESTROYED;
import static com.clipp.app.BackgroundContinuityDiagnostics.ServiceTransition.RUNNING;
import static com.clipp.app.BackgroundContinuityDiagnostics.ServiceTransition.STOPPED_TASK_REMOVED;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.Set;
import java.util.HashSet;
import java.util.Iterator;

@RunWith(AndroidJUnit4.class)
public final class BackgroundContinuityDiagnosticsTest {
    private BackgroundContinuityDiagnostics diagnostics;

    @Before
    public void setUp() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());
        diagnostics = new BackgroundContinuityDiagnostics(context);
        diagnostics.clearForTesting();
    }

    @After
    public void tearDown() {
        if (diagnostics == null) return;
        diagnostics.clearForTesting();
    }

    @Test
    public void exportIsBoundedAndUsesOnlyThePrivacyReviewedSchema() throws Exception {
        for (int index = 0; index < 600; index += 1) {
            diagnostics.recordServiceTransition(index % 2 == 0 ? RUNNING : DESTROYED);
        }
        diagnostics.recordHeartbeatTransition(EXPIRED);
        diagnostics.recordConnectionTransition(RECONNECTING, 0);
        diagnostics.recordConnectionTransition(CONNECTED, 2);
        diagnostics.recordPendingActionCount(3);
        diagnostics.recordPendingApplication(true);
        diagnostics.recordCaptureEligibility(false);
        diagnostics.recordNotificationAvailability(false);
        diagnostics.recordEnvironmentSnapshot();

        JSONObject exported = diagnostics.troubleshootingSnapshot();
        JSONArray events = exported.getJSONArray("entries");

        assertTrue(events.length() >= BackgroundContinuityDiagnostics.MAX_EVENTS);
        assertTrue(events.length() <= 2 * BackgroundContinuityDiagnostics.MAX_EVENTS);
        assertEquals(
            Set.of(
                "agedOut",
                "rotated",
                "dropped",
                "exportedAt",
                "historyIncomplete",
                "environment",
                "observedBackgroundFailureCount",
                "supportState",
                "entries"
            ),
            keys(exported)
        );
        assertEquals(
            Set.of(
                "androidApiLevel",
                "androidRelease",
                "manufacturer",
                "model",
                "powerSaveMode",
                "ignoringBatteryOptimizations",
                "backgroundRestricted"
            ),
            keys(exported.getJSONObject("environment"))
        );
        Set<String> allowedEventKeys = Set.of(
            "timestamp",
            "version",
            "event",
            "value",
            "count",
            "durationMs",
            "present",
            "eligible",
            "available",
            "androidApiLevel",
            "androidRelease",
            "manufacturer",
            "model",
            "powerSaveMode",
            "ignoringBatteryOptimizations",
            "backgroundRestricted"
        );
        for (int index = 0; index < events.length(); index += 1) {
            assertTrue(allowedEventKeys.containsAll(keys(events.getJSONObject(index))));
        }

        String raw = exported.toString();
        assertFalse(raw.contains("clipContent"));
        assertFalse(raw.contains("rawShareIntent"));
        assertFalse(raw.contains("privateKey"));
        assertFalse(raw.contains("signature"));
        assertFalse(raw.contains("peerId"));
        assertFalse(raw.contains("deviceName"));
        assertFalse(raw.contains("localDeviceAlias"));
        assertFalse(raw.contains("protocolFrame"));
        assertWebViewTraceIsBoundedAndSanitized();
    }

    @Test
    public void repeatedObservedFailuresMarkTheConfigurationLimitedAndEnableGuidance() throws Exception {
        diagnostics.recordObservedFailure(HEARTBEAT_EXPIRED);
        diagnostics.recordObservedFailure(HEARTBEAT_EXPIRED);

        JSONObject beforeThreshold = diagnostics.statusJson();
        assertEquals(2, beforeThreshold.getInt("observedBackgroundFailureCount"));
        assertEquals("unqualified", beforeThreshold.getString("supportState"));
        assertFalse(beforeThreshold.getBoolean("batteryOptimizationGuidance"));

        diagnostics.recordObservedFailure(HEARTBEAT_EXPIRED);

        JSONObject limited = diagnostics.statusJson();
        assertEquals(3, limited.getInt("observedBackgroundFailureCount"));
        assertEquals("limited", limited.getString("supportState"));
        assertTrue(limited.getBoolean("batteryOptimizationGuidance"));
    }

    @Test
    public void upgradedReportKeepsDistinctEventsAndGatesHeartbeatTrace() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        SharedPreferences legacy = context.getSharedPreferences("clipp_background_continuity_diagnostics", Context.MODE_PRIVATE);
        long timestamp = System.currentTimeMillis() - 20;
        JSONObject running = new JSONObject().put("timestamp", timestamp).put("event", "service_transition")
            .put("value", "running").put("privateKey", "seeded-secret");
        JSONObject reconnected = new JSONObject().put("timestamp", timestamp).put("event", "connection_transition")
            .put("value", "connected").put("count", 1).put("durationMs", 1500);
        JSONObject reportCopy = new JSONObject(running.toString()).put("version", "1.0.5");
        JSONObject versionedContinuity = new JSONObject(running.toString()).put("version", "1.0.6");
        JSONObject waiting = new JSONObject().put("timestamp", timestamp).put("event", "connection_transition")
            .put("value", "waiting").put("count", 0).put("version", "1.0.5");
        assertTrue(legacy.edit()
            .putString("events", new JSONArray().put(running).put(versionedContinuity).put(reconnected).toString())
            .putString("reportEvents", new JSONArray().put(reportCopy).put(waiting).toString())
            .commit());

        ContinuityHeartbeatTrace.record(context, ContinuityHeartbeatTrace.Stage.BRIDGE_RECEIVED, timestamp);
        JSONArray webTrace = new JSONArray().put(new JSONObject().put("stage", "timer_tick").put("timestamp", timestamp)
            .put("tickAtMs", timestamp).put("rawShareIntent", "seeded-secret"));
        JSONObject snapshot = TroubleshootingLogsPlugin.continuitySnapshot(context, webTrace);
        JSONArray entries = snapshot.getJSONArray("entries");
        assertEquals(4, entries.length());
        assertFalse(snapshot.getBoolean("historyIncomplete"));
        assertEquals("running", entries.getJSONObject(0).getString("value"));
        assertEquals("1.0.5", entries.getJSONObject(0).getString("version"));
        assertEquals("waiting", entries.getJSONObject(1).getString("value"));
        assertEquals("running", entries.getJSONObject(2).getString("value"));
        assertEquals("1.0.6", entries.getJSONObject(2).getString("version"));
        assertEquals("connected", entries.getJSONObject(3).getString("value"));
        assertEquals(1500, entries.getJSONObject(3).getLong("durationMs"));
        assertFalse(snapshot.toString().contains("seeded-secret"));
        assertFalse(legacy.getString("events", "").contains("seeded-secret"));
        assertFalse(legacy.getString("reportEvents", "").contains("seeded-secret"));
        assertEquals(BuildConfig.CONTINUITY_TRACE, snapshot.has("heartbeatTrace"));
        if (BuildConfig.CONTINUITY_TRACE) {
            JSONObject trace = snapshot.getJSONObject("heartbeatTrace");
            assertTrue(trace.getJSONArray("native").toString().contains("BRIDGE_RECEIVED"));
            assertEquals("timer_tick", trace.getJSONArray("webView").getJSONObject(0).getString("stage"));
        }
    }

    @Test
    public void anUnreadableReportRingPreservesContinuityEventsAndCurrentSettings() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        SharedPreferences prefs = context.getSharedPreferences("clipp_background_continuity_diagnostics", Context.MODE_PRIVATE);
        diagnostics.recordObservedFailure(HEARTBEAT_EXPIRED);
        assertTrue(prefs.edit().putInt("reportEvents", 42).commit());

        JSONObject snapshot = diagnostics.troubleshootingSnapshot();
        assertTrue(snapshot.getBoolean("historyIncomplete"));
        assertEquals(1, snapshot.getInt("observedBackgroundFailureCount"));
        assertTrue(snapshot.getJSONObject("environment").has("powerSaveMode"));
        assertEquals("observed_background_failure",
            snapshot.getJSONArray("entries").getJSONObject(0).getString("event"));
    }

    private static void assertWebViewTraceIsBoundedAndSanitized() throws Exception {
        JSONArray input = new JSONArray();
        for (int index = 1; index <= 120; index++) {
            input.put(new JSONObject().put("stage", "timer_tick").put("timestamp", index)
                .put("tickAtMs", index).put("visible", true).put("unexpected", "discard this"));
        }
        input.put(new JSONObject().put("stage", "unknown").put("timestamp", 121).put("tickAtMs", 121));
        input.put(new JSONObject().put("stage", "bridge_resolved").put("timestamp", 122).put("tickAtMs", 0));

        JSONArray sanitized = ContinuityHeartbeatTrace.validatedWebViewEntries(input);
        assertEquals(118, sanitized.length());
        assertEquals(3, sanitized.getJSONObject(0).getLong("tickAtMs"));
        assertEquals(Set.of("stage", "timestamp", "tickAtMs", "visible"), keys(sanitized.getJSONObject(0)));
    }

    @Test
    public void reconnectDurationDoesNotSpanStoppedSessions() throws Exception {
        diagnostics.recordConnectionTransition(RECONNECTING, 0);
        diagnostics.recordServiceTransition(STOPPED_TASK_REMOVED);
        diagnostics.recordConnectionTransition(CONNECTED, 1);

        JSONArray events = diagnostics.troubleshootingSnapshot().getJSONArray("entries");
        JSONObject connected = events.getJSONObject(events.length() - 1);
        assertEquals("connected", connected.getString("value"));
        assertFalse(connected.has("durationMs"));
    }

    private static Set<String> keys(JSONObject object) {
        Set<String> result = new HashSet<>();
        Iterator<String> keys = object.keys();
        while (keys.hasNext()) result.add(keys.next());
        return result;
    }
}
