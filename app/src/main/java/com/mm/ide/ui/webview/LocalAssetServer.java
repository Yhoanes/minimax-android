package com.mm.ide.ui.webview;

import android.content.Context;
import android.net.Uri;
import android.util.Log;
import android.webkit.WebResourceResponse;

import com.mm.ide.core.CoreRuntimeState;
import com.mm.ide.util.IoUtil;
import com.mm.ide.util.LoopbackHost;
import com.mm.ide.util.MimeTypes;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Hybrid loopback asset & capability-token injection layer for MiniMax Code on Android:
 *  1. Neutralizes any stale ServiceWorker registration.
 *  2. Serves Android helper assets (`/__mm_android_boot.js`, `/__mm_plugins_catalog.json`,
 *     `/minimax-icon.png`) directly from `filesDir/web/` (while passing `/__mm_electron_preload.js`
 *     and `/__mm_ipc` to the Node host).
 *  3. Intercepts main-frame Next.js HTML documents (`/`, `/archon`, `/login`, `/onboarding`, etc.)
 *     to inject polyfills, frozen `window.Android` facade, `window.__MM_HOST_THEME__`,
 *     `window.__MM_SERVER_TOKEN__`, 256-bit `window.__MM_BRIDGE_TOKEN__`,
 *     `/__mm_electron_preload.js`, and `/__mm_android_boot.js`.
 */
public final class LocalAssetServer {

    private static final String TAG = "WebViewHost";
    private static volatile String hostThemeHint = "dark";
    private static volatile String serverAuthToken = "";

    public static void setHostThemeHint(String mode) {
        if (mode != null && !mode.isEmpty()) {
            hostThemeHint = mode;
        }
    }

    public static void setServerAuthToken(String token) {
        serverAuthToken = token != null ? token : "";
    }

    public WebResourceResponse intercept(Context context, Uri uri, String method,
                                         int enginePort, boolean isForMainFrame,
                                         String bridgeAuthToken) {
        return intercept(context, uri, method, enginePort, isForMainFrame, bridgeAuthToken, null);
    }

    private static boolean isMainFrameHtmlCandidate(String path) {
        if (path == null || path.isEmpty() || "/".equals(path)) {
            return true;
        }
        if (path.startsWith("/_next/") || path.startsWith("/_mavis/")
                || path.startsWith("/mavis/") || path.startsWith("/minimax-desktop/")
                || path.startsWith("/archon/api/") || path.startsWith("/api/")
                || path.startsWith("/__mm_")) {
            return false;
        }
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith("/")) {
            return true;
        }
        int lastSlash = lower.lastIndexOf('/');
        String lastSeg = lastSlash >= 0 ? lower.substring(lastSlash + 1) : lower;
        return !lastSeg.contains(".");
    }

    public WebResourceResponse intercept(Context context, Uri uri, String method,
                                         int enginePort, boolean isForMainFrame,
                                         String bridgeAuthToken, String rawBindingName) {
        if (uri == null || !"GET".equalsIgnoreCase(method)) {
            return null;
        }
        if (!LoopbackHost.isCoreOrigin(uri, enginePort)) {
            return null;
        }
        String path = uri.getPath();
        if (path == null || path.isEmpty()) {
            path = "/";
        }

        if ("/sw.js".equals(path)) {
            String unregSw = "self.addEventListener('install',function(){self.skipWaiting();});"
                    + "self.addEventListener('activate',function(e){e.waitUntil("
                    + "caches.keys().then(function(k){return Promise.all(k.map(function(n){return caches.delete(n);}));})"
                    + ".then(function(){return self.registration.unregister();}));});";
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse("application/javascript", "UTF-8", 200, "OK",
                    headers, new ByteArrayInputStream(unregSw.getBytes(StandardCharsets.UTF_8)));
        }

        // Serve static web assets from filesDir/web (excluding Node-generated /__mm_electron_preload.js & /__mm_ipc)
        if ((path.startsWith("/__mm_") && !path.startsWith("/__mm_electron_") && !path.startsWith("/__mm_ipc"))
                || "/minimax-icon.png".equals(path)) {
            String relPath = path.substring(1);
            File webDir = new File(context.getFilesDir(), "web");
            File target = new File(webDir, relPath);
            try {
                String canonicalWeb = webDir.getCanonicalPath();
                String canonicalTarget = target.getCanonicalPath();
                if (!canonicalTarget.startsWith(canonicalWeb + File.separator)) {
                    return null;
                }
                if (target.isFile() && target.canRead()) {
                    String mime = MimeTypes.getMimeType(target.getName());
                    String encoding = MimeTypes.isTextMime(mime) ? "UTF-8" : null;
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-store");
                    headers.put("X-Content-Type-Options", "nosniff");
                    InputStream bis = new BufferedInputStream(new FileInputStream(target), 32 * 1024);
                    return new WebResourceResponse(mime, encoding, 200, "OK", headers, bis);
                }
            } catch (Exception e) {
                Log.w(TAG, "failed serving " + path, e);
            }
            return null;
        }

        if (isForMainFrame && isMainFrameHtmlCandidate(path)) {
            return fetchAndInjectHtml(uri, path, bridgeAuthToken, rawBindingName);
        }

        return null;
    }

    private WebResourceResponse fetchAndInjectHtml(Uri uri, String path, String bridgeAuthToken, String rawBindingName) {
        HttpURLConnection conn = null;
        try {
            String html = null;
            String query = uri.getQuery();
            if (("/".equals(path) || "/index.html".equals(path)) && (query == null || query.isEmpty())) {
                html = CoreRuntimeState.consumeCachedInitialHtml();
            }
            if (html == null || html.isEmpty()) {
                String rawUrl = uri.toString();
                int hashIdx = rawUrl.indexOf('#');
                String cleanUrl = hashIdx >= 0 ? rawUrl.substring(0, hashIdx) : rawUrl;
                conn = (HttpURLConnection) new URL(cleanUrl).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(2500);
                conn.setReadTimeout(5000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml");
                if (serverAuthToken != null && !serverAuthToken.isEmpty()) {
                    conn.setRequestProperty("X-MM-Token", serverAuthToken);
                }

                int status = conn.getResponseCode();
                String contentType = conn.getContentType();
                if (status != 200 || contentType == null || !contentType.toLowerCase(Locale.ROOT).contains("text/html")) {
                    return null;
                }
                try (InputStream in = conn.getInputStream()) {
                    html = IoUtil.readAll(in, "UTF-8");
                }
            }
            String tokenInit = (bridgeAuthToken != null && !bridgeAuthToken.isEmpty())
                    ? "window.__MM_BRIDGE_TOKEN__=" + JSONObject.quote(bridgeAuthToken) + ";"
                    : "";
            String srvTok = (serverAuthToken != null && !serverAuthToken.isEmpty())
                    ? "window.__MM_SERVER_TOKEN__=" + JSONObject.quote(serverAuthToken) + ";"
                    : "";
            String rawBinding = (rawBindingName != null && !rawBindingName.isEmpty())
                    ? JSONObject.quote(rawBindingName)
                    : "\"Android\"";

            String facadeScript = "\n    <script>(function(){"
                    + "if(typeof Promise.withResolvers!=='function'){"
                    + "Promise.withResolvers=function(){var res,rej,p=new Promise(function(a,b){res=a;rej=b;});return{promise:p,resolve:res,reject:rej};};"
                    + "}"
                    + "window.__MM_HOST_THEME__=" + JSONObject.quote(hostThemeHint) + ";"
                    + tokenInit
                    + srvTok
                    + "var rn=" + rawBinding + ";"
                    + "var raw=window[rn];"
                    + "if(raw){"
                    + "try{delete window[rn];}catch(e){window[rn]=undefined;}"
                    + "var facade={};"
                    + "for(var k in raw){"
                    + "(function(m){if(typeof raw[m]==='function'){facade[m]=function(){return raw[m].apply(raw,arguments);};}})(k);"
                    + "}"
                    + "try{"
                    + "Object.freeze(facade);"
                    + "Object.defineProperty(window,'Android',{value:facade,writable:false,configurable:false,enumerable:true});"
                    + "Object.defineProperty(window,'AndroidBridge',{value:facade,writable:false,configurable:false,enumerable:true});"
                    + "}catch(e){window.Android=facade;window.AndroidBridge=facade;}"
                    + "}"
                    + "try{var cs=document.currentScript;if(cs){cs.textContent='';if(cs.parentNode)cs.parentNode.removeChild(cs);}}catch(e){}"
                    + "})();</script>\n";

            String preloadTag = html.contains("/__mm_electron_preload.js")
                    ? ""
                    : "    <script src=\"/__mm_electron_preload.js\"></script>\n";
            String bootTag = html.contains("/__mm_android_boot.js")
                    ? ""
                    : "    <script src=\"/__mm_android_boot.js\"></script>\n";
            String headInjection = facadeScript + preloadTag + bootTag;

            int headIdx = html.indexOf("<head>");
            if (headIdx >= 0) {
                html = html.substring(0, headIdx + 6) + headInjection + html.substring(headIdx + 6);
            } else {
                html = headInjection + html;
            }

            byte[] bytes = html.getBytes(StandardCharsets.UTF_8);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(
                    "text/html", "UTF-8", 200, "OK", headers, new ByteArrayInputStream(bytes));
        } catch (Exception e) {
            Log.w(TAG, "fetchAndInjectHtml fallback: " + e.getMessage());
            return null;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }
}
