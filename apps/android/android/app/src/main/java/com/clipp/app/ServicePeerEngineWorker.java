package com.clipp.app;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Messenger;
import android.os.ParcelFileDescriptor;
import android.os.Process;
import android.util.Log;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

/** One embedded Node environment per private process. The parent service owns the socket. */
public final class ServicePeerEngineWorker extends Service {
    static final int START = 1;
    static final int TERMINATE = 2;
    static final String SOCKET = "socket";
    private static final String TAG = "ClippServicePeerEngine";
    private static final String ENTRY = "service-engine.mjs";
    private static final String ADDON_MODULE = "android-datachannel.cjs";
    private boolean started;

    private final Messenger incoming = new Messenger(new Handler(Looper.getMainLooper(), message -> {
        if (message.sendingUid != Process.myUid()) return true;
        if (message.what == TERMINATE) {
            Process.killProcess(Process.myPid());
        } else if (message.what == START && !started) {
            Bundle data = message.getData();
            data.setClassLoader(ParcelFileDescriptor.class.getClassLoader());
            @SuppressWarnings("deprecation")
            ParcelFileDescriptor socket = data.getParcelable(SOCKET);
            if (socket == null) {
                Process.killProcess(Process.myPid());
                return true;
            }
            started = true;
            new Thread(() -> run(socket), "ClippServicePeerNode").start();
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

    private void run(ParcelFileDescriptor socket) {
        Path directory = null;
        try (ParcelFileDescriptor channel = socket) {
            System.loadLibrary("clipp_peer_host");
            directory = Files.createTempDirectory(getCodeCacheDir().toPath(), "clipp-service-peer-");
            for (String asset : new String[] { ENTRY, ADDON_MODULE }) {
                try (InputStream input = getAssets().open("peer-host/" + asset)) {
                    Files.copy(input, directory.resolve(asset), StandardCopyOption.REPLACE_EXISTING);
                }
            }
            File addon = new File(getApplicationInfo().nativeLibraryDir, "libnode_datachannel.so");
            int exitCode = runNative(directory.resolve(ENTRY).toString(), addon.getPath(), channel.detachFd());
            Log.i(TAG, "worker_exit=" + exitCode);
        } catch (IOException | LinkageError error) {
            Log.w(TAG, "worker_load_failed=" + error.getClass().getSimpleName());
        } finally {
            if (directory != null) {
                try {
                    Files.deleteIfExists(directory.resolve(ENTRY));
                    Files.deleteIfExists(directory.resolve(ADDON_MODULE));
                    Files.deleteIfExists(directory);
                } catch (IOException ignored) {}
            }
            Process.killProcess(Process.myPid());
        }
    }

    private static native int runNative(String entry, String addon, int socket);
}
