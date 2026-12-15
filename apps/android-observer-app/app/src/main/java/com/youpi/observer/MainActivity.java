package com.youpi.observer;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ArrayAdapter;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    private static final int REQ_PERMISSIONS = 2001;

    private ApiClient apiClient;

    private TextView tvStatusBadge;
    private TextView tvDeviceDetails;
    private TextView tvBatteryStatus;
    private TextView tvNotificationStatus;
    private TextView tvObservationPolicy;

    private Button btnBatteryOpt;
    private Button btnNotifListener;
    private Button btnRequestPermissions;

    private EditText etGateway;
    private EditText etEmail;
    private EditText etPassword;
    private EditText etDeviceName;
    private Spinner spinnerStore;
    private Button btnLogin;
    private Button btnConnectStore;
    private Button btnUnpairDevice;
    private Button btnTestConnection;
    private String merchantSessionToken;
    private final List<org.json.JSONObject> availableStores = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        apiClient = new ApiClient(this);

        // Build premium, responsive modern UI programmatically
        ScrollView scrollView = new ScrollView(this);
        // Android 15+ draws apps behind the status and navigation bars; keep the content clear of them.
        scrollView.setFitsSystemWindows(true);
        scrollView.setFillViewport(true);
        scrollView.setBackgroundColor(Color.parseColor("#090d16"));

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(40, 48, 40, 48);

        // Header Title
        android.widget.ImageView logo = new android.widget.ImageView(this);
        // Looked up by name because the command-line APK build generates no R class.
        logo.setImageResource(getResources().getIdentifier("logo", "drawable", getPackageName()));
        logo.setContentDescription("HPG");
        logo.setBackgroundColor(Color.WHITE);
        logo.setPadding(24, 16, 24, 16);
        logo.setAdjustViewBounds(true);
        logo.setLayoutParams(new LinearLayout.LayoutParams(420, LinearLayout.LayoutParams.WRAP_CONTENT));
        root.addView(logo);

        TextView tvSubtitle = new TextView(this);
        tvSubtitle.setText("Manage your gateway and confirm Paytm payments");
        tvSubtitle.setTextColor(Color.parseColor("#94a3b8"));
        tvSubtitle.setTextSize(13f);
        tvSubtitle.setPadding(0, 4, 0, 32);
        root.addView(tvSubtitle);

        Button btnManage = createAccentButton("Manage my gateway");
        btnManage.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startActivity(new Intent(MainActivity.this, ManageActivity.class));
            }
        });
        root.addView(btnManage);

        // Status Card
        LinearLayout cardStatus = createCard();
        tvStatusBadge = new TextView(this);
        tvStatusBadge.setText("STATUS: CHECKING...");
        tvStatusBadge.setTextSize(15f);
        tvStatusBadge.setTypeface(null, Typeface.BOLD);
        cardStatus.addView(tvStatusBadge);

        tvDeviceDetails = new TextView(this);
        tvDeviceDetails.setText("Device ID: Checking...\nModel: " + Build.MANUFACTURER + " " + Build.MODEL);
        tvDeviceDetails.setTextColor(Color.parseColor("#cbd5e1"));
        tvDeviceDetails.setTextSize(12f);
        tvDeviceDetails.setPadding(0, 12, 0, 0);
        cardStatus.addView(tvDeviceDetails);
        root.addView(cardStatus);

        // Required permissions for background notification observation
        LinearLayout cardPerms = createCard();
        TextView tvPermTitle = new TextView(this);
        tvPermTitle.setText("System Permissions Checklist");
        tvPermTitle.setTextColor(Color.WHITE);
        tvPermTitle.setTextSize(15f);
        tvPermTitle.setTypeface(null, Typeface.BOLD);
        tvPermTitle.setPadding(0, 0, 0, 16);
        cardPerms.addView(tvPermTitle);

        tvBatteryStatus = createCheckItem("🔋 Battery Optimization:");
        cardPerms.addView(tvBatteryStatus);

        btnBatteryOpt = createAccentButton("Request Unrestricted Battery Mode");
        btnBatteryOpt.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                requestBatteryOptimizationExemption();
            }
        });
        cardPerms.addView(btnBatteryOpt);

        tvNotificationStatus = createCheckItem("🔔 Paytm notification access:");
        cardPerms.addView(tvNotificationStatus);

        tvObservationPolicy = createCheckItem("⚠ Caution: only Paytm payment received notifications are read. SMS, other apps and other Paytm alerts are ignored and never sent.");
        cardPerms.addView(tvObservationPolicy);

        btnRequestPermissions = createAccentButton("Grant Runtime Permissions");
        btnRequestPermissions.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                checkAndPromptRuntimePermissions();
            }
        });
        cardPerms.addView(btnRequestPermissions);

        btnNotifListener = createAccentButton("Enable UPI Notification Listener");
        btnNotifListener.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
            }
        });
        cardPerms.addView(btnNotifListener);

        // Many phones (Realme, Xiaomi, Oppo, Vivo) block start-after-reboot until it is allowed here.
        Button btnAutoStart = createAccentButton("Allow auto-start after reboot (turn on Auto launch)");
        btnAutoStart.setOnClickListener(v -> startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getPackageName()))));
        cardPerms.addView(btnAutoStart);

        root.addView(cardPerms);

        LinearLayout cardPairing = createCard();
        TextView tvPairTitle = new TextView(this);
        tvPairTitle.setText("Connect your merchant account");
        tvPairTitle.setTextColor(Color.WHITE);
        tvPairTitle.setTextSize(16f);
        tvPairTitle.setTypeface(null, Typeface.BOLD);
        cardPairing.addView(tvPairTitle);

        TextView tvPairDesc = new TextView(this);
        tvPairDesc.setText("Sign in with the same account used on the merchant dashboard, and this phone connects to your store. Your password is never saved.");
        tvPairDesc.setTextColor(Color.parseColor("#94a3b8"));
        tvPairDesc.setTextSize(13f);
        tvPairDesc.setPadding(0, 4, 0, 12);
        cardPairing.addView(tvPairDesc);

        etGateway = createEditText(apiClient.getBaseUrl(), "Gateway address, e.g. https://pay.example.com");
        etGateway.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        cardPairing.addView(etGateway);
        etEmail = createEditText("", "Merchant account email");
        etEmail.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        cardPairing.addView(etEmail);
        etPassword = createEditText("", "Password");
        etPassword.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        cardPairing.addView(etPassword);
        etDeviceName = createEditText(Build.MODEL, "Device name");
        cardPairing.addView(etDeviceName);

        btnLogin = createPrimaryButton("SIGN IN");
        btnLogin.setOnClickListener(v -> loginMerchant());
        cardPairing.addView(btnLogin);

        spinnerStore = new Spinner(this);
        spinnerStore.setVisibility(View.GONE);
        cardPairing.addView(spinnerStore);
        btnConnectStore = createAccentButton("Connect to selected store");
        btnConnectStore.setVisibility(View.GONE);
        btnConnectStore.setOnClickListener(v -> registerObserverDevice());
        cardPairing.addView(btnConnectStore);

        btnUnpairDevice = createDangerButton("Unpair & Reset Device");
        btnUnpairDevice.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                btnUnpairDevice.setEnabled(false);
                new Thread(() -> {
                    boolean disconnected = apiClient.unpair();
                    runOnUiThread(() -> {
                        if (disconnected) {
                            merchantSessionToken = null;
                            Toast.makeText(MainActivity.this, "Device disconnected.", Toast.LENGTH_SHORT).show();
                        } else {
                            // The old gateway may be gone for good (moved hosts); allow leaving it.
                            new android.app.AlertDialog.Builder(MainActivity.this)
                                    .setTitle("Cannot reach the gateway")
                                    .setMessage("Remove the pairing from this phone only? The old gateway will still list this device until you revoke it there. Unsent payment alerts are discarded.")
                                    .setPositiveButton("Remove", (dialog, which) -> {
                                        apiClient.clearLocalDeviceCredentials();
                                        merchantSessionToken = null;
                                        refreshUI();
                                    })
                                    .setNegativeButton("Keep", null)
                                    .show();
                        }
                        btnUnpairDevice.setEnabled(true);
                        refreshUI();
                    });
                }).start();
            }
        });
        btnUnpairDevice.setVisibility(View.GONE);
        cardPairing.addView(btnUnpairDevice);

        root.addView(cardPairing);

        btnTestConnection = createAccentButton("Test gateway connection");
        btnTestConnection.setOnClickListener(v -> new Thread(() -> {
            final boolean connected = apiClient.sendHeartbeat();
            runOnUiThread(() -> {
                Toast.makeText(
                    MainActivity.this,
                    connected ? "Gateway connection is healthy." : "Connection failed: " + apiClient.lastError,
                    Toast.LENGTH_LONG
                ).show();
                refreshUI();
            });
        }).start());
        root.addView(btnTestConnection);

        scrollView.addView(root);
        setContentView(scrollView);

        // Start Foreground Service daemon
        ForegroundService.start(this);

        // Check & prompt permissions on launch
        checkAndPromptRuntimePermissions();
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshUI();
    }

    private void refreshUI() {
        boolean paired = apiClient.isPaired();
        if (paired) {
            tvStatusBadge.setText("● STATUS: CONNECTED");
            tvStatusBadge.setTextColor(Color.parseColor("#10b981"));
            tvDeviceDetails.setText("Device ID: " + apiClient.getDeviceId() + "\nStore: " + apiClient.getStoreId() + "\nGateway: " + apiClient.getBaseUrl() + "\nModel: " + Build.MANUFACTURER + " " + Build.MODEL);
            etGateway.setVisibility(View.GONE);
            etEmail.setVisibility(View.GONE);
            etPassword.setVisibility(View.GONE);
            etDeviceName.setVisibility(View.GONE);
            btnLogin.setVisibility(View.GONE);
            spinnerStore.setVisibility(View.GONE);
            btnConnectStore.setVisibility(View.GONE);
            btnTestConnection.setVisibility(View.VISIBLE);
            btnUnpairDevice.setVisibility(View.VISIBLE);
        } else {
            tvStatusBadge.setText("○ STATUS: NOT CONNECTED");
            tvStatusBadge.setTextColor(Color.parseColor("#f59e0b"));
            tvDeviceDetails.setText("Sign in with your merchant account, select a store, and connect this device.");
            btnUnpairDevice.setVisibility(View.GONE);
            btnTestConnection.setVisibility(View.GONE);
            boolean selectingStore = merchantSessionToken != null;
            etGateway.setVisibility(selectingStore ? View.GONE : View.VISIBLE);
            etEmail.setVisibility(selectingStore ? View.GONE : View.VISIBLE);
            etPassword.setVisibility(selectingStore ? View.GONE : View.VISIBLE);
            etDeviceName.setVisibility(selectingStore ? View.VISIBLE : View.GONE);
            btnLogin.setVisibility(selectingStore ? View.GONE : View.VISIBLE);
            spinnerStore.setVisibility(selectingStore ? View.VISIBLE : View.GONE);
            btnConnectStore.setVisibility(selectingStore ? View.VISIBLE : View.GONE);
        }

        // Battery optimization status
        boolean batteryExempt = isBatteryOptimizationExempt();
        if (batteryExempt) {
            tvBatteryStatus.setText("🔋 Battery Optimization: EXEMPTED (Always Run in Background Active)");
            tvBatteryStatus.setTextColor(Color.parseColor("#10b981"));
            btnBatteryOpt.setVisibility(View.GONE);
        } else {
            tvBatteryStatus.setText("🔋 Battery Optimization: RESTRICTED (Action Required)");
            tvBatteryStatus.setTextColor(Color.parseColor("#ef4444"));
            btnBatteryOpt.setVisibility(View.VISIBLE);
        }

        // Notification permission status
        boolean hasNotif = true;
        if (Build.VERSION.SDK_INT >= 33) {
            hasNotif = checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        }
        if (hasNotif) {
            tvNotificationStatus.setText("🔔 App notifications: GRANTED");
            tvNotificationStatus.setTextColor(Color.parseColor("#10b981"));
        } else {
            tvNotificationStatus.setText("🔔 App notifications: MISSING (grant below)");
            tvNotificationStatus.setTextColor(Color.parseColor("#ef4444"));
        }

        String enabledListeners = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        boolean listenerEnabled = enabledListeners != null && enabledListeners.contains(getPackageName());
        tvNotificationStatus.setText(listenerEnabled
            ? "🔔 Paytm notification access: ENABLED"
            : "🔔 Paytm notification access: REQUIRED (enable below)");
        tvNotificationStatus.setTextColor(listenerEnabled ? Color.parseColor("#10b981") : Color.parseColor("#ef4444"));
        btnNotifListener.setVisibility(listenerEnabled ? View.GONE : View.VISIBLE);

        tvObservationPolicy.setTextColor(Color.parseColor("#f59e0b"));
        btnRequestPermissions.setVisibility(hasNotif ? View.GONE : View.VISIBLE);
    }

    private void loginMerchant() {
        String email = etEmail.getText().toString().trim();
        String password = etPassword.getText().toString();
        if (email.isEmpty() || password.isEmpty()) {
            Toast.makeText(this, "Enter your merchant email and password.", Toast.LENGTH_SHORT).show();
            return;
        }
        String gateway = etGateway.getText().toString().trim();
        if (!gateway.matches("(?i)https?://[^\\s/]+/*")) {
            Toast.makeText(this, "Enter the gateway address, starting with https:// or http://", Toast.LENGTH_LONG).show();
            return;
        }
        apiClient.setBaseUrl(gateway);
        btnLogin.setEnabled(false);
        new Thread(() -> {
            org.json.JSONObject response = apiClient.login(email, password);
            runOnUiThread(() -> {
                btnLogin.setEnabled(true);
                etPassword.setText("");
                if (response == null || !response.has("token")) {
                    Toast.makeText(this, "Sign-in failed: " + apiClient.lastError, Toast.LENGTH_LONG).show();
                    refreshUI();
                    return;
                }
                try {
                    merchantSessionToken = response.getString("token");
                    org.json.JSONArray stores = response.getJSONArray("stores");
                    availableStores.clear();
                    List<String> labels = new ArrayList<>();
                    for (int i = 0; i < stores.length(); i++) {
                        org.json.JSONObject store = stores.getJSONObject(i);
                        availableStores.add(store);
                        labels.add(store.optString("name", "Store"));
                    }
                    if (availableStores.isEmpty()) {
                        merchantSessionToken = null;
                        Toast.makeText(this, "This account has no active store access. Ask the merchant owner to grant access.", Toast.LENGTH_LONG).show();
                        return;
                    }
                    spinnerStore.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, labels));
                    refreshUI();
                    if (availableStores.size() == 1) registerObserverDevice();
                } catch (Exception e) {
                    merchantSessionToken = null;
                    Toast.makeText(this, "Could not load merchant stores: " + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        }).start();
    }

    private void registerObserverDevice() {
        if (merchantSessionToken == null || spinnerStore.getSelectedItemPosition() < 0) {
            Toast.makeText(this, "Sign in and select a store first.", Toast.LENGTH_SHORT).show();
            return;
        }
        String storeId = availableStores.get(spinnerStore.getSelectedItemPosition()).optString("id", "");
        btnConnectStore.setEnabled(false);
        new Thread(() -> {
            org.json.JSONObject response = apiClient.registerDevice(
                merchantSessionToken,
                storeId,
                etDeviceName.getText().toString()
            );
            runOnUiThread(() -> {
                btnConnectStore.setEnabled(true);
                if (response == null) {
                    Toast.makeText(this, "Device connection failed: " + apiClient.lastError, Toast.LENGTH_LONG).show();
                    return;
                }
                merchantSessionToken = null;
                etEmail.setText("");
                Toast.makeText(this, "Device connected to the selected store.", Toast.LENGTH_LONG).show();
                refreshUI();
                ForegroundService.start(this);
            });
        }).start();
    }

    private boolean isBatteryOptimizationExempt() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                return pm.isIgnoringBatteryOptimizations(getPackageName());
            }
        }
        return true;
    }

    private void requestBatteryOptimizationExemption() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + getPackageName()));
                startActivity(intent);
            } catch (Exception e) {
                try {
                    Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    startActivity(intent);
                } catch (Exception ex) {
                    Toast.makeText(this, "Could not open battery settings: " + ex.getMessage(), Toast.LENGTH_SHORT).show();
                }
            }
        }
    }

    private void checkAndPromptRuntimePermissions() {
        promptPermissionsActual();
    }

    private void promptPermissionsActual() {
        List<String> perms = new ArrayList<>();

        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                perms.add(Manifest.permission.POST_NOTIFICATIONS);
            }
        }

        if (!perms.isEmpty()) {
            requestPermissions(perms.toArray(new String[0]), REQ_PERMISSIONS);
        } else {
            // Check battery optimization exemption
            if (!isBatteryOptimizationExempt()) {
                requestBatteryOptimizationExemption();
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        refreshUI();
        ForegroundService.start(this);

        if (!isBatteryOptimizationExempt()) {
            requestBatteryOptimizationExemption();
        }
    }

    // UI Helper factories
    private LinearLayout createCard() {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(32, 32, 32, 32);

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#131b2e"));
        bg.setCornerRadius(24f);
        bg.setStroke(2, Color.parseColor("#1e293b"));
        card.setBackground(bg);

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 0, 0, 32);
        card.setLayoutParams(lp);
        return card;
    }

    private TextView createCheckItem(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(Color.parseColor("#cbd5e1"));
        tv.setTextSize(13f);
        tv.setPadding(0, 8, 0, 8);
        return tv;
    }

    private TextView createLabel(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(Color.parseColor("#94a3b8"));
        tv.setTextSize(12f);
        tv.setPadding(0, 12, 0, 6);
        return tv;
    }

    private EditText createEditText(String text, String hint) {
        EditText et = new EditText(this);
        et.setText(text);
        et.setHint(hint);
        et.setHintTextColor(Color.parseColor("#64748b"));
        et.setTextColor(Color.WHITE);
        et.setTextSize(14f);
        et.setPadding(24, 20, 24, 20);

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#0f172a"));
        bg.setCornerRadius(16f);
        bg.setStroke(2, Color.parseColor("#334155"));
        et.setBackground(bg);

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 0, 0, 16);
        et.setLayoutParams(lp);
        return et;
    }

    private Button createPrimaryButton(String text) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setTextColor(Color.WHITE);
        btn.setTextSize(14f);
        btn.setTypeface(null, Typeface.BOLD);
        btn.setPadding(32, 24, 32, 24);

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#2563eb"));
        bg.setCornerRadius(16f);
        btn.setBackground(bg);

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 16, 0, 12);
        btn.setLayoutParams(lp);
        return btn;
    }

    private Button createAccentButton(String text) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setTextColor(Color.parseColor("#38bdf8"));
        btn.setTextSize(12f);
        btn.setPadding(24, 16, 24, 16);

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#1e293b"));
        bg.setCornerRadius(14f);
        bg.setStroke(1, Color.parseColor("#0284c7"));
        btn.setBackground(bg);

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 8, 0, 12);
        btn.setLayoutParams(lp);
        return btn;
    }

    private Button createDangerButton(String text) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setTextColor(Color.parseColor("#f87171"));
        btn.setTextSize(13f);
        btn.setPadding(24, 16, 24, 16);

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#450a0a"));
        bg.setCornerRadius(14f);
        bg.setStroke(1, Color.parseColor("#dc2626"));
        btn.setBackground(bg);

        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 8, 0, 8);
        btn.setLayoutParams(lp);
        return btn;
    }
}
