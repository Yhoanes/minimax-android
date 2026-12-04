package com.mm.ide.bridge;

import android.content.Context;

import com.mm.ide.runtime.RuntimeConfig;
import com.mm.ide.runtime.RuntimeManager;
import com.mm.ide.shell.ShizukuBridge;

import org.json.JSONObject;

/** Serializes the host configuration object exposed via Android.getConfigAuth(). */
public final class EngineConfigJson {

    private final Context appContext;
    private final RuntimeManager runtime;
    private final EngineBridge engine;
    private final ShizukuBridge shizuku;
    private final ThemeBridge theme;

    public EngineConfigJson(Context appContext, RuntimeManager runtime, EngineBridge engine,
                            ShizukuBridge shizuku, ThemeBridge theme) {
        this.appContext = appContext;
        this.runtime = runtime;
        this.engine = engine;
        this.shizuku = shizuku;
        this.theme = theme;
    }

    public String get() {
        try {
            JSONObject o = new JSONObject();
            o.put("productName", "minimax-android");
            o.put("packageName", appContext.getPackageName());
            o.put("csrfToken", engine.getCsrfToken());
            o.put("appVersion", RuntimeConfig.CORE_VERSION);
            o.put("releaseChannel", "stable");
            o.put("devMode", appContext.getPackageName().endsWith(".dev"));
            o.put("enginePort", engine.getPort());
            o.put("engineBaseUrl", engine.getBaseUrl());
            o.put("filesDir", appContext.getFilesDir().getAbsolutePath());
            o.put("runtimeDir", runtime.getRuntimeDir().getAbsolutePath());
            o.put("home", appContext.getFilesDir().getAbsolutePath());
            o.put("prefix", new java.io.File(appContext.getFilesDir(), "usr").getAbsolutePath());
            o.put("minimaxHome", runtime.getMinimaxDir().getAbsolutePath());
            o.put("minimaxDataDir", runtime.getMinimaxDataDir().getAbsolutePath());
            o.put("workspaceDir", runtime.getDefaultWorkspaceDir().getAbsolutePath());
            o.put("shizukuAvailable", shizuku.isAvailable());
            o.put("theme", theme.getTheme());
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }
}
