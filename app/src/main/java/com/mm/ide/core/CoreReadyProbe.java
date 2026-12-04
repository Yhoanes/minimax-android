package com.mm.ide.core;

import android.util.Log;

import com.mm.ide.util.IoUtil;
import com.mm.ide.util.ProcessUtils;

import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Probes MiniMax Code's loopback minimax-serve readiness (`/api/v1/healthz` and
 * `/api/android/health`), and pre-fetches the root `GET /` HTML for zero-latency
 * WebView boot.
 */
public final class CoreReadyProbe {

    private static final String TAG = "CoreReadyProbe";
    public static final long READY_TIMEOUT_MS = 60_000L;

    private CoreReadyProbe() {
    }

    public static boolean probeOnce(int port, String csrf) {
        // Wait for MiniMax Code's stdout launch readiness signal first so we know the exact
        // bound port (even if another IDE occupied the preferred port and MiniMax auto-bumped)
        // and never spam a foreign loopback process while Node is still booting.
        if (CoreRuntimeState.launchUrl == null || CoreRuntimeState.launchUrl.isEmpty()) {
            synchronized (CoreRuntimeState.LAUNCH_URL_LOCK) {
                if (CoreRuntimeState.launchUrl == null || CoreRuntimeState.launchUrl.isEmpty()) {
                    try {
                        CoreRuntimeState.LAUNCH_URL_LOCK.wait(200);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        return false;
                    }
                }
            }
            if (CoreRuntimeState.launchUrl == null || CoreRuntimeState.launchUrl.isEmpty()) {
                return false;
            }
            port = CoreRuntimeState.httpsPort;
        }

        // Step 1: Verify MiniMax Code's Android-specific health endpoint responds 200 OK
        HttpURLConnection healthConn = null;
        boolean healthy = false;
        try {
            healthConn = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/android/health").openConnection();
            healthConn.setInstanceFollowRedirects(false);
            healthConn.setRequestMethod("GET");
            healthConn.setConnectTimeout(1500);
            healthConn.setReadTimeout(2500);
            healthConn.setRequestProperty("Accept", "application/json");
            if (healthConn.getResponseCode() == 200) {
                healthy = true;
            }
        } catch (Exception e) {
            Log.d(TAG, "health retry on port " + port + ": " + e.getMessage());
        } finally {
            if (healthConn != null) {
                healthConn.disconnect();
            }
        }

        if (!healthy) {
            ProcessUtils.sleep(50);
            return false;
        }

        // Step 2: Pre-fetch root HTML so WebView gets immediate first-frame injection
        HttpURLConnection htmlConn = null;
        try {
            htmlConn = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/").openConnection();
            htmlConn.setInstanceFollowRedirects(false);
            htmlConn.setRequestMethod("GET");
            htmlConn.setConnectTimeout(1500);
            htmlConn.setReadTimeout(2500);
            htmlConn.setRequestProperty("Accept", "text/html,application/xhtml+xml");
            if (htmlConn.getResponseCode() == 200) {
                String ct = htmlConn.getContentType();
                if (ct != null && ct.toLowerCase().contains("text/html")) {
                    try (InputStream in = htmlConn.getInputStream()) {
                        String html = IoUtil.readAll(in, "UTF-8");
                        if (html != null && !html.isEmpty()) {
                            CoreRuntimeState.setCachedInitialHtml(html);
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (htmlConn != null) {
                htmlConn.disconnect();
            }
        }

        return true;
    }

    public static void warmDefaultWorkspace(int port, String token, File workspaceDir) {
        if (workspaceDir != null && !workspaceDir.isDirectory()) {
            workspaceDir.mkdirs();
        }
    }

    public static String mintSessionToken(int port, String token) {
        return token != null ? token : "";
    }
}
