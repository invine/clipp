package com.clipp.app;

import android.app.Service;
import android.content.Intent;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.Process;
import android.os.RemoteException;
import android.util.Log;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

/** One Node environment per disposable worker process. This service never accesses user state. */
public final class PeerHostProbeService extends Service {
    private static final String[] ASSETS = { "peer-engine.mjs", "android-datachannel.cjs" };
    private static final String FIXTURE_CONFIG = "relay-fixture.json";
    private static final String FIXTURE_CERTIFICATES = "relay-fixture-ca.pem";
    private static final String TAG = "ClippPeerHostProbe";
    private boolean launched;
    private final Messenger incoming = new Messenger(new Handler(Looper.getMainLooper(), message -> {
        if (message.what == BackgroundPeerHostProbe.RUN && !launched && message.replyTo != null) {
            launched = true;
            Messenger reply = message.replyTo;
            new Thread(() -> reportAndExit(reply), "ClippPeerHostProbe").start();
        }
        return true;
    }));

    @Override
    public IBinder onBind(Intent intent) {
        return incoming.getBinder();
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        Process.killProcess(Process.myPid());
    }

    private void reportAndExit(Messenger reply) {
        int result = run();
        Log.i(TAG, "result=" + result);
        try {
            reply.send(Message.obtain(null, BackgroundPeerHostProbe.RESULT, result, 0));
        } catch (RemoteException ignored) {
            // The owner has already stopped.
        } finally {
            Process.killProcess(Process.myPid());
        }
    }

    private int run() {
        Path root = getCodeCacheDir().toPath().resolve("clipp-peer-probe");
        try {
            System.loadLibrary("clipp_peer_host");
            Files.createDirectories(root);
            for (String asset : ASSETS) {
                try (InputStream input = getAssets().open("peer-host/" + asset)) {
                    Files.copy(input, root.resolve(asset), StandardCopyOption.REPLACE_EXISTING);
                }
            }
            if (copyFixtureAsset(root, FIXTURE_CONFIG) &&
                !copyFixtureAsset(root, FIXTURE_CERTIFICATES)) return 17;
            File addon = new File(getApplicationInfo().nativeLibraryDir, "libnode_datachannel.so");
            return runNative(root.resolve(ASSETS[0]).toString(), addon.getAbsolutePath());
        } catch (IOException | LinkageError failure) {
            return 17;
        } finally {
            try {
                for (String asset : ASSETS) Files.deleteIfExists(root.resolve(asset));
                Files.deleteIfExists(root.resolve(FIXTURE_CONFIG));
                Files.deleteIfExists(root.resolve(FIXTURE_CERTIFICATES));
                Files.deleteIfExists(root);
            } catch (IOException ignored) {
                Log.w(TAG, "probe_cleanup_failed");
            }
        }
    }

    private boolean copyFixtureAsset(Path root, String name) throws IOException {
        Path destination = root.resolve(name);
        Files.deleteIfExists(destination);
        try (InputStream input = getAssets().open("peer-host/" + name)) {
            Files.copy(input, destination);
            return true;
        } catch (FileNotFoundException absent) {
            return false;
        }
    }

    private static native int runNative(String entry, String addon);
}
