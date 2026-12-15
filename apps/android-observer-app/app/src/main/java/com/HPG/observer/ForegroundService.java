package com.HPG.observer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;

public class ForegroundService extends Service {
    public static final String CHANNEL_ID = "HPG_gateway_foreground_channel";
    public static final int NOTIFICATION_ID = 1001;
    private static final String TAG = "HpgForegroundService";

    private PowerManager.WakeLock wakeLock;
    private ApiClient apiClient;
    private Handler heartbeatHandler;
    private Runnable heartbeatRunnable;
    private volatile Boolean gatewayReachable;

    @Override
    public void onCreate() {
        super.onCreate();
        apiClient = new ApiClient(this);

        // 1. Acquire WakeLock to prevent CPU sleeping during deep background
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Hpg::ForegroundWakeLock");
                wakeLock.acquire(); // held for as long as the service runs; released in onDestroy
            }
        } catch (Exception e) {
            Log.w(TAG, "WakeLock acquisition notice: " + e.getMessage());
        }

        // 2. Create notification channel and start foreground service with persistent sticky notification
        createNotificationChannel();
        Notification notification = buildPersistentNotification();
        startForeground(NOTIFICATION_ID, notification);

        // 3. Heartbeat loop (every 3 seconds, over the live socket), plus one the moment the
        // network comes back, so the gateway sees this phone online or offline within seconds.
        heartbeatHandler = new Handler(Looper.getMainLooper());
        heartbeatRunnable = new Runnable() {
            @Override
            public void run() {
                beat();
                heartbeatHandler.postDelayed(this, 3000);
            }
        };
        heartbeatHandler.postDelayed(heartbeatRunnable, 2000);
        try {
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    beat();
                }
            };
            ((ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE)).registerDefaultNetworkCallback(networkCallback);
        } catch (Exception e) {
            Log.w(TAG, "network callback: " + e.getMessage());
        }
        Log.i(TAG, "HPG Foreground Service started successfully.");
    }

    private ConnectivityManager.NetworkCallback networkCallback;

    /** One heartbeat, then any saved alerts. Safe to call from any thread. */
    private void beat() {
        if (!apiClient.isPaired()) {
            showStatus();
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                gatewayReachable = apiClient.sendHeartbeat();
                if (gatewayReachable) apiClient.flushOutbox();
                showStatus();
            }
        }).start();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        showStatus();
        return START_STICKY; // Tell Android to recreate service if killed
    }

    /** The notification says "active" only when payments can really be seen and reported. */
    private void showStatus() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID, buildPersistentNotification());
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "HPG",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Maintains the background connection for approved payment app notifications.");
            channel.setShowBadge(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);

            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildPersistentNotification() {
        Intent openApp = new Intent(this, MainActivity.class);
        openApp.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 0, openApp, flags);

        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder = new Notification.Builder(this, CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this);
        }

        String listeners = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        String problem = null;
        if (!apiClient.isPaired()) {
            problem = "Open the app and connect this phone to your store.";
        } else if (listeners == null || !listeners.contains(getPackageName())) {
            problem = "Open the app and allow notification access.";
        } else if (Boolean.FALSE.equals(gatewayReachable)) {
            problem = "Cannot reach the gateway. Check the internet connection.";
        }

        builder.setContentTitle(problem == null ? "Payment gateway is active" : "Payment gateway is NOT active")
               .setContentText(problem == null ? "Reads Paytm payment received notifications only." : problem)
               .setOnlyAlertOnce(true)
               .setSmallIcon(android.R.drawable.stat_notify_chat)
               .setContentIntent(pendingIntent)
               .setOngoing(true); // Persistent notification cannot be swiped away

        return builder.build();
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        if (heartbeatHandler != null && heartbeatRunnable != null) {
            heartbeatHandler.removeCallbacks(heartbeatRunnable);
        }
        if (networkCallback != null) {
            try {
                ((ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE)).unregisterNetworkCallback(networkCallback);
            } catch (Exception ignored) {}
        }
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {}
        }
        Log.i(TAG, "HPG Foreground Service stopped.");
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    public static void start(Context context) {
        try {
            Intent serviceIntent = new Intent(context, ForegroundService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent);
            } else {
                context.startService(serviceIntent);
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to start ForegroundService: " + e.getMessage());
        }
    }
}
