package com.youpi.observer;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** The store dashboard of the paired gateway, so every management feature is in the app. */
public class ManageActivity extends Activity {
    private static final int PICK_FILE = 1;
    private WebView web;
    private Uri home;
    private ValueCallback<Uri[]> fileCallback;

    /** Phones are paired with the API port (6100) on a LAN; the dashboard is served on the portal port. */
    static String dashboardUrl(String gatewayUrl) {
        return gatewayUrl.trim().replaceAll("/+$", "").replaceAll(":6100$", ":7000") + "/merchant";
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        home = Uri.parse(dashboardUrl(new ApiClient(this).getBaseUrl()));
        web = new WebView(this);
        web.setFitsSystemWindows(true);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        // Only the gateway's own pages load in this view (see below), so only they can call this.
        web.addJavascriptInterface(new Bridge(), "HPGApp");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (home.getScheme().equals(url.getScheme()) && home.getAuthority().equals(url.getAuthority())) {
                    if (url.getPath() != null && url.getPath().startsWith("/admin")) {
                        toast("Administrator pages open on the gateway computer.");
                        return true;
                    }
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (Exception e) {
                    toast("No app can open this link.");
                }
                return true;
            }

            private boolean signedIn;

            @Override
            public void onPageFinished(WebView view, String url) {
                // Hand the app's sign-in to the dashboard once, so the user is not asked twice.
                Uri page = Uri.parse(url);
                org.json.JSONObject session = new ApiClient(ManageActivity.this).getSession();
                if (!signedIn && session != null && home.getScheme().equals(page.getScheme())
                        && home.getAuthority().equals(page.getAuthority())) {
                    signedIn = true;
                    view.evaluateJavascript("if(!sessionStorage.getItem('youpi_merchant_session')){"
                            + "sessionStorage.setItem('youpi_merchant_session'," + org.json.JSONObject.quote(session.toString())
                            + ");location.reload()}", null);
                }
                // Browsers offer no clipboard over plain HTTP; route "Copy" through the app.
                view.evaluateJavascript("if(!navigator.clipboard)Object.defineProperty(navigator,'clipboard',"
                        + "{value:{writeText:function(t){HPGApp.copy(String(t));return Promise.resolve()}}})", null);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    toast("Cannot reach the gateway at " + home.getAuthority() + ". Check Wi-Fi and that it is running.");
                }
            }
        });

        // A WebChromeClient is also what makes the page's confirm() questions appear.
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), PICK_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        setContentView(web);
        web.loadUrl(home.toString());
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PICK_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            fileCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    private class Bridge {
        @JavascriptInterface
        public void copy(String text) {
            ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            clipboard.setPrimaryClip(ClipData.newPlainText("HPG", text));
        }

        @JavascriptInterface
        public void saveFile(String name, String text) {
            final String safe = name.replaceAll("[^A-Za-z0-9._-]", "_");
            String message;
            try {
                OutputStream out;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                    values.put(MediaStore.Downloads.MIME_TYPE, "text/csv");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    out = getContentResolver().openOutputStream(
                            getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values));
                    message = "Saved to Downloads: " + safe;
                } else {
                    File file = new File(getExternalFilesDir(null), safe);
                    out = new FileOutputStream(file);
                    message = "Saved: " + file.getAbsolutePath();
                }
                try {
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                } finally {
                    out.close();
                }
            } catch (Exception e) {
                message = "Could not save the file: " + e.getMessage();
            }
            final String shown = message;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    toast(shown);
                }
            });
        }
    }
}
