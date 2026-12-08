package com.clipp.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;

@RunWith(AndroidJUnit4.class)
public final class ServicePeerNativeOperationsTest {
    @Test public void workerSeesExistingPreferencesAndItsWritesRemainVisibleToAndroid() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());
        ServicePeerNativeOperations operations = new ServicePeerNativeOperations(context);
        IdentityResetPersistence preferences = IdentityResetPersistence.forContext(context);
        String key = NativeIdentityResetFence.PREFIX + "service-peer-probe-" + UUID.randomUUID();
        try {
            preferences.set(key, "\"previous\"");
            assertEquals("\"previous\"", request(operations, "preferences.get", new JSONObject().put("key", key)).getString("value"));
            request(operations, "preferences.set", new JSONObject().put("key", key).put("value", "\"updated\""));
            assertEquals("\"updated\"", preferences.get(key));
            request(operations, "preferences.remove", new JSONObject().put("key", key));
            assertTrue(request(operations, "preferences.get", new JSONObject().put("key", key)).isNull("value"));
        } finally {
            operations.close();
            preferences.remove(key);
        }
    }

    @Test public void workerCannotReadAnUnscopedPreference() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());
        ServicePeerNativeOperations operations = new ServicePeerNativeOperations(context);
        try {
            CompletableFuture<String> rejected = new CompletableFuture<>();
            operations.dispatch("preferences.get", new JSONObject().put("key", "outside-clipp"),
                result -> rejected.completeExceptionally(new AssertionError("An unscoped key was accepted")),
                rejected::complete);
            assertEquals("invalid_peer_preference_key", rejected.get(5, TimeUnit.SECONDS));
        } finally {
            operations.close();
        }
    }

    @Test public void workerCanInspectManualResetMetadataButCannotWriteIt() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());
        ServicePeerNativeOperations operations = new ServicePeerNativeOperations(context);
        try {
            for (String suffix : new String[] { "", "Receipt", "Completed" }) {
                String key = NativeIdentityResetFence.JOURNAL + suffix;
                JSONObject params = new JSONObject().put("key", key);
                assertTrue(request(operations, "preferences.get", params).has("value"));
                try {
                    request(operations, "preferences.set", params.put("value", "\"refuse\""));
                    throw new AssertionError("Worker changed manual reset metadata");
                } catch (ExecutionException refused) {
                    assertEquals("invalid_peer_preference_key", refused.getCause().getMessage());
                }
            }
        } finally {
            operations.close();
        }
    }

    @Test public void rejectedHistoryBatchLeavesTheEarlierClipIntact() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());
        ServicePeerNativeOperations operations = new ServicePeerNativeOperations(context);
        String key = "service-peer-history-" + UUID.randomUUID();
        JSONArray none = new JSONArray();
        JSONObject lookup = new JSONObject().put("key", key);
        try {
            JSONObject clip = new JSONObject().put("text", "synthetic");
            request(operations, "history.apply", batch(new JSONArray().put(new JSONArray().put(key).put(clip)), none));
            JSONArray invalidWrites = new JSONArray().put(new JSONArray().put(key));
            try {
                request(operations, "history.apply", batch(invalidWrites, new JSONArray().put(key)));
                throw new AssertionError("Malformed history batch was accepted");
            } catch (ExecutionException refused) {
                assertEquals("peer_native_operation_unavailable", refused.getCause().getMessage());
            }
            assertEquals("synthetic", request(operations, "history.get", lookup).getJSONObject("value").getString("text"));
        } finally {
            request(operations, "history.apply", batch(none, new JSONArray().put(key)));
            operations.close();
        }
    }

    @Test public void anOversizedLegacyValueStillFitsTheFirstHistoryPage() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());
        ServicePeerNativeOperations operations = new ServicePeerNativeOperations(context);
        String prefix = "\uFFFFservice-peer-page-" + UUID.randomUUID();
        String key = prefix + "-a";
        String tail = prefix + "-b";
        JSONArray keys = new JSONArray().put(key).put(tail);
        char[] characters = new char[2 * 1024 * 1024];
        Arrays.fill(characters, 'x');
        String large = new String(characters);
        JSONArray rows = new JSONArray().put(new JSONArray().put(key).put(large))
            .put(new JSONArray().put(tail).put(JSONObject.NULL));
        try {
            request(operations, "history.apply", batch(rows, new JSONArray()));
            JSONObject first = request(operations, "history.scan", new JSONObject().put("after", prefix));
            JSONArray firstEntry = first.getJSONArray("entries").getJSONArray(0);
            assertEquals(key, firstEntry.getString(0));
            assertTrue(large.equals(firstEntry.getString(1)));
            assertEquals(key, first.getString("next"));
            JSONObject second = request(operations, "history.scan", new JSONObject().put("after", key));
            JSONArray secondEntry = second.getJSONArray("entries").getJSONArray(0);
            assertEquals(tail, secondEntry.getString(0));
            assertTrue(secondEntry.isNull(1));
        } finally {
            request(operations, "history.apply", batch(new JSONArray(), keys));
            operations.close();
        }
    }

    private static JSONObject batch(JSONArray writes, JSONArray deletes) throws Exception {
        return new JSONObject().put("writes", writes).put("deletes", deletes);
    }

    private static JSONObject request(ServicePeerNativeOperations operations, String method, JSONObject params) throws Exception {
        CompletableFuture<JSONObject> result = new CompletableFuture<>();
        operations.dispatch(method, params, result::complete, code -> result.completeExceptionally(new IllegalStateException(code)));
        return result.get(5, TimeUnit.SECONDS);
    }
}
