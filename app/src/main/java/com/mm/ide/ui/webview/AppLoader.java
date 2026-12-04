package com.mm.ide.ui.webview;

import android.content.Context;
import android.os.Build;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.WebView;

import com.mm.ide.bridge.AndroidBridge;
import com.mm.ide.core.CoreRuntimeState;
import com.mm.ide.runtime.RuntimePaths;
import com.mm.ide.theme.ThemeManager;

import java.io.File;
import java.net.URLEncoder;

/**
 * Loads MiniMax Code's loopback origin (`http://127.0.0.1:<port>/#token=<bearerToken>`)
 * so `serverAuth.ts` automatically stores the session credential and connects to
 * `/api/v1/*` REST, `/api/v1/ws`, and `/api/android/pty`.
 */
public final class AppLoader {

    private static final String TAG = "WebViewHost";

    private AppLoader() {
    }

    public static void load(Context context, WebView webView, ThemeManager theme,
                            AndroidBridge bridge) {
        int port = bridge.getEnginePort();
        if (theme != null) {
            theme.applyToWebView(webView);
        }

        String origin = "http://127.0.0.1:" + port;
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                cm.setAcceptThirdPartyCookies(webView, false);
            }
        } catch (Exception e) {
            Log.w(TAG, "cookie setup warning: " + e.getMessage());
        }

        String resolvedTheme = (theme != null) ? theme.getTheme() : "dark";
        if (!"light".equals(resolvedTheme)) {
            resolvedTheme = "dark";
        }

        String serverToken = CoreRuntimeState.sessionToken;
        LocalAssetServer.setHostThemeHint(resolvedTheme);
        LocalAssetServer.setServerAuthToken(serverToken);
        bridge.setCoreOriginActive(true);
        try {
            File defaultWs = new RuntimePaths(context).getDefaultWorkspaceDir();
            if (defaultWs != null && !defaultWs.isDirectory()) {
                defaultWs.mkdirs();
            }
        } catch (Exception e) {
            Log.w(TAG, "default workspace mkdirs warning: " + e.getMessage());
        }

        String loadUrl = origin + "/";
        if (serverToken != null && !serverToken.isEmpty()) {
            try {
                loadUrl = origin + "/#token=" + URLEncoder.encode(serverToken, "UTF-8");
            } catch (Exception ignored) {
                loadUrl = origin + "/#token=" + serverToken;
            }
        }
        webView.loadUrl(loadUrl);
    }
}
