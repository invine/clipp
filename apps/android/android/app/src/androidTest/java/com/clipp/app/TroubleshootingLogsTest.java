package com.clipp.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.AtomicFile;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.io.IOException;
import java.util.Locale;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

@RunWith(AndroidJUnit4.class)
public final class TroubleshootingLogsTest {
    private static final String LEVEL_KEY = "clipp-android:logLevel";

    private Context isolatedContext() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());
        return context;
    }

    @Test
    public void repeatedSharesGrantOneFreshReadOnlyUri() throws Exception {
        Context context = isolatedContext();
        Uri first = TroubleshootingLogsPlugin.writeShare(context, "first report", 0);
        Uri second = TroubleshootingLogsPlugin.writeShare(context, "second report", 0);
        assertNotEquals(first, second);

        Intent share = TroubleshootingLogsPlugin.reportShareIntent(second);
        assertEquals("text/plain", share.getType());
        assertEquals(Intent.ACTION_SEND, share.getAction());
        assertEquals(second, share.getParcelableExtra(Intent.EXTRA_STREAM));
        assertEquals(second, share.getClipData().getItemAt(0).getUri());
        assertEquals(1, share.getClipData().getItemCount());
        assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, share.getFlags());

        try (InputStream input = context.getContentResolver().openInputStream(second)) {
            ByteArrayOutputStream contents = new ByteArrayOutputStream();
            byte[] buffer = new byte[256];
            for (int count; (count = input.read(buffer)) != -1;) contents.write(buffer, 0, count);
            assertEquals("second report", new String(contents.toByteArray(), StandardCharsets.UTF_8));
        }
        try (InputStream ignored = context.getContentResolver().openInputStream(first)) {
            fail("retired URI still resolves");
        } catch (FileNotFoundException expected) {
            assertEquals(1, new File(context.getCacheDir(), "troubleshooting-share").list().length);
        }
    }

    @Test
    public void wideV1IncidentSnapshotSurvivesReopenAndRejectedReplacement() throws Exception {
        Context context = isolatedContext();
        File file = File.createTempFile("incident-budget-fixture-", ".json", context.getNoBackupFilesDir());
        AtomicFile log = new AtomicFile(file);
        try {
            JSONArray lead = new JSONArray();
            JSONObject trigger = new JSONObject()
                .put("phase", "trigger")
                .put("trigger", "renewal_scheduled")
                .put("scheduledAt", 1796323800000L)
                .put("sessionExpiresAt", 1796324699000L);
            for (int i = 0; i < 18; i++) lead.put(row(trigger));
            JSONArray later = new JSONArray();
            for (int i = 0; i < 24; i++) later.put(row(new JSONObject()
                .put("phase", "retry_scheduled").put("reason", "credential_storage_unavailable")));
            JSONObject incident = new JSONObject()
                .put("onset", 1796323801000L)
                .put("lead", lead)
                .put("prompt", row(new JSONObject().put("phase", "sign_in_required").put("reason", "relay_refused_refresh")))
                .put("later", later)
                .put("resolution", row(new JSONObject().put("phase", "authenticated")));

            JSONArray relays = new JSONArray();
            for (int i = 0; i < 150; i++) {
                relays.put(new JSONObject()
                    .put("locator", String.format(Locale.ROOT, "%064x", i))
                    .put("reference", String.format(Locale.ROOT, "eb635ea0-0355-46e6-89ee-%012x", i))
                    .put("lead", new JSONArray())
                    .put("incidents", new JSONArray().put(incident).put(incident).put(incident)));
            }
            String originalV1 = new JSONObject()
                .put("salt", "2ee5686b-e3a0-48e8-9f95-d70569656681").put("relays", relays).toString();
            assertTrue(originalV1.length() > 2 * 1024 * 1024);
            String legacyV1 = new JSONObject(originalV1).put("relays", new JSONArray().put(relays.getJSONObject(0))).toString();
            Files.write(file.toPath(), legacyV1.getBytes(StandardCharsets.UTF_8));
            assertEquals(legacyV1, TroubleshootingLogsPlugin.readIncidentSnapshot(new AtomicFile(file)));
            TroubleshootingLogsPlugin.writeIncidentSnapshot(log, originalV1);
            assertEquals(originalV1, TroubleshootingLogsPlugin.readIncidentSnapshot(new AtomicFile(file)));

            relays.getJSONObject(0).put("lead", new JSONArray().put("X".repeat(70_000)));
            try {
                TroubleshootingLogsPlugin.writeIncidentSnapshot(log, new JSONObject(originalV1).put("relays", relays).toString());
                fail("one oversized relay record was accepted");
            } catch (IOException expected) {
                assertEquals(originalV1, TroubleshootingLogsPlugin.readIncidentSnapshot(new AtomicFile(file)));
            }
        } finally {
            log.delete();
        }
    }

    private JSONObject row(JSONObject event) throws Exception {
        return new JSONObject()
            .put("at", 1796323801000L)
            .put("attempt", "047a6cae-6ff6-4a73-8985-b20808fcb024")
            .put("event", event);
    }

    @Test
    public void sharesCombinedReportBeyondGeneralBudgetWhenIncidentScopesArePresent() throws Exception {
        Context context = isolatedContext();
        String report = "R".repeat(8 * 1024 * 1024 + 1);
        try {
            TroubleshootingLogsPlugin.writeShare(context, report, 0);
            fail("the general report allowance was exceeded");
        } catch (IOException expected) {
            // A combined report can contain this length when it carries retained incidents.
        }
        Uri uri = TroubleshootingLogsPlugin.writeShare(context, report, 1);
        try (InputStream input = context.getContentResolver().openInputStream(uri)) {
            byte[] buffer = new byte[4096];
            int bytes = 0;
            for (int count; (count = input.read(buffer)) != -1;) bytes += count;
            assertEquals(report.length(), bytes);
        }
    }

    @Test
    public void excludedNativeRowsNeitherRotateReportEvidenceNorChangeReportCounters() throws Exception {
        Context context = isolatedContext();
        SharedPreferences settings = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        String previous = settings.getString(LEVEL_KEY, null);
        BackgroundContinuityDiagnostics writer = new BackgroundContinuityDiagnostics(context);
        writer.clearForTesting();
        try {
            settings.edit().putString(LEVEL_KEY, "\"warn\"").commit();
            writer.recordHeartbeatTransition(BackgroundContinuityDiagnostics.HeartbeatTransition.EXPIRED);
            for (int i = 0; i <= BackgroundContinuityDiagnostics.MAX_EVENTS; i++) {
                writer.recordPendingActionCount(i);
            }

            JSONObject report = new BackgroundContinuityDiagnostics(context).troubleshootingSnapshot();
            assertEquals(1, report.getJSONArray("entries").length());
            assertEquals("expired", report.getJSONArray("entries").getJSONObject(0).getString("value"));
            assertEquals(0, report.getLong("rotated"));
            assertEquals(0, report.getLong("agedOut"));
            assertEquals(0, report.getLong("dropped"));
            JSONArray continuity = new JSONObject(writer.exportJson()).getJSONArray("events");
            assertEquals(BackgroundContinuityDiagnostics.MAX_EVENTS, continuity.length());
            assertEquals("pending_action_count", continuity.getJSONObject(0).getString("event"));
        } finally {
            writer.clearForTesting();
            SharedPreferences.Editor restore = settings.edit();
            if (previous == null) restore.remove(LEVEL_KEY);
            else restore.putString(LEVEL_KEY, previous);
            restore.commit();
        }
    }

    @Test
    public void captureLevelAppliesAtRecordingAndPreservesEarlierNativeEvents() throws Exception {
        Context context = isolatedContext();
        SharedPreferences settings = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        String previous = settings.getString(LEVEL_KEY, null);
        BackgroundContinuityDiagnostics writer = new BackgroundContinuityDiagnostics(context);
        writer.clearForTesting();
        try {
            settings.edit().remove(LEVEL_KEY).commit();
            writer.recordServiceTransition(BackgroundContinuityDiagnostics.ServiceTransition.RUNNING);
            writer.recordEnvironmentSnapshot();
            settings.edit().putString(LEVEL_KEY, "\"debug\"").commit();
            writer.recordEnvironmentSnapshot();
            settings.edit().putString(LEVEL_KEY, "\"warn\"").commit();
            writer.recordServiceTransition(BackgroundContinuityDiagnostics.ServiceTransition.DESTROYED);
            writer.recordObservedFailure(BackgroundContinuityDiagnostics.FailureReason.HEARTBEAT_EXPIRED);

            JSONObject report = new BackgroundContinuityDiagnostics(context).troubleshootingSnapshot();
            JSONArray entries = report.getJSONArray("entries");
            assertEquals(3, entries.length());
            assertEquals("service_transition", entries.getJSONObject(0).getString("event"));
            assertEquals("environment_snapshot", entries.getJSONObject(1).getString("event"));
            assertEquals("observed_background_failure", entries.getJSONObject(2).getString("event"));
            assertTrue(entries.getJSONObject(0).has("version"));
            assertFalse(report.toString().contains("manufacturer"));
            assertFalse(report.toString().contains("model"));
            assertEquals(5, new JSONObject(writer.exportJson()).getJSONArray("events").length());
        } finally {
            writer.clearForTesting();
            SharedPreferences.Editor restore = settings.edit();
            if (previous == null) restore.remove(LEVEL_KEY);
            else restore.putString(LEVEL_KEY, previous);
            restore.commit();
        }
    }
}
