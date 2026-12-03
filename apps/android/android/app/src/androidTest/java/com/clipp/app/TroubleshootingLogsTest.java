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
import java.nio.charset.StandardCharsets;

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
        Uri first = TroubleshootingLogsPlugin.writeShare(context, "first report");
        Uri second = TroubleshootingLogsPlugin.writeShare(context, "second report");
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
