package com.clipp.app;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.util.AtomicFile;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "TroubleshootingLogs")
public final class TroubleshootingLogsPlugin extends Plugin {
    // Allow old snapshots to be loaded before applying the current producer budgets.
    private static final int LEGACY_WEBVIEW_BYTES = (5 * 1024 - 256) * 1024;
    private static final int SERVICE_PEER_BYTES = 256 * 1024;
    private static final int TRACE_BYTES = BuildConfig.CONTINUITY_TRACE ? 64 * 1024 : 0;
    private static final int WEBVIEW_WRITE_BYTES = LEGACY_WEBVIEW_BYTES - SERVICE_PEER_BYTES - TRACE_BYTES;
    // Three incident windows plus the lead buffer contain at most 156 bounded rows
    // per relay. 48 KiB covers their worst-case JSON and formatted report sizes.
    private static final int INCIDENT_RELAY_BYTES = 48 * 1024;
    private static final int GENERAL_REPORT_BYTES = 8 * 1024 * 1024;
    private static final Pattern LOCAL_REFERENCE = Pattern.compile(
        "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}");
    private static final Pattern LOCATOR = Pattern.compile("[a-f0-9]{64}");
    private static final long SHARE_LIFETIME_MS = 15 * 60 * 1_000;
    private static final Object LOCK = new Object();
    private static volatile String version;

    static String packageVersion(Context context) {
        String current = version;
        if (current != null) return current;
        try {
            current = context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException ignored) {
            current = "unknown";
        }
        if (current == null) current = "unknown";
        version = current;
        return current;
    }

    @Override
    public void load() {
        synchronized (LOCK) {
            try {
                pruneShares(getContext(), System.currentTimeMillis() - SHARE_LIFETIME_MS);
            } catch (IOException | RuntimeException ignored) {
                // An unavailable cache cannot prevent app startup.
            }
        }
    }

    @PluginMethod
    public void packageVersion(PluginCall call) {
        JSObject result = new JSObject();
        result.put("version", packageVersion(getContext()));
        result.put("continuityTraceEnabled", BuildConfig.CONTINUITY_TRACE);
        call.resolve(result);
    }

    private AtomicFile localLog(String filename) {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), filename));
    }

    @PluginMethod
    public void readIncidents(PluginCall call) {
        try {
            respondWithSnapshot(call, readIncidentSnapshot(localLog("troubleshooting-incidents-v1.json")));
        } catch (IOException | RuntimeException error) {
            call.reject("diagnostic_storage_unavailable");
        }
    }

    @PluginMethod
    public void writeIncidents(PluginCall call) {
        try {
            writeIncidentSnapshot(localLog("troubleshooting-incidents-v1.json"), call.getString("value"));
            call.resolve();
        } catch (IOException | RuntimeException error) {
            call.reject("diagnostic_storage_unavailable");
        }
    }

    static String readIncidentSnapshot(AtomicFile log) throws IOException {
        // The private version-1 file contains individually bounded relay records.
        // Its aggregate size grows with the number retained, including after restart.
        return readSnapshot(log, Long.MAX_VALUE);
    }

    static void writeIncidentSnapshot(AtomicFile log, String snapshot) throws IOException {
        if (snapshot == null) throw new IOException("invalid_incident_snapshot");
        try {
            JSONObject root = new JSONObject(snapshot);
            if (root.length() != 2 || !LOCAL_REFERENCE.matcher(root.getString("salt")).matches())
                throw new IOException("invalid_incident_snapshot");
            JSONArray relays = root.getJSONArray("relays");
            Set<String> locators = new HashSet<>();
            for (int i = 0; i < relays.length(); i++) {
                JSONObject relay = relays.getJSONObject(i);
                String locator = relay.getString("locator");
                if (!LOCATOR.matcher(locator).matches() || !locators.add(locator)
                    || !LOCAL_REFERENCE.matcher(relay.getString("reference")).matches())
                    throw new IOException("invalid_incident_relay");
                if (relay.toString().getBytes(StandardCharsets.UTF_8).length > INCIDENT_RELAY_BYTES)
                    throw new IOException("incident_relay_too_large");
            }
            byte[] bytes = snapshot.getBytes(StandardCharsets.UTF_8);
            long allowance = 128L + (INCIDENT_RELAY_BYTES + 1L) * relays.length();
            if (bytes.length > allowance) throw new IOException("invalid_incident_snapshot");
            writeSnapshot(log, bytes);
        } catch (JSONException error) {
            throw new IOException("invalid_incident_snapshot", error);
        }
    }

    @PluginMethod
    public void readServicePeerLog(PluginCall call) {
        try {
            respondWithSnapshot(call, readServicePeerSnapshot(getContext()));
        } catch (IOException | RuntimeException error) {
            call.reject("diagnostic_storage_unavailable");
        }
    }

    static String readServicePeerSnapshot(Context context) throws IOException {
        return readSnapshot(servicePeerLog(context), SERVICE_PEER_BYTES);
    }

    static void writeServicePeerSnapshot(Context context, String value) throws IOException {
        if (value == null || value.length() > SERVICE_PEER_BYTES)
            throw new IOException("invalid_diagnostic_record");
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > SERVICE_PEER_BYTES) throw new IOException("diagnostic_record_too_large");
        writeSnapshot(servicePeerLog(context), bytes);
    }

    private static AtomicFile servicePeerLog(Context context) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "troubleshooting-service-peer-v1.json"));
    }

    @PluginMethod
    public void readWebViewLog(PluginCall call) {
        try {
            respondWithSnapshot(call, readSnapshot(localLog("troubleshooting-webview-v1.json"), LEGACY_WEBVIEW_BYTES));
        } catch (IOException | RuntimeException error) {
            call.reject("diagnostic_storage_unavailable");
        }
    }

    private static void respondWithSnapshot(PluginCall call, String value) {
        JSObject result = new JSObject();
        result.put("value", value == null ? JSONObject.NULL : value);
        call.resolve(result);
    }

    private static String readSnapshot(AtomicFile log, long maxBytes) throws IOException {
        synchronized (LOCK) {
            if (log.getBaseFile().length() > maxBytes) throw new IOException("diagnostic_record_too_large");
            try {
                byte[] bytes = log.readFully();
                if (bytes.length > maxBytes) throw new IOException("diagnostic_record_too_large");
                return new String(bytes, StandardCharsets.UTF_8);
            } catch (FileNotFoundException missing) {
                if (log.getBaseFile().exists()) throw missing;
                return null;
            }
        }
    }

    @PluginMethod
    public void writeWebViewLog(PluginCall call) {
        String value = call.getString("value");
        if (value == null || value.length() > WEBVIEW_WRITE_BYTES) {
            call.reject("invalid_diagnostic_record");
            return;
        }
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > WEBVIEW_WRITE_BYTES) {
            call.reject("invalid_diagnostic_record");
            return;
        }
        try {
            writeSnapshot(localLog("troubleshooting-webview-v1.json"), bytes);
            call.resolve();
        } catch (IOException | RuntimeException error) {
            call.reject("diagnostic_storage_unavailable");
        }
    }

    private static void writeSnapshot(AtomicFile log, byte[] bytes) throws IOException {
        synchronized (LOCK) {
            FileOutputStream stream = null;
            try {
                stream = log.startWrite();
                stream.write(bytes);
                stream.getFD().sync();
                log.finishWrite(stream);
            } catch (IOException | RuntimeException error) {
                log.failWrite(stream);
                throw error;
            }
        }
    }

    @PluginMethod
    public void readProcessExitHistory(PluginCall call) {
        // A slow system lookup must not occupy Capacitor's queue while other
        // log sources are read or the Sharesheet is opened.
        Context context = getContext().getApplicationContext();
        CompletableFuture.runAsync(() -> {
            try {
                call.resolve(processExitHistory(context));
            } catch (JSONException | RuntimeException unavailable) {
                call.reject("diagnostic_source_unavailable");
            }
        });
    }

    static JSObject processExitHistory(Context context) throws JSONException {
        JSObject result = new JSObject();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            result.put("supported", false);
            return result;
        }

        ActivityManager manager = context.getSystemService(ActivityManager.class);
        String app = context.getPackageName();
        JSONArray entries = new JSONArray();
        long now = System.currentTimeMillis();
        // Android returns newest first. Never send arbitrary OS strings,
        // process state summaries or tombstones across the bridge.
        for (ApplicationExitInfo exit : manager.getHistoricalProcessExitReasons(app, 0, 32)) {
            long timestamp = exit.getTimestamp();
            if (timestamp > now || timestamp <= now - BackgroundContinuityDiagnostics.MAX_EVENT_AGE) continue;
            String role;
            if (app.equals(exit.getProcessName())) role = "main";
            else if ((app + ":service_peer_engine").equals(exit.getProcessName())) role = "service-peer";
            else continue;
            entries.put(new JSONObject()
                .put("timestamp", timestamp)
                .put("process", role)
                .put("reason", exit.getReason())
                .put("status", exit.getStatus())
                .put("importance", exit.getImportance())
                .put("pssKb", exit.getPss())
                .put("rssKb", exit.getRss()));
        }
        result.put("supported", true);
        result.put("lowMemoryKillReportSupported", ActivityManager.isLowMemoryKillReportSupported());
        result.put("entries", entries);
        return result;
    }

    @PluginMethod
    public void readContinuityLog(PluginCall call) {
        try {
            JSONObject snapshot = continuitySnapshot(getContext(), call.getArray("webViewTrace"));
            call.resolve(new JSObject(snapshot.toString()));
        } catch (Exception error) {
            call.reject("diagnostic_source_unavailable");
        }
    }

    static JSONObject continuitySnapshot(Context context, JSONArray webViewTrace) throws JSONException {
        JSONObject snapshot = new BackgroundContinuityDiagnostics(context).troubleshootingSnapshot();
        if (BuildConfig.CONTINUITY_TRACE) {
            try {
                snapshot.put("heartbeatTrace", ContinuityHeartbeatTrace.export(context, webViewTrace));
            } catch (JSONException | RuntimeException error) {
                snapshot.put("heartbeatTrace", JSONObject.NULL);
            }
        }
        return snapshot;
    }

    @PluginMethod
    public void shareTextReport(PluginCall call) {
        if (getActivity() == null || getActivity().isFinishing()) {
            call.reject("diagnostic_share_unavailable");
            return;
        }
        String text = call.getString("text");
        if (text == null || text.isEmpty()) {
            call.reject("invalid_diagnostic_report");
            return;
        }
        try {
            Uri uri = writeShare(getContext(), text, call.getInt("incidentRelayCount", 0));
            Intent chooser = Intent.createChooser(reportShareIntent(uri), "Share Clipp troubleshooting logs");
            getActivity().startActivity(chooser);
            call.resolve();
        } catch (IOException | RuntimeException error) {
            call.reject("diagnostic_share_unavailable");
        }
    }

    static Intent reportShareIntent(Uri uri) {
        Intent share = new Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        share.setClipData(ClipData.newRawUri("Clipp troubleshooting logs", uri));
        return share;
    }

    static Uri writeShare(Context context, String text, int incidentRelayCount) throws IOException {
        long allowance = GENERAL_REPORT_BYTES + (long) INCIDENT_RELAY_BYTES * incidentRelayCount;
        if (incidentRelayCount < 0 || text.isEmpty() || text.length() > allowance)
            throw new IOException("diagnostic_report_too_large");
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > allowance) throw new IOException("diagnostic_report_too_large");
        synchronized (LOCK) {
            pruneShares(context, Long.MAX_VALUE);
            File directory = shareDirectory(context);
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("diagnostic_cache_unavailable");
            File file = File.createTempFile("clipp-troubleshooting-", ".txt", directory);
            boolean written = false;
            try {
                try (FileOutputStream output = new FileOutputStream(file)) {
                    output.write(bytes);
                }
                Uri uri = shareUri(context, file);
                written = true;
                return uri;
            } finally {
                if (!written) file.delete();
            }
        }
    }

    private static File shareDirectory(Context context) {
        return new File(context.getCacheDir(), "troubleshooting-share");
    }

    private static Uri shareUri(Context context, File file) {
        return FileProvider.getUriForFile(context, context.getPackageName() + ".troubleshooting", file);
    }

    private static void pruneShares(Context context, long cutoff) throws IOException {
        File directory = shareDirectory(context);
        if (!directory.exists()) return;
        File[] files = directory.listFiles((parent, name) ->
            name.startsWith("clipp-troubleshooting-") && name.endsWith(".txt")
        );
        if (files == null) throw new IOException("diagnostic_cache_unavailable");
        for (File file : files) {
            if (file.lastModified() > cutoff) continue;
            context.revokeUriPermission(shareUri(context, file), Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (!file.delete()) throw new IOException("diagnostic_cache_unavailable");
        }
    }
}
