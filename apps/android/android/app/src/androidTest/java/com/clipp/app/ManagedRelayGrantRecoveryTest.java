package com.clipp.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.junit.Assume.assumeTrue;

import android.content.Context;
import android.os.Bundle;
import android.os.Process;
import android.os.SystemClock;
import android.system.Os;
import android.util.Base64;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyStore;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.util.Arrays;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManagerFactory;

/** Optional controlled-relay fixture. Start each phase in a fresh acceptance process. */
@RunWith(AndroidJUnit4.class)
public final class ManagedRelayGrantRecoveryTest {
    private static final String RECORD_PREFIX = "clipp-login-grant-recovery-v1:";

    @Test
    public void reconnectsWithProtectedGrant() throws Exception {
        String phase = InstrumentationRegistry.getArguments().getString("grantRecoveryPhase");
        boolean loseSuccessor = "prepare-write-loss".equals(phase);
        boolean initial = "prepare".equals(phase) || loseSuccessor;
        assumeTrue(initial || "resume-lost".equals(phase) || "resume".equals(phase));
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());

        File bootstrap = new File(context.getFilesDir(), "relay-grant-recovery-fixture.json");
        JSONObject fixture = new JSONObject(new String(Files.readAllBytes(bootstrap.toPath()), StandardCharsets.UTF_8));
        assertTrue("fixture input removed before opening the runtime", bootstrap.delete());
        URL endpoint = new URL(fixture.getString("endpoint"));
        assertTrue("isolated loopback HTTPS fixture only",
            "https".equals(endpoint.getProtocol()) && "127.0.0.1".equals(endpoint.getHost())
                && endpoint.getPort() > 0 && "/v1/relay".equals(endpoint.getPath())
                && endpoint.getUserInfo() == null && endpoint.getQuery() == null && endpoint.getRef() == null);
        installFixtureConfiguration(context, endpoint);

        ManagedRelayCredentialStore store = new ManagedRelayCredentialStore(context);
        if (initial) {
            store.write(endpoint.toExternalForm(), fixture.getString("predecessor"));
        }

        SSLSocketFactory previous = HttpsURLConnection.getDefaultSSLSocketFactory();
        SSLContext tls = fixtureTls(fixture.getString("certificate"));
        HttpsURLConnection.setDefaultSSLSocketFactory(tls.getSocketFactory());
        long startedAt = System.currentTimeMillis();
        try (ActivityScenario<MainActivity> ignored = ActivityScenario.launch(MainActivity.class)) {
            boolean finished = "resume".equals(phase);
            String expected = finished ? "ready" : "pending";
            awaitOwner(endpoint, store, expected, initial, finished);
            if (loseSuccessor) {
                awaitRejectedSuccessorWrite(context, endpoint, startedAt);
            }
            Bundle receipt = new Bundle();
            receipt.putString("grantRecoveryReceipt", "phase=" + phase + " ownerPid=" + Process.myPid()
                + " credentialState=" + expected + " discovery=" + finished);
            InstrumentationRegistry.getInstrumentation().sendStatus(0, receipt);
        } finally {
            HttpsURLConnection.setDefaultSSLSocketFactory(previous);
        }
    }

    private static void awaitRejectedSuccessorWrite(Context context, URL endpoint, long startedAt) throws Exception {
        File directory = new File(context.getApplicationInfo().dataDir, "shared_prefs");
        File credentialFile = new File(directory, ManagedRelayCredentialStore.PREFERENCES + ".xml");
        int directoryMode = Os.stat(directory.getPath()).st_mode & 0777;
        int credentialMode = Os.stat(credentialFile.getPath()).st_mode & 0777;
        byte[] pending = Files.readAllBytes(credentialFile.toPath());
        File diagnostic = new File(context.getNoBackupFilesDir(), "troubleshooting-webview-v1.json");
        try {
            // Prevent both in-place writes and SharedPreferences' backup-rename path.
            Os.chmod(credentialFile.getPath(), credentialMode & ~0222);
            Os.chmod(directory.getPath(), directoryMode & ~0222);
            HttpsURLConnection release = (HttpsURLConnection) new URL(endpoint, "/__fixture/release").openConnection();
            try {
                release.setConnectTimeout(1_000);
                release.setReadTimeout(1_000);
                assertEquals("release the committed reply after blocking the write", 204, release.getResponseCode());
            } finally {
                release.disconnect();
            }
            long deadline = SystemClock.elapsedRealtime() + 8_000;
            while (SystemClock.elapsedRealtime() < deadline) {
                if (sawRejectedSuccessorWrite(diagnostic, startedAt)) {
                    assertTrue("original encrypted pending file survived", Arrays.equals(pending, Files.readAllBytes(credentialFile.toPath())));
                    return;
                }
                SystemClock.sleep(100);
            }
            fail("native owner did not record a rejected successor write");
        } finally {
            Os.chmod(directory.getPath(), directoryMode);
            Os.chmod(credentialFile.getPath(), credentialMode);
        }
    }

    private static boolean sawRejectedSuccessorWrite(File diagnostic, long startedAt) throws Exception {
        if (!diagnostic.isFile()) return false;
        JSONArray events = new JSONObject(new String(Files.readAllBytes(diagnostic.toPath()), StandardCharsets.UTF_8)).getJSONArray("entries");
        for (int i = events.length() - 1; i >= 0; i--) {
            JSONObject entry = events.getJSONObject(i);
            if (entry.optLong("at") < startedAt || !"relay.access_token".equals(entry.optString("event"))) continue;
            JSONObject details = entry.optJSONObject("details");
            if (details != null && "credential_write".equals(details.optString("phase"))
                && "ready".equals(details.optString("state")) && "failed".equals(details.optString("outcome"))) {
                return true;
            }
        }
        return false;
    }

    private static void installFixtureConfiguration(Context context, URL endpoint) throws Exception {
        JSONObject relay = new JSONObject()
            .put("kind", "managed")
            .put("key", "controlled-android-relay")
            .put("name", "Controlled Relay")
            .put("discoveryUrl", endpoint.toExternalForm());
        assertTrue("synthetic configuration committed",
            context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).edit()
                .putString("clipp-android:managedRelayConfigurations", new JSONArray().put(relay).toString()).commit());
    }

    private static SSLContext fixtureTls(String encoded) throws Exception {
        Certificate certificate = CertificateFactory.getInstance("X.509").generateCertificate(
            new ByteArrayInputStream(Base64.decode(encoded, Base64.DEFAULT)));
        KeyStore trust = KeyStore.getInstance(KeyStore.getDefaultType());
        trust.load(null);
        trust.setCertificateEntry("task-relay", certificate);
        TrustManagerFactory managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        managers.init(trust);
        SSLContext result = SSLContext.getInstance("TLS");
        result.init(null, managers.getTrustManagers(), null);
        return result;
    }

    private static void awaitOwner(
        URL endpoint, ManagedRelayCredentialStore store, String expected,
        boolean initial, boolean discovery
    ) throws Exception {
        long until = SystemClock.elapsedRealtime() + 25_000;
        URL observation = new URL(endpoint, "/__fixture/status");
        boolean matchedRecord = false;
        boolean matchedObservation = false;
        while (SystemClock.elapsedRealtime() < until) {
            String saved = store.read(endpoint.toExternalForm());
            matchedRecord = false;
            if (saved != null && saved.startsWith(RECORD_PREFIX)) {
                JSONObject state = new JSONObject(saved.substring(RECORD_PREFIX.length()));
                assertFalse("short access never enters protected renewable state", state.has("access_token"));
                matchedRecord = expected.equals(state.optString("kind"));
            }
            HttpsURLConnection check = (HttpsURLConnection) observation.openConnection();
            try {
                check.setConnectTimeout(1_000);
                check.setReadTimeout(1_000);
                int wanted = discovery ? 200 : initial ? 201 : 202;
                matchedObservation = check.getResponseCode() == wanted;
            } finally {
                check.disconnect();
            }
            if (matchedRecord && matchedObservation) return;
            SystemClock.sleep(100);
        }
        fail("expected " + expected + " for phase, matchingProtectedState=" + matchedRecord
            + ", matchingRelayObservation=" + matchedObservation);
    }
}
