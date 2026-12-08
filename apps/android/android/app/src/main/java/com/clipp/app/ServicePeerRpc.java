package com.clipp.app;

import android.os.Handler;
import android.os.ParcelFileDescriptor;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class ServicePeerRpc implements AutoCloseable {
    interface Completion {
        void complete(Object result, String error);
    }

    interface RequestHandler {
        void dispatch(String method, JSONObject parameters, Completion completion);
    }

    private static final int MAX_FRAME_BYTES = 8 * 1024 * 1024;
    private static final int MAX_PENDING = 64;

    private final Handler owner;
    private final RequestHandler requests;
    private final Runnable lost;
    private final BufferedInputStream input;
    private final OutputStream output;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final Map<Long, Completion> pending = new HashMap<>();
    private long nextId = 1;
    private boolean closed;

    ServicePeerRpc(ParcelFileDescriptor socket, Handler owner, RequestHandler requests, Runnable lost) throws IOException {
        this.owner = owner;
        this.requests = requests;
        this.lost = lost;
        ParcelFileDescriptor writeSocket = ParcelFileDescriptor.dup(socket.getFileDescriptor());
        input = new BufferedInputStream(new ParcelFileDescriptor.AutoCloseInputStream(socket));
        output = new ParcelFileDescriptor.AutoCloseOutputStream(writeSocket);
        new Thread(this::readMessages, "ClippPeerReader").start();
    }

    // Requests and callbacks belong to the service's main queue.
    void request(String method, JSONObject parameters, Completion completion) {
        if (closed || pending.size() >= MAX_PENDING) {
            completion.complete(null, "peer_host_unavailable");
            return;
        }
        long id = nextId++;
        JSONObject message = new JSONObject();
        try {
            message.put("id", id);
            message.put("method", method);
            message.put("params", parameters);
        } catch (JSONException error) {
            completion.complete(null, "peer_host_invalid_request");
            return;
        }
        pending.put(id, completion);
        write(message);
    }

    private void write(JSONObject frame) {
        byte[] bytes = (frame.toString() + "\n").getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_FRAME_BYTES) {
            disconnect();
            return;
        }
        if (closed) return;
        writer.execute(() -> {
            try {
                output.write(bytes);
                output.flush();
            } catch (IOException error) {
                owner.post(this::disconnect);
            }
        });
    }

    private void readMessages() {
        try {
            ByteArrayOutputStream frame = new ByteArrayOutputStream();
            for (int next; (next = input.read()) != -1;) {
                if (next == '\n') {
                    JSONObject message = new JSONObject(frame.toString(StandardCharsets.UTF_8.name()));
                    frame.reset();
                    owner.post(() -> receive(message));
                } else {
                    if (frame.size() >= MAX_FRAME_BYTES) break;
                    frame.write(next);
                }
            }
        } catch (IOException | JSONException error) {
            // An incomplete or invalid frame invalidates this channel.
        } finally {
            owner.post(this::disconnect);
        }
    }

    private void receive(JSONObject message) {
        if (closed) return;
        long id = message.optLong("id", 0);
        if (id <= 0) {
            disconnect();
            return;
        }
        String method = message.optString("method", "");
        if (!method.isEmpty()) {
            JSONObject parameters = message.optJSONObject("params");
            if (parameters == null) {
                disconnect();
                return;
            }
            requests.dispatch(method, parameters, (value, error) -> owner.post(() -> {
                JSONObject response = new JSONObject();
                try {
                    response.put("id", id);
                    if (error == null) response.put("result", value == null ? JSONObject.NULL : value);
                    else response.put("error", error);
                    write(response);
                } catch (JSONException failure) {
                    disconnect();
                }
            }));
            return;
        }
        Completion completion = pending.remove(id);
        if (completion == null) return;
        if (message.has("error")) completion.complete(null, message.optString("error", "peer_host_command_failed"));
        else completion.complete(message.opt("result"), null);
    }

    private void disconnect() {
        if (closed) return;
        close();
        lost.run();
    }

    @Override
    public void close() {
        if (closed) return;
        closed = true;
        writer.shutdownNow();
        try { output.close(); } catch (IOException ignored) {}
        try { input.close(); } catch (IOException ignored) {}
        Map<Long, Completion> requests = new HashMap<>(pending);
        pending.clear();
        for (Completion completion : requests.values()) completion.complete(null, "peer_host_unavailable");
    }
}
