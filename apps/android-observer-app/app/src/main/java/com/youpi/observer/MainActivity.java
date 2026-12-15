package com.youpi.observer;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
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
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/** Sign in first, then permissions, then the signed-in user's home. */
public class MainActivity extends Activity {
    private static final int REQ_NOTIFICATIONS = 2001;
    private static final int INK = Color.parseColor("#0B1B3F");
    private static final int MUTED = Color.parseColor("#667085");
    private static final int BLUE = Color.parseColor("#0A5CFF");
    private static final int PAPER = Color.parseColor("#FBF8F4");
    private static final int LINE = Color.parseColor("#EAE4DC");
    private static final int GOOD = Color.parseColor("#0E7C54");
    private static final int WARN = Color.parseColor("#B25E09");

    private enum Screen { SIGN_IN, SETUP, HOME }

    private ApiClient apiClient;
    private Screen screen;
    private LinearLayout root;
    /** Permissions already asked for automatically, so a "no" does not loop. */
    private final Set<String> asked = new HashSet<>();
    private boolean asking;
    private boolean connecting;
    private int homeLoad;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        apiClient = new ApiClient(this);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        getWindow().setStatusBarColor(PAPER);
        if (apiClient.isPaired()) ForegroundService.start(this);
        if (apiClient.getSession() == null) show(Screen.SIGN_IN);
        else show(permissionsMissing() || !apiClient.isPaired() ? Screen.SETUP : Screen.HOME);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Coming back from a system settings page. The sign-in form is left alone so typing is kept.
        if (screen != Screen.SIGN_IN) {
            show(screen);
            if (asking) askNextPermission();
        }
    }

    private void show(Screen next) {
        screen = next;
        ScrollView scroll = new ScrollView(this);
        // Android 15+ draws apps behind the status and navigation bars; keep the content clear of them.
        scroll.setFitsSystemWindows(true);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(PAPER);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(24), dp(20), dp(32));
        scroll.addView(root);
        setContentView(scroll);
        if (next == Screen.SIGN_IN) buildSignIn();
        else if (next == Screen.SETUP) buildSetup();
        else buildHome();
    }

    // ---------- sign in ----------

    private void buildSignIn() {
        root.addView(logo(150));
        root.addView(text("Welcome 👋", 28, INK, true), spaced(28));
        root.addView(text("Sign in with your merchant account and we'll set this phone up to confirm your Paytm payments.", 15, MUTED, false), spaced(6));

        LinearLayout card = card();
        EditText email = field(card, "Email", "you@yourshop.com", "",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        EditText password = field(card, "Password", "Your password", "",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        EditText gateway = field(card, "Gateway address", "https://pay.example.com", apiClient.getBaseUrl(),
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        Button signIn = primary("Sign in");
        signIn.setOnClickListener(v -> signIn(signIn, gateway.getText().toString().trim(),
                email.getText().toString().trim(), password));
        card.addView(signIn, spaced(18));
        root.addView(card, spaced(20));
        root.addView(text("🔒 Your password is never saved on this phone.", 13, MUTED, false), spaced(12));
    }

    private void signIn(Button button, String gateway, String email, EditText passwordField) {
        String password = passwordField.getText().toString();
        if (email.isEmpty() || password.isEmpty()) {
            toast("Please enter your email and password.");
            return;
        }
        if (!gateway.matches("(?i)https?://[^\\s/]+/*")) {
            toast("The gateway address should start with https:// or http://");
            return;
        }
        String previousGateway = apiClient.getBaseUrl();
        apiClient.setBaseUrl(gateway);
        button.setEnabled(false);
        button.setText("Signing in…");
        new Thread(() -> {
            JSONObject response = apiClient.login(email, password);
            boolean ok = response != null && response.has("token") && apiClient.saveSession(response);
            if (!ok) apiClient.setBaseUrl(previousGateway);
            // A phone paired to another gateway or merchant must not keep reporting there.
            else if (apiClient.isPaired() && (!previousGateway.equals(apiClient.getBaseUrl())
                    || !apiClient.getMerchantId().equals(response.optJSONObject("user").optString("merchantId")))) {
                apiClient.clearLocalDeviceCredentials();
            }
            runOnUiThread(() -> {
                passwordField.setText("");
                button.setEnabled(true);
                button.setText("Sign in");
                if (!ok) {
                    toast("Sign-in failed: " + apiClient.lastError);
                    return;
                }
                asked.clear();
                asking = true;
                show(Screen.SETUP);
                askNextPermission();
            });
        }).start();
    }

    // ---------- permissions and store ----------

    private boolean hasNotificationPermission() {
        return Build.VERSION.SDK_INT < 33
                || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isBatteryExempt() {
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        return pm == null || pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    private boolean hasListenerAccess() {
        String listeners = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        return listeners != null && listeners.contains(getPackageName());
    }

    private boolean permissionsMissing() {
        return !hasNotificationPermission() || !isBatteryExempt() || !hasListenerAccess();
    }

    /** One system prompt at a time; onResume brings us back here for the next one. */
    private void askNextPermission() {
        if (!hasNotificationPermission() && asked.add("notifications")) requestNotifications();
        else if (!isBatteryExempt() && asked.add("battery")) requestBatteryExemption();
        else if (!hasListenerAccess() && asked.add("listener")) openListenerSettings();
        else {
            asking = false;
            connectIfOneStore();
        }
    }

    private void requestNotifications() {
        if (Build.VERSION.SDK_INT >= 33) {
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFICATIONS);
        }
    }

    private void requestBatteryExemption() {
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            open(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        }
    }

    private void openListenerSettings() {
        toast("Find HPG in this list and turn it on.");
        open(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
    }

    private void open(Intent intent) {
        try {
            startActivity(intent);
        } catch (Exception e) {
            toast("Please open this from your phone's Settings app.");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        // onResume runs right after this and asks for the next one; asking here too would stack prompts.
        show(screen);
    }

    private void buildSetup() {
        root.addView(logo(96));
        root.addView(text("Let's get you set up", 26, INK, true), spaced(20));
        root.addView(text("A few quick permissions, so payments are confirmed even when the phone is locked.", 15, MUTED, false), spaced(6));

        LinearLayout card = card();
        step(card, hasNotificationPermission(), "Show notifications", "So you can see that HPG is running.", this::requestNotifications);
        step(card, isBatteryExempt(), "Keep running in the background", "Stops the phone from putting HPG to sleep.", this::requestBatteryExemption);
        step(card, hasListenerAccess(), "Read Paytm payment alerts", "Only \"payment received\" alerts. SMS and other apps are never read.", this::openListenerSettings);
        Button autoStart = secondary("Turn on auto-start after restart");
        autoStart.setOnClickListener(v -> openAutoStart());
        card.addView(autoStart, spaced(14));
        root.addView(card, spaced(20));

        LinearLayout store = card();
        if (apiClient.isPaired()) {
            store.addView(text("✅ This phone is connected to your store.", 15, GOOD, true));
        } else {
            store.addView(text("Which store is this phone for?", 16, INK, true));
            JSONArray stores = stores();
            if (stores.length() == 0) {
                store.addView(text("Your account has no store yet. Ask the merchant owner for access.", 14, WARN, false), spaced(8));
            }
            for (int i = 0; i < stores.length(); i++) {
                JSONObject item = stores.optJSONObject(i);
                Button choose = secondary(connecting ? "Connecting…" : "Connect " + item.optString("name", "Store"));
                choose.setEnabled(!connecting);
                choose.setOnClickListener(v -> connect(item.optString("id")));
                store.addView(choose, spaced(10));
            }
        }
        root.addView(store, spaced(14));

        Button next = primary(permissionsMissing() || !apiClient.isPaired() ? "Finish later" : "All done, take me home");
        next.setOnClickListener(v -> {
            asking = false;
            show(Screen.HOME);
        });
        root.addView(next, spaced(18));
    }

    private void step(LinearLayout card, boolean done, String title, String why, Runnable allow) {
        card.addView(text((done ? "✅ " : "⚪ ") + title, 16, INK, true), spaced(card.getChildCount() == 0 ? 0 : 16));
        card.addView(text(why, 13, MUTED, false), spaced(4));
        if (done) return;
        Button button = secondary("Allow");
        button.setOnClickListener(v -> allow.run());
        card.addView(button, spaced(8));
    }

    private void openAutoStart() {
        toast("Turn on Auto launch / Auto-start for HPG, if your phone has it.");
        open(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
    }

    private JSONArray stores() {
        JSONObject session = apiClient.getSession();
        JSONArray stores = session == null ? null : session.optJSONArray("stores");
        return stores == null ? new JSONArray() : stores;
    }

    private void connectIfOneStore() {
        if (!apiClient.isPaired() && stores().length() == 1) connect(stores().optJSONObject(0).optString("id"));
    }

    private void connect(String storeId) {
        JSONObject session = apiClient.getSession();
        if (session == null || connecting) return;
        connecting = true;
        show(screen);
        new Thread(() -> {
            JSONObject response = apiClient.registerDevice(session.optString("token"), storeId, Build.MODEL);
            runOnUiThread(() -> {
                connecting = false;
                if (response == null) toast("Could not connect this phone: " + apiClient.lastError);
                else ForegroundService.start(this);
                show(screen);
            });
        }).start();
    }

    // ---------- home ----------

    private void buildHome() {
        JSONObject session = apiClient.getSession();
        if (session == null) {
            show(Screen.SIGN_IN);
            return;
        }
        JSONObject user = session.optJSONObject("user");
        JSONObject merchant = session.optJSONObject("merchant");
        String name = user == null ? "" : user.optString("name", "").split(" ")[0];
        String storeName = "";
        for (int i = 0; i < stores().length(); i++) {
            JSONObject item = stores().optJSONObject(i);
            if (item.optString("id").equals(apiClient.getStoreId())) storeName = item.optString("name");
        }

        root.addView(logo(80));
        root.addView(text("Hi " + (name.isEmpty() ? "there" : name) + " 👋", 28, INK, true), spaced(18));
        String business = merchant == null ? "" : merchant.optString("businessName");
        root.addView(text(storeName.isEmpty() ? business : business + " · " + storeName, 15, MUTED, false), spaced(4));

        boolean ready = apiClient.isPaired() && !permissionsMissing();
        LinearLayout status = card();
        status.addView(text(ready ? "✅ All good — watching for payments" : "⚠️ Not watching for payments yet", 16, ready ? GOOD : WARN, true));
        status.addView(text(ready ? "Keep this phone charged and online." : "A step is still missing.", 13, MUTED, false), spaced(4));
        if (!ready) {
            Button fix = primary("Finish setup");
            fix.setOnClickListener(v -> show(Screen.SETUP));
            status.addView(fix, spaced(12));
        }
        root.addView(status, spaced(18));

        LinearLayout money = card();
        money.addView(text("Loading your payments…", 14, MUTED, false));
        root.addView(money, spaced(14));
        loadPayments(session.optString("token"), money);

        Button manage = primary("Payments, store & account settings");
        manage.setOnClickListener(v -> startActivity(new Intent(this, ManageActivity.class)));
        root.addView(manage, spaced(18));

        Button test = secondary("Test connection");
        test.setOnClickListener(v -> new Thread(() -> {
            boolean connected = apiClient.sendHeartbeat();
            runOnUiThread(() -> {
                toast(connected ? "Connected. Everything looks fine."
                        : apiClient.isPaired() ? "Could not connect: " + apiClient.lastError : "This phone is not connected to a store.");
                if (screen == Screen.HOME) show(Screen.HOME);
            });
        }).start());
        root.addView(test, spaced(10));

        Button autoStart = secondary("Auto-start after restart");
        autoStart.setOnClickListener(v -> openAutoStart());
        root.addView(autoStart, spaced(10));

        if (apiClient.isPaired()) {
            Button disconnect = secondary("Disconnect this phone");
            disconnect.setOnClickListener(v -> confirmDisconnect());
            root.addView(disconnect, spaced(10));
        }

        Button signOut = secondary("Sign out");
        signOut.setOnClickListener(v -> confirmSignOut());
        root.addView(signOut, spaced(10));

        String email = user == null ? "" : user.optString("email");
        String role = user == null ? "" : user.optString("role").toLowerCase();
        TextView footer = text("Signed in as " + email + (role.isEmpty() ? "" : " (" + role + ")"), 12, MUTED, false);
        footer.setGravity(Gravity.CENTER);
        root.addView(footer, spaced(18));
    }

    private void loadPayments(String token, LinearLayout card) {
        final int load = ++homeLoad;
        String store = apiClient.isPaired() ? apiClient.getStoreId() : "";
        new Thread(() -> {
            JSONObject data = apiClient.dashboard(token, store);
            String error = apiClient.lastError;
            runOnUiThread(() -> {
                if (load != homeLoad || screen != Screen.HOME) return;
                if (data == null && error.startsWith("HTTP 401")) {
                    apiClient.clearSession();
                    toast("Your sign-in expired. Please sign in again.");
                    show(Screen.SIGN_IN);
                    return;
                }
                card.removeAllViews();
                if (data == null) {
                    card.addView(text("Couldn't load payments. Check your internet and reopen the app.", 14, WARN, false));
                    card.addView(text(error, 12, MUTED, false), spaced(4));
                } else {
                    showPayments(card, data);
                }
            });
        }).start();
    }

    private void showPayments(LinearLayout card, JSONObject data) {
        JSONObject summary = data.optJSONObject("summary");
        if (summary == null) summary = new JSONObject();
        card.addView(text("Received today", 13, MUTED, false));
        card.addView(text("₹" + amountOf(summary, "today"), 34, INK, true), spaced(2));
        card.addView(text("This week ₹" + amountOf(summary, "week") + "   ·   This month ₹" + amountOf(summary, "month"), 13, MUTED, false), spaced(4));
        int review = summary.optInt("needsReview");
        if (review > 0) card.addView(text(review + " payment(s) need your review", 14, WARN, true), spaced(10));

        card.addView(text("Recent payments", 16, INK, true), spaced(20));
        JSONArray payments = data.optJSONArray("payments");
        if (payments == null || payments.length() == 0) {
            card.addView(text("Nothing yet. New payments will show up here.", 14, MUTED, false), spaced(8));
            return;
        }
        for (int i = 0; i < Math.min(payments.length(), 8); i++) {
            JSONObject payment = payments.optJSONObject(i);
            String status = payment.optString("status");
            boolean paid = status.endsWith("SUCCESS") || status.equals("RECONCILED");
            card.addView(text("₹" + payment.optString("amount") + "  ·  " + status.replace('_', ' ').toLowerCase(), 15, paid ? GOOD : INK, true), spaced(12));
            String from = payment.isNull("payerVpa") ? "Order " + payment.optString("orderId") : payment.optString("payerVpa");
            card.addView(text(from, 12, MUTED, false), spaced(2));
        }
    }

    private static String amountOf(JSONObject summary, String period) {
        JSONObject value = summary.optJSONObject(period);
        return value == null ? "0.00" : value.optString("amount", "0.00");
    }

    private void confirmSignOut() {
        new AlertDialog.Builder(this)
                .setTitle("Sign out?")
                .setMessage(apiClient.isPaired()
                        ? "This phone keeps confirming payments. To stop that, use \"Disconnect this phone\" first."
                        : "You'll need your password to sign in again.")
                .setPositiveButton("Sign out", (dialog, which) -> {
                    new Thread(apiClient::logout).start();
                    show(Screen.SIGN_IN);
                })
                .setNegativeButton("Stay", null)
                .show();
    }

    private void confirmDisconnect() {
        new AlertDialog.Builder(this)
                .setTitle("Disconnect this phone?")
                .setMessage("Payments will no longer be confirmed from this phone.")
                .setPositiveButton("Disconnect", (dialog, which) -> new Thread(() -> {
                    boolean disconnected = apiClient.unpair();
                    runOnUiThread(() -> {
                        if (!disconnected) offerLocalRemoval();
                        if (screen == Screen.HOME) show(Screen.HOME);
                    });
                }).start())
                .setNegativeButton("Keep", null)
                .show();
    }

    /** The old gateway may be gone for good (moved hosts); allow leaving it. */
    private void offerLocalRemoval() {
        new AlertDialog.Builder(this)
                .setTitle("Cannot reach the gateway")
                .setMessage("Remove the pairing from this phone only? The old gateway will still list this device until you revoke it there. Unsent payment alerts are discarded.")
                .setPositiveButton("Remove", (dialog, which) -> {
                    apiClient.clearLocalDeviceCredentials();
                    if (screen == Screen.HOME) show(Screen.HOME);
                })
                .setNegativeButton("Keep", null)
                .show();
    }

    // ---------- view helpers ----------

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    private LinearLayout.LayoutParams spaced(int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(top);
        return params;
    }

    private ImageView logo(int width) {
        ImageView logo = new ImageView(this);
        // Looked up by name because the command-line APK build generates no R class.
        logo.setImageResource(getResources().getIdentifier("logo", "drawable", getPackageName()));
        logo.setContentDescription("HPG");
        logo.setAdjustViewBounds(true);
        logo.setLayoutParams(new LinearLayout.LayoutParams(dp(width), ViewGroup.LayoutParams.WRAP_CONTENT));
        return logo;
    }

    private TextView text(String value, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        return view;
    }

    private static GradientDrawable shape(int fill, int stroke, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(fill);
        background.setCornerRadius(radius);
        background.setStroke(2, stroke);
        return background;
    }

    private LinearLayout card() {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(18), dp(18), dp(18), dp(18));
        card.setBackground(shape(Color.WHITE, LINE, dp(18)));
        return card;
    }

    private EditText field(LinearLayout card, String label, String hint, String value, int inputType) {
        card.addView(text(label, 13, INK, true), spaced(card.getChildCount() == 0 ? 0 : 14));
        EditText input = new EditText(this);
        input.setContentDescription(label);
        input.setHint(hint);
        input.setText(value);
        input.setInputType(inputType);
        input.setTextSize(16);
        input.setTextColor(INK);
        input.setHintTextColor(Color.parseColor("#98A2B3"));
        input.setBackground(shape(PAPER, LINE, dp(12)));
        input.setPadding(dp(14), dp(12), dp(14), dp(12));
        card.addView(input, spaced(6));
        return input;
    }

    private Button button(String label, int textColor, int fill, int stroke) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(15);
        button.setTextColor(textColor);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setBackground(shape(fill, stroke, dp(14)));
        button.setStateListAnimator(null);
        button.setMinHeight(dp(50));
        return button;
    }

    private Button primary(String label) {
        return button(label, Color.WHITE, BLUE, BLUE);
    }

    private Button secondary(String label) {
        return button(label, INK, Color.WHITE, LINE);
    }
}
