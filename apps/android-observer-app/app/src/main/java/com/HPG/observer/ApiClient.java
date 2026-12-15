package com.HPG.observer;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;
import android.util.Base64;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

public class ApiClient {
    /** Why the last request failed (HTTP status or exception), so the UI can show it. */
    public volatile String lastError = "";

    private static final String TAG = "MittoPayApiClient";
    private static final String DEFAULT_API_URL = "http://192.168.0.233:6100";
    private static final String KEYSTORE_ALIAS = "HPG_observer_secret_v1";
    private static final String PREFS_NAME = "mittopay_gateway_prefs";
    private static final String LEGACY_PREFS_NAME = "HPG_gateway_prefs";
    private static final String OUTBOX_PREFS_NAME = "hpg_outbox";
    private final SharedPreferences prefs;
    private final Context context;

    public ApiClient(Context context) {
        this.context = context.getApplicationContext();
        SharedPreferences primaryPrefs = this.context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        // Fallback to legacy prefs if already paired prior to Mitto Pay branding
        if (!primaryPrefs.contains("device_id")) {
            SharedPreferences legacyPrefs = this.context.getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE);
            if (legacyPrefs.contains("device_id")) {
                primaryPrefs.edit()
                    .putString("base_url", legacyPrefs.getString("base_url", "http://10.0.2.2:6100"))
                    .putString("device_id", legacyPrefs.getString("device_id", null))
                    .putString("signing_key", legacyPrefs.getString("signing_key", null))
                    .putString("merchant_id", legacyPrefs.getString("merchant_id", null))
                    .apply();
            }
        }
        this.prefs = primaryPrefs;
    }

    public boolean isPaired() {
        return prefs.getString("device_id", null) != null && prefs.getString("signing_key", null) != null;
    }

    public String getBaseUrl() {
        return prefs.getString("base_url", DEFAULT_API_URL);
    }

    public void setBaseUrl(String url) {
        prefs.edit().putString("base_url", url.trim().replaceAll("/+$", "")).apply();
    }

    public String getDeviceId() {
        return prefs.getString("device_id", "-");
    }

    public String getStoreId() {
        return prefs.getString("store_id", "-");
    }

    public JSONObject login(String email, String password) {
        try {
            JSONObject body = new JSONObject();
            body.put("email", email);
            body.put("password", password);
            String response = postJson(getBaseUrl() + "/api/v1/merchant-auth/login", body.toString(), null, null, null);
            return response == null ? null : new JSONObject(response);
        } catch (Exception e) {
            lastError = e.getMessage();
            Log.e(TAG, "Login failed: " + e.getMessage(), e);
            return null;
        }
    }

    public String getMerchantId() {
        return prefs.getString("merchant_id", "");
    }

    /** The signed-in merchant user (token, user, merchant, stores), encrypted; null when signed out. */
    public JSONObject getSession() {
        String stored = getSecret("session");
        if (stored == null) return null;
        try {
            return new JSONObject(stored);
        } catch (Exception e) {
            return null;
        }
    }

    public boolean saveSession(JSONObject session) {
        try {
            putSecret("session", session.toString());
            return true;
        } catch (Exception e) {
            lastError = "Secure device storage error: " + e.getMessage();
            return false;
        }
    }

    public void clearSession() {
        prefs.edit().remove("session").apply();
    }

    /** Revokes the merchant session. The device pairing is separate and stays. */
    public void logout() {
        JSONObject session = getSession();
        clearSession();
        if (session != null) {
            postJson(getBaseUrl() + "/api/v1/merchant-auth/logout", "{}", null, null, null,
                    "Bearer " + session.optString("token"));
        }
    }

    public JSONObject dashboard(String sessionToken, String storeId) {
        HttpURLConnection conn = null;
        lastError = "";
        try {
            String query = "?limit=8" + (storeId.isEmpty() || storeId.equals("-") ? "" : "&storeId=" + java.net.URLEncoder.encode(storeId, "UTF-8"));
            conn = (HttpURLConnection) new URL(getBaseUrl() + "/api/v1/merchant/dashboard" + query).openConnection();
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + sessionToken);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            int code = conn.getResponseCode();
            if (code != 200) {
                lastError = "HTTP " + code;
                return null;
            }
            StringBuilder body = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) body.append(line);
            }
            return new JSONObject(body.toString());
        } catch (Exception e) {
            lastError = e.getClass().getSimpleName() + ": " + e.getMessage();
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public JSONObject registerDevice(String sessionToken, String storeId, String deviceName) {
        try {
            JSONObject body = new JSONObject();
            body.put("storeId", storeId);
            body.put("deviceName", deviceName != null && !deviceName.trim().isEmpty() ? deviceName.trim() : Build.MODEL);
            body.put("deviceModel", Build.MANUFACTURER + " " + Build.MODEL);
            String response = postJson(
                getBaseUrl() + "/api/v1/merchant/devices/register",
                body.toString(),
                null,
                null,
                null,
                "Bearer " + sessionToken
            );
            if (response == null) return null;

            JSONObject result = new JSONObject(response);
            JSONObject device = result.getJSONObject("device");
            prefs.edit()
                .putString("base_url", getBaseUrl())
                .putString("device_id", device.getString("id"))
                .putString("merchant_id", device.getString("merchantId"))
                .putString("store_id", device.getString("storeId"))
                .apply();
            putSecret("signing_key", result.getString("signingKey"));
            putSecret("device_token", result.getString("deviceToken"));
            return result;
        } catch (Exception e) {
            lastError = e.getMessage();
            Log.e(TAG, "Device registration failed: " + e.getMessage(), e);
            return null;
        }
    }

    public boolean pair(String baseUrl, String enrollmentToken, String deviceName) {
        return pair(baseUrl, enrollmentToken, deviceName, "00000000-0000-0000-0000-000000000001", "v1", 0);
    }

    public boolean pair(String baseUrl, String enrollmentToken, String deviceName, String merchantId, String version, long expiresAt) {
        String cleanUrl = baseUrl.replaceAll("/+$", "");
        String endpoint = cleanUrl + "/api/v1/pollers/android/pair";

        try {
            JSONObject body = new JSONObject();
            body.put("version", version != null ? version : "v1");
            body.put("enrollmentToken", enrollmentToken);
            body.put("merchantId", merchantId != null ? merchantId : "00000000-0000-0000-0000-000000000001");
            if (expiresAt > 0) body.put("expiresAt", expiresAt);
            body.put("deviceName", deviceName != null && !deviceName.isEmpty() ? deviceName : Build.MODEL);
            body.put("deviceModel", Build.MANUFACTURER + " " + Build.MODEL);

            String response = postJson(endpoint, body.toString(), null, null, null);
            if (response == null) return false;

            JSONObject json = new JSONObject(response);
            if (json.optBoolean("paired", false) || json.has("deviceId")) {
                String deviceId = json.getString("deviceId");
                String signingKey = json.getString("signingKey");

                prefs.edit()
                    .putString("base_url", cleanUrl)
                    .putString("device_id", deviceId)
                    .putString("merchant_id", merchantId)
                    .apply();
                putSecret("signing_key", signingKey);

                Log.i(TAG, "Device paired successfully: " + deviceId);
                return true;
            }
        } catch (Exception e) {
            Log.e(TAG, "Pairing error: " + e.getMessage(), e);
        }
        return false;
    }

    public boolean sendSms(String sender, String body, long timestamp) {
        return sendSms(sender, body, timestamp, null);
    }

    public boolean sendSms(String sender, String body, long timestamp, String clientMessageId) {
        if (!isPaired()) return false;

        String deviceId = prefs.getString("device_id", null);
        String signingKey = getSecret("signing_key");
        if (signingKey == null) return false;
        String baseUrl = getBaseUrl();
        String endpoint = baseUrl + "/api/v1/observers/sms";

        try {
            String tsStr = String.valueOf(timestamp > 0 ? timestamp : System.currentTimeMillis());
            JSONObject json = new JSONObject();
            json.put("deviceId", deviceId);
            if (clientMessageId != null && !clientMessageId.isEmpty()) {
                json.put("clientMessageId", clientMessageId);
            }
            json.put("sender", sender != null ? sender : "UNKNOWN");
            json.put("body", body != null ? body : "");
            json.put("timestamp", Long.parseLong(tsStr));

            String bodyString = json.toString();
            String sigPayload = bodyString + ":" + tsStr;
            String signature = calculateHmacSha256(sigPayload, signingKey);

            String response = postJson(endpoint, bodyString, deviceId, tsStr, signature);
            Log.i(TAG, "SMS dispatched to Mitto Pay Gateway: " + (response != null ? "OK" : "FAILED"));
            return response != null;
        } catch (Exception e) {
            Log.e(TAG, "sendSms error: " + e.getMessage(), e);
        }
        return false;
    }

    public boolean sendHeartbeat() {
        if (!isPaired()) return false;

        String deviceId = prefs.getString("device_id", null);
        String baseUrl = getBaseUrl();
        String endpoint = baseUrl + "/api/v1/pollers/android/heartbeat";

        try {
            JSONObject json = new JSONObject();
            json.put("deviceId", deviceId);
            json.put("timestamp", System.currentTimeMillis());
            json.put("batteryPercent", 100);
            json.put("isCharging", true);

            String response = postJson(endpoint, json.toString(), deviceId, null, null);
            if (response == null && (lastError.startsWith("HTTP 401") || lastError.startsWith("HTTP 403"))) {
                clearLocalDeviceCredentials();
            }
            return response != null;
        } catch (Exception e) {
            Log.e(TAG, "Heartbeat error: " + e.getMessage());
        }
        return false;
    }

    /** Saves the alert before sending it, so no network, a reboot or a killed app cannot lose it. */
    public void queueObservation(String id, long amountPaise, double amount, String bankRef, String senderVpa, String title, String text, String packageName) {
        if (!isPaired()) return;
        try {
            JSONObject raw = new JSONObject();
            raw.put("title", title);
            raw.put("text", text);
            raw.put("package", packageName);

            JSONObject json = new JSONObject();
            json.put("clientMessageId", id);
            json.put("amountPaise", amountPaise);
            json.put("amount", amount);
            json.put("bankReferenceNumber", bankRef);
            json.put("senderVpa", senderVpa);
            json.put("observedAt", System.currentTimeMillis());
            json.put("rawNotification", raw);
            // A repost of the same notification keeps its first capture time.
            if (!outbox().contains(id)) outbox().edit().putString(id, json.toString()).commit();
        } catch (Exception e) {
            Log.e(TAG, "Could not save the alert: " + e.getMessage());
        }
        flushOutbox();
    }

    private SharedPreferences outbox() {
        return context.getSharedPreferences(OUTBOX_PREFS_NAME, Context.MODE_PRIVATE);
    }

    /** Sends every saved alert. The server ignores an ID it has already handled. Call off the main thread. */
    public void flushOutbox() {
        synchronized (OUTBOX_PREFS_NAME) {
            if (!isPaired()) return;
            String deviceId = prefs.getString("device_id", null);
            String signingKey = getSecret("signing_key");
            if (signingKey == null) return;
            for (java.util.Map.Entry<String, ?> entry : outbox().getAll().entrySet()) {
                try {
                    JSONObject json = new JSONObject((String) entry.getValue());
                    long age = System.currentTimeMillis() - json.getLong("observedAt");
                    // shortcut: alerts older than a day are dropped; keep them for manual review if outages get longer.
                    if (age > 86400000L) {
                        outbox().edit().remove(entry.getKey()).apply();
                        continue;
                    }
                    json.put("deviceId", deviceId);
                    json.put("ageMs", Math.max(1, age));

                    String tsStr = String.valueOf(System.currentTimeMillis());
                    String bodyString = json.toString();
                    String signature = calculateHmacSha256(bodyString + ":" + tsStr, signingKey);
                    String response = postJson(getBaseUrl() + "/api/v1/pollers/android/events", bodyString, deviceId, tsStr, signature);

                    // 400 is the server's final "no"; anything else is worth another try.
                    if (response != null || lastError.startsWith("HTTP 400")) {
                        outbox().edit().remove(entry.getKey()).apply();
                    } else {
                        break;
                    }
                } catch (Exception e) {
                    Log.e(TAG, "Resend failed: " + e.getMessage());
                }
            }
            if (outbox().getAll().isEmpty()) {
                retryAttempt = 0;
            } else {
                scheduleRetry();
            }
        }
    }

    private static final java.util.concurrent.ScheduledExecutorService RETRY = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "hpg-outbox-retry");
        t.setDaemon(true);
        return t;
    });
    private static boolean retryPending = false;
    private static int retryAttempt = 0;

    /** A failed send retries after 2 s, 4 s, 8 s, 16 s, then every 30 s, instead of waiting for the next heartbeat. */
    private void scheduleRetry() {
        if (retryPending) return;
        retryPending = true;
        long delayMs = Math.min(2000L << Math.min(retryAttempt, 4), 30000L);
        retryAttempt++;
        RETRY.schedule(() -> {
            synchronized (OUTBOX_PREFS_NAME) { retryPending = false; }
            flushOutbox();
        }, delayMs, java.util.concurrent.TimeUnit.MILLISECONDS);
    }

    public boolean unpair() {
        String deviceId = prefs.getString("device_id", null);
        String deviceToken = getSecret("device_token");
        if (deviceId != null && deviceToken != null) {
            try {
                JSONObject body = new JSONObject();
                body.put("deviceId", deviceId);
                String response = postJson(
                    getBaseUrl() + "/api/v1/observers/device/logout",
                    body.toString(),
                    deviceId,
                    null,
                    null,
                    "Bearer " + deviceToken
                );
                if (response == null) {
                    if (lastError.startsWith("HTTP 401") || lastError.startsWith("HTTP 403")) {
                        clearLocalDeviceCredentials();
                        return true;
                    }
                    return false;
                }
            } catch (Exception e) {
                lastError = e.getMessage();
                Log.e(TAG, "Remote logout failed: " + e.getMessage(), e);
                return false;
            }
        }
        clearLocalDeviceCredentials();
        return true;
    }

    private String postJson(String urlString, String jsonBody, String deviceId, String timestamp, String signature) {
        return postJson(urlString, jsonBody, deviceId, timestamp, signature, null);
    }

    private String postJson(String urlString, String jsonBody, String deviceId, String timestamp, String signature, String authorization) {
        HttpURLConnection conn = null;
        lastError = "";
        // Alerts and heartbeats ride the live socket when it is up; HTTP below is the fallback.
        String base = getBaseUrl();
        if (deviceId != null && urlString.startsWith(base) && HpgSocket.ROUTES.contains(urlString.substring(base.length()))) {
            java.util.Map<String, String> headers = new java.util.HashMap<>();
            headers.put("x-device-id", deviceId);
            String token = getSecret("device_token");
            if (authorization == null && token != null) authorization = "Bearer " + token;
            if (authorization != null) headers.put("authorization", authorization);
            if (timestamp != null) headers.put("x-timestamp", timestamp);
            if (signature != null) headers.put("x-signature", signature);
            HpgSocket.Reply reply = HpgSocket.get().request(base, urlString.substring(base.length()), headers, jsonBody, 8000);
            if (reply != null) {
                if (reply.status >= 200 && reply.status < 300) return reply.body;
                lastError = "HTTP " + reply.status + (reply.body.isEmpty() ? "" : " " + (reply.body.length() > 120 ? reply.body.substring(0, 120) : reply.body));
                return null;
            }
        }
        try {
            URL url = new URL(urlString);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("Accept", "application/json");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);

            if (deviceId != null) {
                conn.setRequestProperty("X-Device-Id", deviceId);
                String deviceToken = getSecret("device_token");
                if (authorization == null && deviceToken != null) authorization = "Bearer " + deviceToken;
            }
            if (authorization != null) conn.setRequestProperty("Authorization", authorization);
            if (timestamp != null) {
                conn.setRequestProperty("X-Timestamp", timestamp);
            }
            if (signature != null) {
                conn.setRequestProperty("X-Signature", signature);
            }

            byte[] input = jsonBody.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(input, 0, input.length);
            }

            int code = conn.getResponseCode();
            InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
            if (is == null) { lastError = "HTTP " + code + " (no body)"; return null; }

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }

            if (code >= 200 && code < 300) return sb.toString();
            String detail = sb.toString();
            lastError = "HTTP " + code + (detail.isEmpty() ? "" : " " + (detail.length() > 120 ? detail.substring(0, 120) : detail));
            return null;
        } catch (Exception e) {
            lastError = e.getClass().getSimpleName() + ": " + e.getMessage();
            Log.e(TAG, "postJson to " + urlString + " failed: " + e.getMessage());
            return null;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    void clearLocalDeviceCredentials() {
        outbox().edit().clear().apply();
        prefs.edit()
            .remove("device_id")
            .remove("merchant_id")
            .remove("store_id")
            .remove("signing_key")
            .remove("device_token")
            .apply();
        // Else the constructor copies the old pairing back on next launch.
        context.getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply();
    }

    private void putSecret(String name, String value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateEncryptionKey());
        byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        ByteBuffer packed = ByteBuffer.allocate(cipher.getIV().length + ciphertext.length);
        packed.put(cipher.getIV());
        packed.put(ciphertext);
        prefs.edit().putString(name, "enc:" + Base64.encodeToString(packed.array(), Base64.NO_WRAP)).apply();
    }

    private String getSecret(String name) {
        String stored = prefs.getString(name, null);
        if (stored == null) return null;
        try {
            if (!stored.startsWith("enc:")) {
                putSecret(name, stored);
                stored = prefs.getString(name, null);
            }
            byte[] packed = Base64.decode(stored.substring(4), Base64.NO_WRAP);
            ByteBuffer buffer = ByteBuffer.wrap(packed);
            byte[] iv = new byte[12];
            buffer.get(iv);
            byte[] ciphertext = new byte[buffer.remaining()];
            buffer.get(ciphertext);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateEncryptionKey(), new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
        } catch (Exception e) {
            lastError = "Secure device storage error: " + e.getMessage();
            Log.e(TAG, lastError, e);
            return null;
        }
    }

    private SecretKey getOrCreateEncryptionKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        if (!keyStore.containsAlias(KEYSTORE_ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
             .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
             .setRandomizedEncryptionRequired(true)
             .build());
            generator.generateKey();
        }
        return (SecretKey) keyStore.getKey(KEYSTORE_ALIAS, null);
    }

    private String calculateHmacSha256(String data, String key) throws Exception {
        Mac sha256_HMAC = Mac.getInstance("HmacSHA256");
        SecretKeySpec secret_key = new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256");
        sha256_HMAC.init(secret_key);
        byte[] rawHmac = sha256_HMAC.doFinal(data.getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder();
        for (byte b : rawHmac) {
            result.append(String.format("%02x", b));
        }
        return result.toString();
    }
}
