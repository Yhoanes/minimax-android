package com.mm.ide.core;

import android.content.Context;
import android.util.Log;

import com.mm.ide.runtime.RuntimeManager;
import com.mm.ide.util.CoreUrl;
import com.mm.ide.util.ErrorText;
import com.mm.ide.util.ProcessUtils;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.io.InputStreamReader;
import java.io.Writer;
import java.util.ArrayList;
import java.util.List;

/**
 * Supervises the native MiniMax Code server for its whole life. Installs/verifies,
 * launches, captures the startup token, exchanges it for a 30-day signed session cookie,
 * and auto-restarts on unexpected exits with exponential backoff.
 */
public final class CoreProcessSupervisor {

    private static final String TAG = "CoreProcessSupervisor";

    private final Context appContext;
    private final RuntimeManager runtime;
    private final OpenUrlWatcher openUrlWatcher;

    private volatile Process process;
    private volatile boolean stopping = false;
    private Thread worker;

    public CoreProcessSupervisor(Context context, RuntimeManager runtime,
                                 OpenUrlWatcher openUrlWatcher) {
        this.appContext = context.getApplicationContext();
        this.runtime = runtime;
        this.openUrlWatcher = openUrlWatcher;
    }

    public void start() {
        stopping = false;
        worker = new Thread(this::runCore, "CoreServerThread");
        worker.start();
    }

    public void stop() {
        stopping = true;
        destroy(process);
        if (worker != null) {
            worker.interrupt();
        }
    }

    /** Triggers a clean supervised restart of the MiniMax Code process. */
    public void restartProcess() {
        Process p = process;
        if (p != null) {
            destroy(p);
        }
    }

    private void runCore() {
        int attempt = 0;
        while (!stopping) {
            Writer log = CoreLogWriter.open(appContext.getFilesDir());
            try {
                CoreRuntimeState.httpsPort = runtime.getHttpsPort();
                CoreRuntimeState.lastError = null;
                CoreRuntimeState.restarting = false;
                CoreRuntimeState.launchUrl = null;
                CoreRuntimeState.sessionSetCookieRaw = null;
                CoreRuntimeState.sessionCookieHeader = null;
                CoreRuntimeState.setCachedInitialHtml(null);
                Process proc = CoreLauncher.launch(runtime, appContext.getFilesDir());
                process = proc;

                final Writer streamWriter = log;
                Thread streamer = new Thread(() -> streamLog(proc, streamWriter), "CoreStreamThread");
                streamer.setDaemon(true);
                streamer.start();

                if (!waitForReady(proc, log)) {
                    if (stopping) {
                        break;
                    }
                    destroy(proc);
                    attempt++;
                    if (attempt > CoreRestartPolicy.MAX_RESTARTS) {
                        CoreRuntimeState.restarting = false;
                        if (CoreRuntimeState.lastError == null) {
                            CoreRuntimeState.lastError =
                                    "MiniMax Code server did not become ready within " + CoreReadyProbe.READY_TIMEOUT_MS + "ms";
                        }
                        CoreRuntimeState.notifyStateChanged();
                        CoreLogWriter.writeLine(log, CoreRuntimeState.lastError);
                        break;
                    }
                    long delay = CoreRestartPolicy.delayFor(attempt);
                    CoreRuntimeState.restarting = true;
                    CoreRuntimeState.lastError = "MiniMax Code startup timed out; retrying in " + (delay / 1000)
                            + "s (" + attempt + "/" + CoreRestartPolicy.MAX_RESTARTS + ")";
                    CoreRuntimeState.notifyStateChanged();
                    Log.w(TAG, CoreRuntimeState.lastError);
                    CoreLogWriter.writeLine(log, CoreRuntimeState.lastError);
                    CoreLogWriter.closeQuietly(log);
                    log = null;
                    sleepInterruptible(delay);
                    continue;
                }

                long readyAt = System.currentTimeMillis();
                try {
                    proc.waitFor();
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                }
                if (stopping) {
                    break;
                }

                int code = ProcessUtils.exitCode(proc);
                if (System.currentTimeMillis() - readyAt >= CoreRestartPolicy.SUSTAINED_READY_MS) {
                    attempt = 0;
                }
                CoreRuntimeState.serverUrl = null;
                attempt++;
                String tail = getLastLinesFromLog(appContext.getFilesDir(), 15);
                if (attempt > CoreRestartPolicy.MAX_RESTARTS) {
                    CoreRuntimeState.restarting = false;
                    CoreRuntimeState.lastError = "MiniMax Code exited " + CoreRestartPolicy.MAX_RESTARTS
                            + " times; giving up (last exit code " + code + ")"
                            + (tail.isEmpty() ? "" : "\n--- core.log tail ---\n" + tail);
                    CoreRuntimeState.notifyStateChanged();
                    CoreLogWriter.writeLine(log, CoreRuntimeState.lastError);
                    break;
                }
                long delay = CoreRestartPolicy.delayFor(attempt);
                CoreRuntimeState.restarting = true;
                CoreRuntimeState.lastError = "MiniMax Code restarting in " + (delay / 1000) + "s (attempt "
                        + attempt + "/" + CoreRestartPolicy.MAX_RESTARTS + ", code " + code + ")";
                CoreRuntimeState.notifyStateChanged();
                Log.w(TAG, CoreRuntimeState.lastError);
                CoreLogWriter.writeLine(log, CoreRuntimeState.lastError);
                CoreLogWriter.closeQuietly(log);
                log = null;
                sleepInterruptible(delay);
            } catch (Exception e) {
                if (stopping) {
                    break;
                }
                Log.e(TAG, "MiniMax Code start failed", e);
                CoreRuntimeState.lastError = ErrorText.describe(e);
                CoreRuntimeState.notifyStateChanged();
                CoreLogWriter.writeLine(log, "MiniMax Code start failed: " + CoreRuntimeState.lastError);
                break;
            } finally {
                CoreLogWriter.closeQuietly(log);
            }
        }
    }

    private boolean waitForReady(Process proc, Writer log) {
        long start = System.currentTimeMillis();
        String csrf = runtime.getCsrfToken();
        while (System.currentTimeMillis() - start < CoreReadyProbe.READY_TIMEOUT_MS) {
            if (stopping) {
                return false;
            }
            if (!ProcessUtils.isAlive(proc)) {
                int code = ProcessUtils.exitCode(proc);
                ProcessUtils.sleep(200);
                String lastLogs = getLastLinesFromLog(appContext.getFilesDir(), 12);
                CoreRuntimeState.lastError = "MiniMax Code exited before becoming ready (exit code " + code + ")"
                        + (lastLogs.isEmpty() ? "" : "\n--- core.log tail ---\n" + lastLogs);
                CoreLogWriter.writeLine(log, CoreRuntimeState.lastError);
                return false;
            }
            int port = CoreRuntimeState.httpsPort;
            if (CoreReadyProbe.probeOnce(port, csrf)) {
                port = CoreRuntimeState.httpsPort;
                CoreReadyProbe.warmDefaultWorkspace(port, csrf, runtime.getDefaultWorkspaceDir());
                String sessionToken = CoreReadyProbe.mintSessionToken(port, csrf);
                CoreRuntimeState.sessionToken = sessionToken;
                CoreRuntimeState.serverUrl = CoreUrl.baseUrl(port) + "/";
                CoreRuntimeState.lastError = null;
                CoreRuntimeState.restarting = false;
                CoreRuntimeState.readyGeneration++;
                CoreRuntimeState.notifyStateChanged();
                Log.i(TAG, "MiniMax Code ready: " + CoreRuntimeState.serverUrl
                        + " (sessionCookie=" + (CoreRuntimeState.sessionCookieHeader != null) + ")");
                CoreLogWriter.writeLine(log, "MiniMax Code ready: " + CoreRuntimeState.serverUrl);
                return true;
            }
        }
        return false;
    }

    private void streamLog(Process proc, Writer log) {
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(proc.getInputStream()))) {
            String line;
            while ((line = reader.readLine()) != null) {
                int kmIdx = line.indexOf("minimax web: http");
                if (kmIdx >= 0) {
                    String url = line.substring(kmIdx + "minimax web: ".length()).trim();
                    int boundPort = parsePortFromUrl(url);
                    synchronized (CoreRuntimeState.LAUNCH_URL_LOCK) {
                        if (boundPort > 0 && boundPort != CoreRuntimeState.httpsPort) {
                            Log.i(TAG, "MiniMax Code bound to dynamic port " + boundPort
                                    + " (requested " + CoreRuntimeState.httpsPort + ")");
                            CoreRuntimeState.httpsPort = boundPort;
                        }
                        CoreRuntimeState.launchUrl = url;
                        CoreRuntimeState.LAUNCH_URL_LOCK.notifyAll();
                    }
                    Log.i(TAG, "Captured MiniMax Code launch readiness signal on loopback (port "
                            + CoreRuntimeState.httpsPort + ")");
                    CoreLogWriter.writeLine(log, "minimax web: [launch-token captured on port "
                            + CoreRuntimeState.httpsPort + "]");
                    continue;
                }
                String safeLine = CoreLogRedactor.redact(line);
                Log.d(TAG, safeLine);
                CoreLogWriter.writeLine(log, safeLine);
                if (line.contains("android-oauth-complete")) {
                    Log.i(TAG, "OAuth completed in browser; bringing MiniMax Code task to front");
                    com.mm.ide.oauth.OAuthCallbackActivity.bringAppToFront(appContext);
                }
                openUrlWatcher.handleStreamLine(line);
            }
        } catch (Exception e) {
            Log.w(TAG, "log stream ended", e);
        }
    }

    private void sleepInterruptible(long ms) {
        long end = System.currentTimeMillis() + ms;
        while (!stopping) {
            long left = end - System.currentTimeMillis();
            if (left <= 0) {
                return;
            }
            ProcessUtils.sleep(Math.min(left, 250));
        }
    }

    private static int parsePortFromUrl(String url) {
        if (url == null || url.isEmpty()) {
            return -1;
        }
        try {
            return new java.net.URL(url).getPort();
        } catch (Exception ignored) {
            return -1;
        }
    }

    private static void destroy(Process proc) {
        if (proc != null) {
            proc.destroy();
        }
    }

    private static String getLastLinesFromLog(File filesDir, int maxLines) {
        File logFile = new File(filesDir, "logs/core.log");
        if (!logFile.isFile()) {
            return "";
        }
        java.util.ArrayDeque<String> lines = new java.util.ArrayDeque<>(maxLines + 1);
        try (java.io.RandomAccessFile raf = new java.io.RandomAccessFile(logFile, "r")) {
            long len = raf.length();
            long start = Math.max(0L, len - 16384L);
            raf.seek(start);
            byte[] tail = new byte[(int) (len - start)];
            raf.readFully(tail);
            String chunk = new String(tail, java.nio.charset.StandardCharsets.UTF_8);
            int idx = start > 0 ? chunk.indexOf('\n') + 1 : 0;
            for (String line : chunk.substring(Math.max(0, idx)).split("\r?\n")) {
                if (lines.size() >= maxLines) {
                    lines.pollFirst();
                }
                lines.addLast(line);
            }
        } catch (Exception ignored) {
        }
        StringBuilder sb = new StringBuilder();
        boolean first = true;
        for (String l : lines) {
            if (!first) sb.append('\n');
            first = false;
            sb.append(l);
        }
        return sb.toString();
    }
}
