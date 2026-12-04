package com.mm.ide.oauth;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebView;

import com.mm.ide.core.CoreRuntimeState;
import com.mm.ide.ui.MainActivity;
import com.mm.ide.ui.launcher.LauncherDarkActivity;
import com.mm.ide.ui.launcher.LauncherLightActivity;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Zero-UI deep-link trampoline (`minimax://`, `minimax-cn://`, `minimaxcode://`) that
 * forwards the callback URI to the local MiniMax Electron host and pulls the running
 * MiniMax Code workspace back in front of Chrome Custom Tabs immediately.
 */
public final class OAuthCallbackActivity extends Activity {

    private static final String TAG = "OAuthCallback";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        final String dataUri = getIntent() != null ? getIntent().getDataString() : null;
        Log.i(TAG, "Deep-link callback trampoline invoked");
        if (dataUri != null && !dataUri.isEmpty()) {
            forwardDeepLinkAsync(dataUri);
        }
        bringAppToFront(this);
        finish();
        overridePendingTransition(0, 0);
    }

    private static void forwardDeepLinkAsync(final String rawUri) {
        Thread t = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                int port = CoreRuntimeState.httpsPort;
                if (port <= 0) return;
                conn = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/android/deeplink").openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(1500);
                conn.setReadTimeout(2500);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                String tok = CoreRuntimeState.csrfToken;
                if (tok != null && !tok.isEmpty()) {
                    conn.setRequestProperty("X-MM-Token", tok);
                }
                JSONObject body = new JSONObject();
                body.put("url", rawUri);
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
                conn.getResponseCode();
            } catch (Throwable ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "MmDeepLinkForward");
        t.setDaemon(true);
        t.start();
    }

    public static void bringAppToFront(final Context context) {
        if (context == null) {
            return;
        }
        final Context appCtx = context.getApplicationContext();
        MAIN.post(() -> {
            MainActivity active = MainActivity.activeActivity;
            if (active != null && !active.isFinishing() && !active.isDestroyed()) {
                try {
                    ActivityManager am = (ActivityManager) appCtx.getSystemService(Context.ACTIVITY_SERVICE);
                    if (am != null) {
                        am.moveTaskToFront(active.getTaskId(), ActivityManager.MOVE_TASK_NO_USER_ACTION);
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "moveTaskToFront notice: " + t.getMessage());
                }
            }
            try {
                Class<?> targetClass = (active != null && !active.isFinishing() && !active.isDestroyed())
                        ? active.getClass()
                        : resolveEnabledLauncherClass(appCtx);
                Intent launch = new Intent(appCtx, targetClass);
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP
                        | Intent.FLAG_ACTIVITY_SINGLE_TOP
                        | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
                context.startActivity(launch);
            } catch (Throwable t) {
                Log.w(TAG, "bringAppToFront startActivity notice: " + t.getMessage());
            }
            if (active != null) {
                WebView wv = active.getWebView();
                if (wv != null) {
                    try {
                        wv.onResume();
                        wv.resumeTimers();
                        wv.evaluateJavascript(
                                "try{window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));}catch(e){}",
                                null);
                    } catch (Throwable ignored) {
                    }
                }
            }
        });
    }

    private static Class<?> resolveEnabledLauncherClass(Context appCtx) {
        try {
            PackageManager pm = appCtx.getPackageManager();
            int lightState = pm.getComponentEnabledSetting(
                    new ComponentName(appCtx, LauncherLightActivity.class));
            if (lightState == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) {
                return LauncherLightActivity.class;
            }
        } catch (Throwable ignored) {
        }
        return LauncherDarkActivity.class;
    }
}
