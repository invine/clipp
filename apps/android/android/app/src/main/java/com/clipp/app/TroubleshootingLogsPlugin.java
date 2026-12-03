package com.clipp.app;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.util.AtomicFile;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "TroubleshootingLogs")
public final class TroubleshootingLogsPlugin extends Plugin {
    // Reserve 256 KiB of the installation budget for the native continuity ring.
    private static final int WEBVIEW_BYTES = (5 * 1024 - 256) * 1024;
    private static final int INCIDENT_BYTES = 2 * 1024 * 1024;
    private static final int REPORT_BYTES = 8 * 1024 * 1024;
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
        call.resolve(result);
    }

    private AtomicFile localLog(String filename) {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), filename));
    }

    @PluginMethod
    public void readIncidents(PluginCall call) {
        readLog(call, localLog("troubleshooting-incidents-v1.json"), INCIDENT_BYTES);
    }

    @PluginMethod
    public void writeIncidents(PluginCall call) {
        writeLog(call, localLog("troubleshooting-incidents-v1.json"), INCIDENT_BYTES);
    }

    @PluginMethod
    public void readWebViewLog(PluginCall call) {
        readLog(call, localLog("troubleshooting-webview-v1.json"), WEBVIEW_BYTES);
    }

    private void readLog(PluginCall call, AtomicFile log, int maxBytes) {
        synchronized (LOCK) {
            try {
                if (log.getBaseFile().length() > maxBytes) throw new IOException("diagnostic_record_too_large");
                JSObject result = new JSObject();
                try {
                    byte[] bytes = log.readFully();
                    if (bytes.length > maxBytes) throw new IOException("diagnostic_record_too_large");
                    result.put("value", new String(bytes, StandardCharsets.UTF_8));
                } catch (FileNotFoundException missing) {
                    if (log.getBaseFile().exists()) throw missing;
                    result.put("value", JSONObject.NULL);
                }
                call.resolve(result);
            } catch (IOException | RuntimeException error) {
                call.reject("diagnostic_storage_unavailable");
            }
        }
    }

    @PluginMethod
    public void writeWebViewLog(PluginCall call) {
        writeLog(call, localLog("troubleshooting-webview-v1.json"), WEBVIEW_BYTES);
    }

    private void writeLog(PluginCall call, AtomicFile log, int maxBytes) {
        String value = call.getString("value");
        if (value == null || value.length() > maxBytes) {
            call.reject("invalid_diagnostic_record");
            return;
        }
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > maxBytes) {
            call.reject("invalid_diagnostic_record");
            return;
        }
        synchronized (LOCK) {
            FileOutputStream stream = null;
            try {
                stream = log.startWrite();
                stream.write(bytes);
                stream.getFD().sync();
                log.finishWrite(stream);
                call.resolve();
            } catch (IOException | RuntimeException error) {
                log.failWrite(stream);
                call.reject("diagnostic_storage_unavailable");
            }
        }
    }

    @PluginMethod
    public void readContinuityLog(PluginCall call) {
        try {
            JSONObject snapshot = new BackgroundContinuityDiagnostics(getContext()).troubleshootingSnapshot();
            call.resolve(new JSObject(snapshot.toString()));
        } catch (Exception error) {
            call.reject("diagnostic_source_unavailable");
        }
    }

    @PluginMethod
    public void shareTextReport(PluginCall call) {
        if (getActivity() == null || getActivity().isFinishing()) {
            call.reject("diagnostic_share_unavailable");
            return;
        }
        String text = call.getString("text");
        if (text == null || text.isEmpty() || text.length() > REPORT_BYTES) {
            call.reject("invalid_diagnostic_report");
            return;
        }
        try {
            Uri uri = writeShare(getContext(), text);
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

    static Uri writeShare(Context context, String text) throws IOException {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (bytes.length == 0 || bytes.length > REPORT_BYTES) throw new IOException("diagnostic_report_too_large");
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
