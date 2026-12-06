package com.clipp.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.database.sqlite.SQLiteStatement;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

/** Shared storage for the renderer and service after the legacy IndexedDB import. */
final class ServicePeerHistoryStore extends SQLiteOpenHelper {
    private static final String TABLE = "history";
    private static final int PAGE_BYTES = 256 * 1024;
    private static final int CHUNK_BYTES = 128 * 1024;
    private static final int PAGE_ROWS = 128;
    private static ServicePeerHistoryStore instance;

    static synchronized ServicePeerHistoryStore forContext(Context context) {
        if (instance == null) instance = new ServicePeerHistoryStore(context.getApplicationContext());
        return instance;
    }

    private ServicePeerHistoryStore(Context context) {
        super(context, "clipp-peer-history.db", null, 1);
    }

    @Override public void onCreate(SQLiteDatabase database) {
        database.execSQL("CREATE TABLE history (history_key TEXT NOT NULL PRIMARY KEY, value BLOB NOT NULL)");
    }

    @Override public void onUpgrade(SQLiteDatabase database, int oldVersion, int newVersion) {
        throw new IllegalStateException("unsupported_peer_history_schema");
    }

    JSONObject get(JSONObject parameters) throws JSONException {
        String key = requireKey(parameters.get("key"));
        SQLiteDatabase database = getReadableDatabase();
        try (Cursor row = database.rawQuery(
            "SELECT length(value) FROM history WHERE history_key = ?", new String[]{key})) {
            Object value = row.moveToFirst() ? read(database, key, row.getInt(0)) : JSONObject.NULL;
            return new JSONObject().put("value", value);
        }
    }

    JSONObject scan(JSONObject parameters) throws JSONException {
        String after = parameters.isNull("after") ? null : requireKey(parameters.get("after"));
        SQLiteDatabase database = getReadableDatabase();
        String where = after == null ? "" : " WHERE history_key > ?";
        String[] arguments = after == null ? null : new String[]{after};
        JSONArray entries = new JSONArray();
        long bytes = 0;
        String last = null;
        boolean more = false;
        // Exclude values from the cursor window. Imported clips may exceed its row limit.
        try (Cursor cursor = database.rawQuery(
            "SELECT history_key, length(value) FROM history" + where +
                " ORDER BY history_key LIMIT " + (PAGE_ROWS + 1), arguments)) {
            while (cursor.moveToNext()) {
                String key = cursor.getString(0);
                int length = cursor.getInt(1);
                long entryBytes = (long) length + key.getBytes(StandardCharsets.UTF_8).length + 8;
                if (entries.length() == PAGE_ROWS || (last != null && bytes + entryBytes > PAGE_BYTES)) {
                    more = true;
                    break;
                }
                entries.put(new JSONArray().put(key).put(read(database, key, length)));
                last = key;
                bytes += entryBytes;
            }
        }
        return new JSONObject().put("entries", entries).put("next", more ? last : JSONObject.NULL);
    }

    void apply(JSONObject parameters) throws JSONException {
        JSONArray writes = parameters.getJSONArray("writes");
        JSONArray deletes = parameters.getJSONArray("deletes");
        Object clear = parameters.opt("clear");
        if (clear != null && !(clear instanceof Boolean)) throw new JSONException("invalid_peer_history_clear");
        SQLiteDatabase database = getWritableDatabase();
        database.beginTransaction();
        try (SQLiteStatement write = database.compileStatement(
            "INSERT OR REPLACE INTO history (history_key, value) VALUES (?, ?)")) {
            if (Boolean.TRUE.equals(clear)) database.delete(TABLE, null, null);
            for (int i = 0; i < deletes.length(); i++) {
                database.delete(TABLE, "history_key = ?", new String[]{requireKey(deletes.get(i))});
            }
            for (int i = 0; i < writes.length(); i++) {
                JSONArray entry = writes.getJSONArray(i);
                if (entry.length() != 2) throw new JSONException("invalid_peer_history_entry");
                write.bindString(1, requireKey(entry.get(0)));
                // Wrapping parses and writes the entire JSON value, including primitive and null values.
                String wrapped = new JSONArray().put(entry.get(1)).toString();
                write.bindBlob(2, wrapped.substring(1, wrapped.length() - 1).getBytes(StandardCharsets.UTF_8));
                write.execute();
            }
            database.setTransactionSuccessful();
        } finally {
            database.endTransaction();
        }
    }

    void reset() {
        getWritableDatabase().delete(TABLE, null, null);
    }

    boolean isEmpty() {
        try (Cursor row = getReadableDatabase().rawQuery("SELECT 1 FROM history LIMIT 1", null)) {
            return !row.moveToFirst();
        }
    }

    private static Object read(SQLiteDatabase database, String key, int length) throws JSONException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream(length);
        for (int offset = 0; offset < length; ) {
            String[] parameters = {Integer.toString(offset + 1), Integer.toString(CHUNK_BYTES), key};
            try (Cursor row = database.rawQuery(
                "SELECT substr(value, ?, ?) FROM history WHERE history_key = ?", parameters)) {
                if (!row.moveToFirst()) throw new JSONException("peer_history_row_missing");
                byte[] chunk = row.getBlob(0);
                if (chunk.length == 0) throw new JSONException("peer_history_row_truncated");
                buffer.write(chunk, 0, chunk.length);
                offset += chunk.length;
            }
        }
        return new JSONTokener(new String(buffer.toByteArray(), StandardCharsets.UTF_8)).nextValue();
    }

    private static String requireKey(Object key) throws JSONException {
        if (!(key instanceof String) || ((String) key).isEmpty() || ((String) key).indexOf('\0') >= 0)
            throw new JSONException("invalid_peer_history_key");
        return (String) key;
    }
}
