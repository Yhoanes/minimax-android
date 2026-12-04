/* MiniMax Code for Android — WebView Compatibility Polyfills & Full Desktop-Parity Platform Bridge
 *
 * Responsibilities:
 *  1. Idempotent ES2024+ WebView polyfills (AbortSignal.any/timeout, Promise.withResolvers, Object.hasOwn, randomUUID)
 *  2. Capability-hardened AndroidBridge binding (256-bit __MM_BRIDGE_TOKEN__ captured in private closure & scrubbed)
 *  3. Zero-flicker native splash dismissal (onUiReady) synchronized with Next.js #__next hydration
 *  4. Pure Black OLED (#000000) engine + bidirectional Android status/navigation bar theme sync
 *  5. Full Arabic BiDi/RTL support (dir="auto" on prose/composer, strict dir="ltr" on code/diffs/xterm) + IME viewport fit
 *  6. Native Android Workspace Picker (SAF DocumentTree + quick paths + new project folder creation)
 *  7. Native GitHub Releases OTA Updater mapped directly onto MiniMax's updater:* IPC contract
 *  8. Integrated Android ARM64 Native MCP & Skills Marketplace inside Settings (zero floating debug buttons)
 */
(function () {
  "use strict";

  // 0. Idempotent WebView Compatibility Polyfills
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any !== "function") {
    AbortSignal.any = function (signals) {
      var controller = new AbortController();
      var list = Array.prototype.slice.call(signals || []);
      for (var i = 0; i < list.length; i++) {
        var sig = list[i];
        if (sig && sig.aborted) {
          controller.abort(sig.reason);
          return controller.signal;
        }
      }
      for (var j = 0; j < list.length; j++) {
        (function (s) {
          if (!s || typeof s.addEventListener !== "function") return;
          s.addEventListener("abort", function () {
            if (!controller.signal.aborted) controller.abort(s.reason);
          }, { once: true });
        })(list[j]);
      }
      return controller.signal;
    };
  }

  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout !== "function") {
    AbortSignal.timeout = function (ms) {
      var controller = new AbortController();
      setTimeout(function () {
        try {
          controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
        } catch (_) {
          controller.abort();
        }
      }, ms);
      return controller.signal;
    };
  }

  if (typeof Promise !== "undefined" && typeof Promise.withResolvers !== "function") {
    Promise.withResolvers = function () {
      var resolve, reject;
      var promise = new Promise(function (res, rej) {
        resolve = res;
        reject = rej;
      });
      return { promise: promise, resolve: resolve, reject: reject };
    };
  }

  if (typeof Object.hasOwn !== "function") {
    Object.hasOwn = function (obj, prop) {
      return Object.prototype.hasOwnProperty.call(obj, prop);
    };
  }

  if (!Array.prototype.toSorted) {
    Object.defineProperty(Array.prototype, "toSorted", {
      value: function (compareFn) {
        var copy = Array.prototype.slice.call(this);
        return compareFn !== undefined ? copy.sort(compareFn) : copy.sort();
      },
      writable: true,
      configurable: true
    });
  }

  if (!Array.prototype.toReversed) {
    Object.defineProperty(Array.prototype, "toReversed", {
      value: function () {
        return Array.prototype.slice.call(this).reverse();
      },
      writable: true,
      configurable: true
    });
  }

  if (typeof window.crypto !== "undefined" && typeof window.crypto.randomUUID !== "function"
      && typeof window.crypto.getRandomValues === "function") {
    window.crypto.randomUUID = function () {
      var buf = new Uint8Array(16);
      window.crypto.getRandomValues(buf);
      buf[6] = (buf[6] & 0x0f) | 0x40;
      buf[8] = (buf[8] & 0x3f) | 0x80;
      var hex = [];
      for (var i = 0; i < 16; i++) hex.push((buf[i] + 0x100).toString(16).slice(1));
      return hex.slice(0, 4).join("") + "-" + hex.slice(4, 6).join("") + "-"
        + hex.slice(6, 8).join("") + "-" + hex.slice(8, 10).join("") + "-" + hex.slice(10, 16).join("");
    };
  }
})();

(function () {
  "use strict";

  function getHost() {
    var h = window.Android || window.AndroidBridge || null;
    if (h && !window.AndroidBridge) {
      try { window.AndroidBridge = h; } catch (_) {}
    }
    return h;
  }

  if (window.__MM_ANDROID_BOOTED__ && getHost()) return;

  // Capture capability & server tokens into private closure and scrub from window immediately
  var BRIDGE_TOKEN = typeof window.__MM_BRIDGE_TOKEN__ === "string" ? window.__MM_BRIDGE_TOKEN__ : "";
  var SERVER_TOKEN = typeof window.__MM_SERVER_TOKEN__ === "string" ? window.__MM_SERVER_TOKEN__ : "";
  try { delete window.__MM_BRIDGE_TOKEN__; } catch (_) { window.__MM_BRIDGE_TOKEN__ = undefined; }
  try { delete window.__MM_SERVER_TOKEN__; } catch (_) { window.__MM_SERVER_TOKEN__ = undefined; }

  if (SERVER_TOKEN) {
    try { sessionStorage.setItem("__mm_srv_tok", SERVER_TOKEN); } catch (_) {}
  } else {
    try { SERVER_TOKEN = sessionStorage.getItem("__mm_srv_tok") || ""; } catch (_) {}
  }

  if (getHost()) {
    window.__MM_ANDROID_BOOTED__ = true;
  }

  // Unregister any stale ServiceWorker on loopback
  try {
    if (navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === "function") {
      navigator.serviceWorker.getRegistrations().then(function (regs) {
        regs.forEach(function (r) { r.unregister(); });
      }).catch(function () {});
    }
  } catch (_) {}

  // Locale & BiDi/RTL detection (EN / ZH / ES / AR)
  function detectLang() {
    try {
      var saved = localStorage.getItem("mm_android_lang") || document.documentElement.getAttribute("lang") || "";
      if (!saved && typeof navigator !== "undefined" && navigator.language) {
        saved = navigator.language;
      }
      var low = String(saved || "en").toLowerCase();
      if (low.indexOf("ar") === 0) return "ar";
      if (low.indexOf("es") === 0) return "es";
      if (low.indexOf("zh") === 0) return "zh";
    } catch (_) {}
    return "en";
  }

  var I18N = {
    en: {
      hubTitle: "MiniMax Android Engine & Native Plugins",
      hubSub: "ARM64 Bionic + glibc v2.44 • Hardware Keystore AES-256-GCM",
      oledTitle: "OLED Pure Black (#000000)",
      oledDesc: "True zero-nit AMOLED background for dark mode",
      otaTitle: "App Updates (GitHub Releases OTA)",
      otaCheck: "Check Update",
      otaDownload: "Download APK",
      otaInstall: "Install Now",
      otaLatest: "Up to date",
      pluginsTitle: "Native ARM64 MCP & CLI Plugins",
      pluginsRefresh: "Refresh Catalog",
      install: "Install",
      installing: "Installing...",
      uninstall: "Remove",
      enabled: "Enabled",
      disabled: "Disabled",
      dirTitle: "Select Workspace Folder",
      dirSub: "Choose a project folder for MiniMax Code agent & terminal",
      dirSaf: "Browse Device Storage (System Picker)",
      dirDocs: "Shared Documents / MiniMaxCode",
      dirDown: "Shared Downloads",
      dirInternal: "App Private Workspace ($HOME/workspace)",
      dirNewPlaceholder: "New project folder name...",
      dirCreate: "Create & Open",
      cancel: "Cancel",
      close: "Close"
    },
    es: {
      hubTitle: "Motor Android y Plugins Nativos ARM64",
      hubSub: "ARM64 Bionic + glibc v2.44 • Keystore Hardware AES-256-GCM",
      oledTitle: "Negro Puro OLED (#000000)",
      oledDesc: "Fondo AMOLED real #000000 en modo oscuro",
      otaTitle: "Actualizaciones OTA (GitHub Releases)",
      otaCheck: "Buscar actualización",
      otaDownload: "Descargar APK",
      otaInstall: "Instalar ahora",
      otaLatest: "Al día",
      pluginsTitle: "Plugins MCP y CLI Nativos ARM64",
      pluginsRefresh: "Actualizar catálogo",
      install: "Instalar",
      installing: "Instalando...",
      uninstall: "Eliminar",
      enabled: "Activo",
      disabled: "Inactivo",
      dirTitle: "Seleccionar carpeta de proyecto",
      dirSub: "Elige una carpeta de trabajo para el agente y la terminal",
      dirSaf: "Explorar almacenamiento del sistema (SAF)",
      dirDocs: "Documentos compartidos / MiniMaxCode",
      dirDown: "Descargas (/sdcard/Download)",
      dirInternal: "Espacio interno ($HOME/workspace)",
      dirNewPlaceholder: "Nombre de nueva carpeta...",
      dirCreate: "Crear y abrir",
      cancel: "Cancelar",
      close: "Cerrar"
    },
    zh: {
      hubTitle: "MiniMax Android 原生引擎与插件中心",
      hubSub: "ARM64 Bionic + glibc v2.44 • 硬件级密钥库 AES-256-GCM",
      oledTitle: "OLED 纯黑模式 (#000000)",
      oledDesc: "深色模式下启用 AMOLED 真纯黑省电背景",
      otaTitle: "应用更新 (GitHub Releases OTA)",
      otaCheck: "检查更新",
      otaDownload: "下载更新包",
      otaInstall: "立即安装",
      otaLatest: "已是最新版本",
      pluginsTitle: "ARM64 原生 MCP 与 CLI 插件市场",
      pluginsRefresh: "刷新目录",
      install: "安装",
      installing: "安装中...",
      uninstall: "卸载",
      enabled: "已启用",
      disabled: "已停用",
      dirTitle: "选择工作区目录",
      dirSub: "为 MiniMax Code 智能体与终端选择项目目录",
      dirSaf: "浏览设备存储 (系统文件选择器)",
      dirDocs: "共享文档 / MiniMaxCode",
      dirDown: "下载目录 (/sdcard/Download)",
      dirInternal: "应用内部工作区 ($HOME/workspace)",
      dirNewPlaceholder: "新建项目文件夹名称...",
      dirCreate: "创建并打开",
      cancel: "取消",
      close: "关闭"
    },
    ar: {
      hubTitle: "محرك MiniMax لنظام أندرويد والإضافات الأصلية",
      hubSub: "ARM64 Bionic + glibc v2.44 • تشفير عتادي AES-256-GCM",
      oledTitle: "الوضع الأسود النقي OLED (#000000)",
      oledDesc: "خلفية سوداء حقيقية لشاشات AMOLED في الوضع الداكن",
      otaTitle: "تحديثات التطبيق الهوائية (OTA)",
      otaCheck: "التحقق من التحديثات",
      otaDownload: "تنزيل التحديث",
      otaInstall: "تثبيت الآن",
      otaLatest: "أحدث إصدار",
      pluginsTitle: "متجر إضافات MCP و CLI الأصلية لمعالج ARM64",
      pluginsRefresh: "تحديث القائمة",
      install: "تثبيت",
      installing: "جاري التثبيت...",
      uninstall: "إزالة",
      enabled: "مفعّل",
      disabled: "معطّل",
      dirTitle: "اختر مجلد مساحة العمل",
      dirSub: "حدد مجلد المشروع للوكيل والطرفية",
      dirSaf: "تصفح تخزين الجهاز (منتقي النظام)",
      dirDocs: "المستندات المشتركة / MiniMaxCode",
      dirDown: "التنزيلات (/sdcard/Download)",
      dirInternal: "مساحة العمل الداخلية ($HOME/workspace)",
      dirNewPlaceholder: "اسم مجلد المشروع الجديد...",
      dirCreate: "إنشاء وفتح",
      cancel: "إلغاء",
      close: "إغلاق"
    }
  };

  function tr(key) {
    var lang = detectLang();
    var dict = I18N[lang] || I18N.en;
    return dict[key] || I18N.en[key] || key;
  }

  function syncRtlDirection() {
    if (!document.documentElement) return;
    var lang = detectLang();
    if (lang === "ar") {
      document.documentElement.setAttribute("dir", "rtl");
    } else if (document.documentElement.getAttribute("dir") === "rtl") {
      document.documentElement.setAttribute("dir", "ltr");
    }
  }

  // 1. Pure Black OLED (#000000) mode & Bidirectional Theme Sync
  var OLED_STORAGE_KEY = "mm_android_oled_mode";
  var oledListeners = [];
  var lastVisual = "";

  function isOledEnabled() {
    try { return localStorage.getItem(OLED_STORAGE_KEY) === "1"; } catch (_) { return false; }
  }

  function applyOledStyle() {
    var existing = document.getElementById("mm-android-oled-css");
    if (!isOledEnabled()) {
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      return;
    }
    if (existing) return;
    var st = document.createElement("style");
    st.id = "mm-android-oled-css";
    st.textContent = [
      ":root.dark, html.dark, html[data-theme='dark'], html[data-color-scheme='dark'] {",
      "  --background: 0 0% 0% !important;",
      "  --card: 0 0% 3% !important;",
      "  --popover: 0 0% 4% !important;",
      "  --sidebar-background: 0 0% 0% !important;",
      "  --bg-primary: #000000 !important;",
      "  --bg-secondary: #060608 !important;",
      "  --bg-sidebar: #000000 !important;",
      "  --surface-primary: #000000 !important;",
      "}",
      "html.dark, html.dark body, html.dark #__next, html[data-theme='dark'], html[data-theme='dark'] body, html[data-theme='dark'] #__next {",
      "  background-color: #000000 !important;",
      "}"
    ].join("\n");
    (document.head || document.documentElement).appendChild(st);
  }
  applyOledStyle();

  function syncTheme() {
    var host = getHost();
    if (!document.documentElement) return;
    try {
      applyOledStyle();
      var html = document.documentElement;
      var attrTheme = (html.getAttribute("data-theme") || html.getAttribute("data-color-scheme") || "").toLowerCase();
      var prefersDark = typeof window.matchMedia === "function"
        && window.matchMedia("(prefers-color-scheme: dark)").matches;
      var isDark = html.classList.contains("dark")
        || attrTheme === "dark"
        || (attrTheme !== "light" && !html.classList.contains("light") && (prefersDark || window.__MM_HOST_THEME__ === "dark"));
      var visual = isDark ? (isOledEnabled() ? "oled" : "dark") : "light";
      if (host && visual !== lastVisual && typeof host.onVisualThemeChanged === "function") {
        lastVisual = visual;
        host.onVisualThemeChanged(visual);
      }
    } catch (_) {}
  }

  function setOledEnabled(enabled) {
    var next = Boolean(enabled);
    try {
      if (next) localStorage.setItem(OLED_STORAGE_KEY, "1");
      else localStorage.removeItem(OLED_STORAGE_KEY);
    } catch (_) {}
    applyOledStyle();
    lastVisual = "";
    syncTheme();
    oledListeners.forEach(function (fn) {
      try { fn(next); } catch (_) {}
    });
  }

  // 2. Async callback registry for AndroidBridge worker methods
  var pendingCallbacks = Object.create(null);
  var pendingTimers = Object.create(null);
  var cbSeq = 0;

  function registerCb(prefix, timeoutMs, fn) {
    var id = (prefix || "mm_cb_") + (++cbSeq) + "_" + Date.now();
    pendingCallbacks[id] = fn;
    pendingTimers[id] = setTimeout(function () {
      var expired = pendingCallbacks[id];
      delete pendingCallbacks[id];
      delete pendingTimers[id];
      if (expired) {
        try { expired({ ok: false, error: "timeout" }); } catch (_) {}
      }
    }, timeoutMs || 90000);
    return id;
  }

  function settleCb(cbId, payload) {
    var fn = pendingCallbacks[cbId];
    if (pendingTimers[cbId]) {
      clearTimeout(pendingTimers[cbId]);
      delete pendingTimers[cbId];
    }
    if (fn) {
      delete pendingCallbacks[cbId];
      fn(payload);
    }
  }

  window.__mmOnPluginOpDone = function (cbId, resJson) {
    var parsed = {};
    try {
      parsed = typeof resJson === "string" ? JSON.parse(resJson) : (resJson || {});
    } catch (_) {}
    settleCb(cbId, parsed);
  };

  window.__mmOnDirectoryPicked = function (cbId, pickedPath) {
    settleCb(cbId, typeof pickedPath === "string" ? pickedPath : "");
  };

  window.__mmOnUpdateCheckDone = function (cbId, resJson) {
    var parsed = { outcome: "latest" };
    try {
      parsed = typeof resJson === "string" ? JSON.parse(resJson) : (resJson || { outcome: "latest" });
    } catch (_) {}
    settleCb(cbId, parsed);
  };

  window.__mmResolveMicAccess = function (cbId, granted) {
    settleCb(cbId, Boolean(granted));
  };

  // 3. Native OTA Updater mapped onto MiniMax's updater:* IPC contract
  var latestRawUpdateState = null;
  var otaUiListeners = [];

  function getAppVersionSafe() {
    var host = getHost();
    try {
      if (host && typeof host.getAppVersion === "function") {
        return host.getAppVersion() || "3.1.23-r1";
      }
    } catch (_) {}
    return "3.1.23-r1";
  }

  function ensureRawUpdateState() {
    if (latestRawUpdateState) return latestRawUpdateState;
    var host = getHost();
    try {
      if (host && typeof host.getUpdateStateJson === "function") {
        latestRawUpdateState = JSON.parse(host.getUpdateStateJson() || '{"type":"idle"}');
      }
    } catch (_) {}
    if (!latestRawUpdateState) latestRawUpdateState = { type: "idle" };
    return latestRawUpdateState;
  }

  function mapRawToMiniMaxUpdaterStatus(raw) {
    var st = raw || { type: "idle" };
    var t = st.type || "idle";
    var installedVer = getAppVersionSafe();
    var ver = st.version || (st.update && st.update.version) || undefined;
    if (t === "checking" || t === "checking for updates") {
      return { status: "checking", updateInfo: { version: ver || installedVer } };
    }
    if (t === "available for download") {
      return {
        status: "available",
        updateInfo: { version: ver || "latest", progress: { percent: 0 } },
        progress: { percent: 0 }
      };
    }
    if (t === "downloading") {
      var pct = typeof st.progress === "number" && isFinite(st.progress)
        ? Math.max(0, Math.min(100, Math.round(st.progress)))
        : 0;
      return {
        status: "downloading",
        updateInfo: { version: ver || "latest", progress: { percent: pct } },
        progress: { percent: pct }
      };
    }
    if (t === "ready") {
      return {
        status: "downloaded",
        updateInfo: { version: ver || "latest", progress: { percent: 100 } },
        progress: { percent: 100 }
      };
    }
    if (t === "error") {
      return { status: "error", error: st.message || st.error || "Update check failed" };
    }
    return { status: "not-available", updateInfo: { version: ver || installedVer } };
  }

  window.__mmOnUpdaterStateChanged = function (st) {
    latestRawUpdateState = st || { type: "idle" };
    var mapped = mapRawToMiniMaxUpdaterStatus(latestRawUpdateState);
    if (typeof window.__MM_IPC_EMIT_LOCAL__ === "function") {
      try { window.__MM_IPC_EMIT_LOCAL__("updater:status", mapped); } catch (_) {}
    }
    otaUiListeners.forEach(function (fn) {
      try { fn(latestRawUpdateState, mapped); } catch (_) {}
    });
  };

  function handleUpdaterIpc(channel, args) {
    var host = getHost();
    if (!host) return undefined;
    if (channel === "updater:get-version") {
      return getAppVersionSafe();
    }
    if (channel === "updater:branch-info") {
      return { currentBranch: "stable", defaultBranch: "stable", available: false };
    }
    if (channel === "updater:set-auto-update") {
      if (BRIDGE_TOKEN && typeof host.setUpdateAutoDownloadAuth === "function") {
        try { host.setUpdateAutoDownloadAuth(BRIDGE_TOKEN, Boolean(args && args[0])); } catch (_) {}
      }
      return { success: true };
    }
    if (channel === "updater:check") {
      var opts = (args && args[0]) || {};
      var manual = opts.userTriggered !== false && opts.metadataOnly !== true;
      if (BRIDGE_TOKEN && typeof host.checkForAppUpdatesAsync === "function") {
        return new Promise(function (resolve) {
          var cbId = registerCb("mm_upd_", 30000, function () {
            var rawAfter = ensureRawUpdateState();
            var cur = mapRawToMiniMaxUpdaterStatus(rawAfter);
            // Native desktop AppUpdateModal expects download to start automatically once available
            if (manual && rawAfter && rawAfter.type === "available for download"
                && typeof host.downloadAppUpdateAuth === "function") {
              try { host.downloadAppUpdateAuth(BRIDGE_TOKEN); } catch (_) {}
            }
            resolve(Object.assign({ success: cur.status !== "error" }, cur));
          });
          try {
            host.checkForAppUpdatesAsync(BRIDGE_TOKEN, cbId, manual);
          } catch (err) {
            settleCb(cbId, { outcome: "error", message: String(err) });
          }
        });
      }
      return Object.assign({ success: true }, mapRawToMiniMaxUpdaterStatus(ensureRawUpdateState()));
    }
    if (channel === "updater:download") {
      if (BRIDGE_TOKEN && typeof host.downloadAppUpdateAuth === "function") {
        try { host.downloadAppUpdateAuth(BRIDGE_TOKEN); } catch (_) {}
      }
      return { success: true };
    }
    if (channel === "updater:install") {
      if (BRIDGE_TOKEN && typeof host.applyAppUpdateAuth === "function") {
        try { host.applyAppUpdateAuth(BRIDGE_TOKEN); } catch (_) {}
      }
      return { success: true };
    }
    return undefined;
  }

  // 4. Native Android SAF & Quick Workspace Directory Picker Modal
  function pickSafDirectoryRaw() {
    var host = getHost();
    if (!host || !BRIDGE_TOKEN || typeof host.pickProjectDirectoryAuth !== "function") {
      return Promise.resolve(null);
    }
    return new Promise(function (resolve) {
      var cbId = registerCb("mm_dir_", 120000, function (pickedPath) {
        resolve(typeof pickedPath === "string" && pickedPath.length > 0 ? pickedPath : null);
      });
      try {
        host.pickProjectDirectoryAuth(BRIDGE_TOKEN, cbId);
      } catch (_) {
        settleCb(cbId, "");
      }
    });
  }

  function getExtStorageRoot() {
    var host = getHost();
    try {
      if (host && typeof host.getExternalStoragePath === "function") {
        return host.getExternalStoragePath() || "/storage/emulated/0";
      }
    } catch (_) {}
    return "/storage/emulated/0";
  }

  function showWorkspacePickerDialog(defaultPath) {
    var host = getHost();
    if (!host || !BRIDGE_TOKEN) {
      return Promise.resolve(defaultPath || null);
    }
    return new Promise(function (resolve) {
      var existing = document.getElementById("mm-android-dir-modal");
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

      var extRoot = getExtStorageRoot();
      var docsPath = extRoot + "/Documents/MiniMaxCode";
      var downPath = extRoot + "/Download";

      var overlay = document.createElement("div");
      overlay.id = "mm-android-dir-modal";
      overlay.className = "mm-and-backdrop";

      var panel = document.createElement("div");
      panel.className = "mm-and-dialog";
      panel.setAttribute("dir", detectLang() === "ar" ? "rtl" : "ltr");

      function finish(val) {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        resolve(val || null);
      }

      panel.innerHTML = [
        '<div class="mm-and-hdr">',
        '  <div>',
        '    <div class="mm-and-title">' + tr("dirTitle") + '</div>',
        '    <div class="mm-and-sub">' + tr("dirSub") + '</div>',
        '  </div>',
        '  <button type="button" class="mm-and-iconbtn" data-act="cancel">✕</button>',
        '</div>',
        '<div class="mm-and-body">',
        '  <button type="button" class="mm-and-choice mm-and-choice-primary" data-act="saf">',
        '    <span class="mm-and-choice-lbl">' + tr("dirSaf") + '</span>',
        '    <span class="mm-and-choice-path">Android Storage Access Framework</span>',
        '  </button>',
        '  <button type="button" class="mm-and-choice" data-path="' + docsPath + '">',
        '    <span class="mm-and-choice-lbl">' + tr("dirDocs") + '</span>',
        '    <span class="mm-and-choice-path">' + docsPath + '</span>',
        '  </button>',
        '  <button type="button" class="mm-and-choice" data-path="' + downPath + '">',
        '    <span class="mm-and-choice-lbl">' + tr("dirDown") + '</span>',
        '    <span class="mm-and-choice-path">' + downPath + '</span>',
        '  </button>',
        '  <div class="mm-and-newrow">',
        '    <input type="text" class="mm-and-input" id="mm-and-newfolder" placeholder="' + tr("dirNewPlaceholder") + '" />',
        '    <button type="button" class="mm-and-btn mm-and-btn-accent" data-act="create">' + tr("dirCreate") + '</button>',
        '  </div>',
        '  <div class="mm-and-err" id="mm-and-dir-err"></div>',
        '</div>',
        '<div class="mm-and-ftr">',
        '  <button type="button" class="mm-and-btn" data-act="cancel">' + tr("cancel") + '</button>',
        '</div>'
      ].join("\n");

      overlay.appendChild(panel);
      document.body.appendChild(overlay);

      overlay.addEventListener("click", function (ev) {
        if (ev.target === overlay) finish(null);
      });

      panel.addEventListener("click", function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest("button") : null;
        if (!btn) return;
        var act = btn.getAttribute("data-act");
        var directPath = btn.getAttribute("data-path");
        if (act === "cancel") {
          finish(null);
          return;
        }
        if (act === "saf") {
          btn.disabled = true;
          pickSafDirectoryRaw().then(function (picked) {
            btn.disabled = false;
            if (picked) finish(picked);
          });
          return;
        }
        if (directPath) {
          // Ensure Documents/MiniMaxCode exists when picked
          if (directPath === docsPath && typeof host.createProjectDirectoryAuth === "function") {
            try { host.createProjectDirectoryAuth(BRIDGE_TOKEN, extRoot + "/Documents", "MiniMaxCode"); } catch (_) {}
          }
          finish(directPath);
          return;
        }
        if (act === "create") {
          var inp = document.getElementById("mm-and-newfolder");
          var errEl = document.getElementById("mm-and-dir-err");
          var name = inp ? String(inp.value || "").trim() : "";
          if (!name) return;
          try {
            host.createProjectDirectoryAuth(BRIDGE_TOKEN, extRoot + "/Documents", "MiniMaxCode");
            var resRaw = host.createProjectDirectoryAuth(BRIDGE_TOKEN, docsPath, name);
            var parsed = JSON.parse(resRaw || "{}");
            if (parsed && parsed.ok && parsed.path) {
              finish(parsed.path);
            } else if (errEl) {
              errEl.textContent = (parsed && parsed.error) || "Cannot create directory";
            }
          } catch (e) {
            if (errEl) errEl.textContent = String(e);
          }
        }
      });
    });
  }

  // 5. Native Android ARM64 MCP & CLI Plugins Marketplace API
  var cachedCatalog = null;

  function loadBundledCatalog() {
    var host = getHost();
    try {
      if (host && typeof host.getPluginsCatalogJson === "function") {
        var parsed = JSON.parse(host.getPluginsCatalogJson() || "{}");
        if (Array.isArray(parsed.plugins)) {
          return { plugins: parsed.plugins, source: "bundled" };
        }
      }
    } catch (_) {}
    return { plugins: [], source: "bundled" };
  }

  function fetchPluginsCatalog(forceRefresh) {
    if (!forceRefresh && cachedCatalog && Array.isArray(cachedCatalog.plugins) && cachedCatalog.plugins.length > 0) {
      return Promise.resolve(cachedCatalog);
    }
    var host = getHost();
    if (host && BRIDGE_TOKEN && typeof host.fetchPluginsCatalogAsync === "function") {
      return new Promise(function (resolve) {
        var cbId = registerCb("mm_cat_", 15000, function (res) {
          if (res && Array.isArray(res.plugins) && res.plugins.length > 0) {
            cachedCatalog = res;
            resolve(res);
          } else {
            var fb = loadBundledCatalog();
            if (!cachedCatalog) cachedCatalog = fb;
            resolve(cachedCatalog);
          }
        });
        try {
          host.fetchPluginsCatalogAsync(BRIDGE_TOKEN, cbId, Boolean(forceRefresh));
        } catch (_) {
          settleCb(cbId, loadBundledCatalog());
        }
      });
    }
    cachedCatalog = loadBundledCatalog();
    return Promise.resolve(cachedCatalog);
  }

  function listInstalledPlugins() {
    var host = getHost();
    try {
      if (host && BRIDGE_TOKEN && typeof host.listAndroidPluginsAuth === "function") {
        return JSON.parse(host.listAndroidPluginsAuth(BRIDGE_TOKEN) || "{}") || {};
      }
    } catch (_) {}
    return {};
  }

  function notifyMcpReload() {
    try {
      fetch("/api/android/mcp/reload", { method: "POST" }).catch(function () {});
    } catch (_) {}
  }

  function installPlugin(item) {
    var host = getHost();
    if (!host || !BRIDGE_TOKEN || typeof host.installMarketplacePluginAsync !== "function") {
      return Promise.resolve({ ok: false, error: "Bridge unavailable" });
    }
    return new Promise(function (resolve) {
      var cbId = registerCb("mm_plg_", 180000, function (res) {
        if (res && res.ok) notifyMcpReload();
        resolve(res);
      });
      try {
        host.installMarketplacePluginAsync(
          BRIDGE_TOKEN,
          cbId,
          String((item && item.name) || ""),
          String((item && item.archiveUrl) || ""),
          String((item && (item.id || item.name)) || ""),
          "android-arm64",
          String((item && item.version) || "1.0.0")
        );
      } catch (err) {
        settleCb(cbId, { ok: false, error: String(err) });
      }
    });
  }

  function togglePlugin(name, enabled) {
    var host = getHost();
    if (!host || !BRIDGE_TOKEN || typeof host.toggleAndroidPluginAsync !== "function") {
      return Promise.resolve({ ok: false, error: "Bridge unavailable" });
    }
    return new Promise(function (resolve) {
      var cbId = registerCb("mm_tog_", 45000, function (res) {
        notifyMcpReload();
        resolve(res);
      });
      try {
        host.toggleAndroidPluginAsync(BRIDGE_TOKEN, cbId, String(name || ""), Boolean(enabled));
      } catch (err) {
        settleCb(cbId, { ok: false, error: String(err) });
      }
    });
  }

  function uninstallPlugin(name) {
    var host = getHost();
    if (!host || !BRIDGE_TOKEN || typeof host.uninstallMarketplacePluginAsync !== "function") {
      return Promise.resolve({ ok: false, error: "Bridge unavailable" });
    }
    return new Promise(function (resolve) {
      var cbId = registerCb("mm_del_", 60000, function (res) {
        notifyMcpReload();
        resolve(res);
      });
      try {
        host.uninstallMarketplacePluginAsync(BRIDGE_TOKEN, cbId, String(name || ""));
      } catch (err) {
        settleCb(cbId, { ok: false, error: String(err) });
      }
    });
  }

  // 6. Native Android Hub Modal (OLED + OTA + 17 ARM64 MCP Plugins) integrated cleanly into Settings
  function openAndroidHubModal() {
    var prev = document.getElementById("mm-android-hub-modal");
    if (prev && prev.parentNode) {
      prev.parentNode.removeChild(prev);
      return;
    }

    var overlay = document.createElement("div");
    overlay.id = "mm-android-hub-modal";
    overlay.className = "mm-and-backdrop";

    var dialog = document.createElement("div");
    dialog.className = "mm-and-dialog mm-and-dialog-wide";
    dialog.setAttribute("dir", detectLang() === "ar" ? "rtl" : "ltr");

    dialog.innerHTML = [
      '<div class="mm-and-hdr">',
      '  <div>',
      '    <div class="mm-and-title">' + tr("hubTitle") + ' <span class="mm-and-badge">v' + getAppVersionSafe() + '</span></div>',
      '    <div class="mm-and-sub">' + tr("hubSub") + '</div>',
      '  </div>',
      '  <button type="button" class="mm-and-iconbtn" id="mm-hub-close">✕</button>',
      '</div>',
      '<div class="mm-and-body mm-and-scroll">',
      '  <div class="mm-and-cardRow">',
      '    <div>',
      '      <div class="mm-and-secTitle">' + tr("oledTitle") + '</div>',
      '      <div class="mm-and-sub">' + tr("oledDesc") + '</div>',
      '    </div>',
      '    <button type="button" class="mm-and-btn" id="mm-hub-oled-btn"></button>',
      '  </div>',
      '  <div class="mm-and-cardRow">',
      '    <div>',
      '      <div class="mm-and-secTitle">' + tr("otaTitle") + '</div>',
      '      <div class="mm-and-sub" id="mm-hub-ota-desc">' + tr("otaLatest") + '</div>',
      '    </div>',
      '    <div class="mm-and-actions" id="mm-hub-ota-actions">',
      '      <button type="button" class="mm-and-btn" id="mm-hub-ota-check">' + tr("otaCheck") + '</button>',
      '    </div>',
      '  </div>',
      '  <div class="mm-and-secHdr">',
      '    <div class="mm-and-secTitle">' + tr("pluginsTitle") + '</div>',
      '    <button type="button" class="mm-and-btn" id="mm-hub-plg-refresh">' + tr("pluginsRefresh") + '</button>',
      '  </div>',
      '  <div class="mm-and-plgGrid" id="mm-hub-plg-list"></div>',
      '</div>'
    ].join("\n");

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    var unsubOta = null;
    function closeModal() {
      if (unsubOta) unsubOta();
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }
    overlay.addEventListener("click", function (e) { if (e.target === overlay) closeModal(); });
    dialog.querySelector("#mm-hub-close").addEventListener("click", closeModal);

    // OLED toggle
    var oledBtn = dialog.querySelector("#mm-hub-oled-btn");
    function renderOledBtn() {
      var on = isOledEnabled();
      oledBtn.textContent = on ? tr("enabled") : tr("disabled");
      oledBtn.className = on ? "mm-and-btn mm-and-btn-accent" : "mm-and-btn";
    }
    renderOledBtn();
    oledBtn.addEventListener("click", function () {
      setOledEnabled(!isOledEnabled());
      renderOledBtn();
    });

    // OTA section
    var otaDesc = dialog.querySelector("#mm-hub-ota-desc");
    var otaActions = dialog.querySelector("#mm-hub-ota-actions");
    function renderOta(raw) {
      var st = raw || ensureRawUpdateState();
      var t = st.type || "idle";
      otaActions.innerHTML = "";
      if (t === "checking") {
        otaDesc.textContent = "Checking GitHub Releases...";
      } else if (t === "available for download") {
        otaDesc.textContent = "v" + (st.version || "new") + " available";
        var dlBtn = document.createElement("button");
        dlBtn.className = "mm-and-btn mm-and-btn-accent";
        dlBtn.textContent = tr("otaDownload");
        dlBtn.onclick = function () { handleUpdaterIpc("updater:download", []); };
        otaActions.appendChild(dlBtn);
      } else if (t === "downloading") {
        otaDesc.textContent = "Downloading... " + Math.round(st.progress || 0) + "%";
      } else if (t === "ready") {
        otaDesc.textContent = "Ready to install v" + (st.version || "new");
        var insBtn = document.createElement("button");
        insBtn.className = "mm-and-btn mm-and-btn-accent";
        insBtn.textContent = tr("otaInstall");
        insBtn.onclick = function () { handleUpdaterIpc("updater:install", []); };
        otaActions.appendChild(insBtn);
      } else if (t === "error") {
        otaDesc.textContent = st.message || st.error || "Update check failed";
      } else {
        otaDesc.textContent = tr("otaLatest") + " (v" + getAppVersionSafe() + ")";
      }
      if (t !== "downloading") {
        var chkBtn = document.createElement("button");
        chkBtn.className = "mm-and-btn";
        chkBtn.textContent = tr("otaCheck");
        chkBtn.onclick = function () { handleUpdaterIpc("updater:check", [{ userTriggered: true }]); };
        otaActions.appendChild(chkBtn);
      }
    }
    renderOta(ensureRawUpdateState());
    var otaListener = function (raw) { renderOta(raw); };
    otaUiListeners.push(otaListener);
    unsubOta = function () {
      var idx = otaUiListeners.indexOf(otaListener);
      if (idx >= 0) otaUiListeners.splice(idx, 1);
    };

    // Plugins catalog list
    var plgContainer = dialog.querySelector("#mm-hub-plg-list");
    var busyMap = Object.create(null);

    function renderPlugins(cat) {
      var installedMap = listInstalledPlugins();
      var list = (cat && Array.isArray(cat.plugins)) ? cat.plugins : [];
      plgContainer.innerHTML = "";
      list.forEach(function (item) {
        var name = item.name || item.id || "";
        var inst = installedMap[name];
        var isInstalled = Boolean(inst);
        var isEnabled = inst ? inst.enabled !== false : false;
        var isBusy = Boolean(busyMap[name]);

        var card = document.createElement("div");
        card.className = "mm-and-plgCard";

        var info = document.createElement("div");
        info.className = "mm-and-plgInfo";
        var titleRow = document.createElement("div");
        titleRow.className = "mm-and-plgName";
        titleRow.textContent = (item.displayName || name) + (item.version ? " v" + item.version : "");
        var descRow = document.createElement("div");
        descRow.className = "mm-and-plgDesc";
        descRow.textContent = item.description || "";
        info.appendChild(titleRow);
        info.appendChild(descRow);

        var actBox = document.createElement("div");
        actBox.className = "mm-and-actions";

        if (isBusy) {
          var bBtn = document.createElement("button");
          bBtn.className = "mm-and-btn";
          bBtn.disabled = true;
          bBtn.textContent = tr("installing");
          actBox.appendChild(bBtn);
        } else if (isInstalled) {
          var togBtn = document.createElement("button");
          togBtn.className = isEnabled ? "mm-and-btn mm-and-btn-accent" : "mm-and-btn";
          togBtn.textContent = isEnabled ? tr("enabled") : tr("disabled");
          togBtn.onclick = function () {
            busyMap[name] = true;
            renderPlugins(cat);
            togglePlugin(name, !isEnabled).then(function () {
              delete busyMap[name];
              renderPlugins(cat);
            });
          };
          var delBtn = document.createElement("button");
          delBtn.className = "mm-and-btn";
          delBtn.textContent = tr("uninstall");
          delBtn.onclick = function () {
            busyMap[name] = true;
            renderPlugins(cat);
            uninstallPlugin(name).then(function () {
              delete busyMap[name];
              renderPlugins(cat);
            });
          };
          actBox.appendChild(togBtn);
          actBox.appendChild(delBtn);
        } else {
          var inBtn = document.createElement("button");
          inBtn.className = "mm-and-btn mm-and-btn-accent";
          inBtn.textContent = tr("install");
          inBtn.onclick = function () {
            busyMap[name] = true;
            renderPlugins(cat);
            installPlugin(item).then(function () {
              delete busyMap[name];
              renderPlugins(cat);
            });
          };
          actBox.appendChild(inBtn);
        }

        card.appendChild(info);
        card.appendChild(actBox);
        plgContainer.appendChild(card);
      });
    }

    fetchPluginsCatalog(false).then(renderPlugins);
    dialog.querySelector("#mm-hub-plg-refresh").addEventListener("click", function () {
      fetchPluginsCatalog(true).then(renderPlugins);
    });
  }

  // 6b. Native Left Sidebar Header & Toggle Button Sync (removes 94px macOS traffic-light offset
  //     and smoothly animates [ ◧ ] [ 🔍 ] between flush top-left when collapsed and sidebar-right when open)
  var observedSidebarCard = null;
  var sidebarResizeObs = null;
  var sidebarAttrObs = null;

  function findFixedControlHost(el) {
    if (!el) return null;
    var cur = el;
    for (var depth = 0; depth < 4 && cur && cur !== document.body; depth++) {
      var cls = String(cur.className || "");
      if (cls.indexOf("fixed") >= 0 || (cur.style && cur.style.left)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return el;
  }

  function ensureSidebarBrandLogo(sidebarCard, showBrand) {
    if (!sidebarCard) return;
    var brand = sidebarCard.querySelector("#mm-native-sidebar-brand");
    if (!showBrand) {
      if (brand) brand.style.opacity = "0";
      return;
    }
    if (!brand) {
      brand = document.createElement("div");
      brand.id = "mm-native-sidebar-brand";
      brand.setAttribute("aria-hidden", "true");
      brand.style.cssText =
        "position:absolute;left:12px;top:8px;height:30px;display:flex;align-items:center;gap:8px;pointer-events:none;z-index:20;transition:opacity 160ms ease;";
      brand.innerHTML =
        '<img src="/minimax-icon.png" alt="" style="width:20px;height:20px;border-radius:5px;object-fit:contain;flex-shrink:0;" />' +
        '<span style="font-size:13.5px;font-weight:600;letter-spacing:-0.01em;color:var(--text_default_primary,#f4f4f6);white-space:nowrap;">MiniMax</span>';
      sidebarCard.appendChild(brand);
    }
    brand.style.opacity = "1";
  }

  function syncSidebarHeaderControls() {
    var toggleBtn = document.querySelector("[data-testid='mavis-sidebar-toggle']");
    if (!toggleBtn) return;

    var toggleHost = findFixedControlHost(toggleBtn);
    var searchBtn = document.querySelector("[data-testid='mavis-search']");
    var searchHost = findFixedControlHost(searchBtn);
    var newTaskBtn = document.querySelector("[data-testid='mavis-new-task']");
    var newTaskHost = findFixedControlHost(newTaskBtn);
    var sidebarCard = document.querySelector("[data-testid='sidebar-base-card']");

    if (sidebarCard && sidebarCard !== observedSidebarCard) {
      observedSidebarCard = sidebarCard;
      if (sidebarResizeObs) { try { sidebarResizeObs.disconnect(); } catch (_) {} }
      if (sidebarAttrObs) { try { sidebarAttrObs.disconnect(); } catch (_) {} }
      if (typeof ResizeObserver === "function") {
        sidebarResizeObs = new ResizeObserver(function () {
          requestAnimationFrame(syncSidebarHeaderControls);
        });
        sidebarResizeObs.observe(sidebarCard);
        if (sidebarCard.parentElement) sidebarResizeObs.observe(sidebarCard.parentElement);
      }
      if (typeof MutationObserver === "function") {
        sidebarAttrObs = new MutationObserver(function () {
          requestAnimationFrame(syncSidebarHeaderControls);
        });
        sidebarAttrObs.observe(sidebarCard, { attributes: true, attributeFilter: ["style", "class", "data-rail-mode"] });
        if (sidebarCard.parentElement) {
          sidebarAttrObs.observe(sidebarCard.parentElement, { attributes: true, attributeFilter: ["style", "class"] });
        }
      }
    }

    var isCollapsed = true;
    var sidebarW = 240;
    if (sidebarCard) {
      var cs = sidebarCard.style || {};
      var ps = (sidebarCard.parentElement && sidebarCard.parentElement.style) || {};
      var tf = String(cs.transform || "");
      var hiddenByStyle =
        cs.opacity === "0" ||
        cs.pointerEvents === "none" ||
        tf.indexOf("-100%") >= 0 ||
        tf.indexOf("-10px") >= 0 ||
        ps.width === "0px";
      var measuredW = Math.round(sidebarCard.offsetWidth || parseFloat(cs.width) || 240);
      if (!hiddenByStyle && measuredW >= 160) {
        isCollapsed = false;
        sidebarW = measuredW;
      }
    }

    ensureSidebarBrandLogo(sidebarCard, !isCollapsed);

    var overlayMaskOpen = Boolean(document.querySelector("[data-testid='mavis-sidebar-overlay-mask']"));
    var blockingModalOpen = Boolean(document.querySelector(".mavis-settings-modal, .mavis-modal-wrap"));
    var targetZ = (overlayMaskOpen && !blockingModalOpen) ? "1005" : "";
    var trans = "left 200ms cubic-bezier(0.4, 0, 0.2, 1)";

    if (isCollapsed) {
      if (toggleHost) {
        toggleHost.style.transition = trans;
        toggleHost.style.left = "12px";
        toggleHost.style.top = "8px";
        toggleHost.style.zIndex = targetZ;
      }
      if (searchHost) {
        searchHost.style.transition = trans;
        searchHost.style.left = "46px";
        searchHost.style.top = "8px";
        searchHost.style.zIndex = targetZ;
      }
      if (newTaskHost) {
        newTaskHost.style.transition = trans;
        newTaskHost.style.left = "80px";
        newTaskHost.style.top = "8px";
        newTaskHost.style.zIndex = targetZ;
      }
      var stripRight = newTaskHost ? 116 : (searchHost ? 82 : 48);
      document.documentElement.style.setProperty("--control-strip-right", stripRight + "px");
    } else {
      var toggleLeft = Math.max(140, sidebarW - 38);
      var searchLeft = Math.max(106, sidebarW - 72);
      if (searchHost) {
        searchHost.style.transition = trans;
        searchHost.style.left = searchLeft + "px";
        searchHost.style.top = "8px";
        searchHost.style.zIndex = targetZ;
      }
      if (toggleHost) {
        toggleHost.style.transition = trans;
        toggleHost.style.left = toggleLeft + "px";
        toggleHost.style.top = "8px";
        toggleHost.style.zIndex = targetZ;
      }
      document.documentElement.style.setProperty("--control-strip-right", "0px");
    }
  }

  // Native OLED Pure Black row inside MiniMax Appearance Settings (zero non-native buttons)
  function syncSettingsIntegration() {
    var modal = document.querySelector(".mavis-settings-modal");
    if (!modal) return;
    if (modal.querySelector("#mm-native-oled-setting")) return;
    // Inject only when Appearance / Theme options ("Dark" / "深色" / "Light") are visible in the right content pane
    var labels = modal.querySelectorAll("div, span, h3, label");
    var themeSection = null;
    for (var i = 0; i < labels.length; i++) {
      var el = labels[i];
      if (el.children && el.children.length > 2) continue;
      var txt = (el.textContent || "").trim();
      if (txt === "Theme" || txt === "Color mode" || txt === "Appearance" || txt === "主题" || txt === "外观模式") {
        var rowCard = el.closest("[class*='rounded']") || el.parentElement;
        if (rowCard && rowCard.parentElement && !modal.querySelector(".mavis-sidebar-item")?.contains(el)) {
          themeSection = rowCard.parentElement;
          break;
        }
      }
    }
    if (!themeSection) return;
    var row = document.createElement("div");
    row.id = "mm-native-oled-setting";
    row.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 16px;margin-top:10px;border-radius:12px;border:1px solid var(--border_default,rgba(255,255,255,0.08));background:var(--bg_grouped_secondary,rgba(255,255,255,0.03));";
    var renderState = function () {
      var on = isOledEnabled();
      row.innerHTML =
        '<div>' +
        '  <div style="font-size:14px;font-weight:500;color:var(--text_default_primary,#f4f4f6);">' + tr("oledTitle") + '</div>' +
        '  <div style="font-size:12px;color:var(--text_default_tertiary,#9a9aa6);margin-top:2px;">' + tr("oledDesc") + '</div>' +
        '</div>' +
        '<button type="button" role="switch" aria-checked="' + (on ? "true" : "false") + '" ' +
        'style="width:40px;height:22px;border-radius:999px;border:none;padding:2px;cursor:pointer;transition:background 160ms ease;background:' +
        (on ? "#18181b;outline:1.5px solid rgba(255,255,255,0.35)" : "rgba(128,128,136,0.35)") + ';display:flex;align-items:center;justify-content:' + (on ? "flex-end" : "flex-start") + ';">' +
        '  <span style="width:18px;height:18px;border-radius:50%;background:#ffffff;display:block;box-shadow:0 1px 3px rgba(0,0,0,0.35);"></span>' +
        '</button>';
      var sw = row.querySelector("button");
      if (sw) {
        sw.onclick = function () {
          setOledEnabled(!isOledEnabled());
          renderState();
        };
      }
    };
    renderState();
    themeSection.appendChild(row);
  }

  document.addEventListener("keydown", function (ev) {
    if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && (ev.key === "M" || ev.key === "m")) {
      ev.preventDefault();
      openAndroidHubModal();
    }
  });

  // 7. Expose window.__MM_ANDROID_PLATFORM__ (consumed by /__mm_electron_preload.js)
  window.__MM_ANDROID_PLATFORM__ = {
    getAppVersion: getAppVersionSafe,
    pickDirectory: showWorkspacePickerDialog,
    pickSafDirectoryRaw: pickSafDirectoryRaw,
    handleUpdaterIpc: handleUpdaterIpc,
    openAndroidHub: openAndroidHubModal,
    isOledEnabled: isOledEnabled,
    setOledEnabled: setOledEnabled,
    notify: function (title, body) {
      var host = getHost();
      if (host && BRIDGE_TOKEN && typeof host.postNotificationAuth === "function") {
        try {
          host.postNotificationAuth(BRIDGE_TOKEN, String(title || "MiniMax Code"), String(body || ""), "mm_task");
        } catch (_) {}
      }
    },
    openExternal: function (url) {
      var host = getHost();
      if (host && BRIDGE_TOKEN && typeof host.openUrlAuth === "function") {
        try {
          host.openUrlAuth(BRIDGE_TOKEN, String(url || ""));
          return;
        } catch (_) {}
      }
      try { window.open(url, "_blank", "noopener,noreferrer"); } catch (_) {}
    },
    getPluginsCatalog: fetchPluginsCatalog,
    listInstalledPlugins: listInstalledPlugins,
    installPlugin: installPlugin,
    togglePlugin: togglePlugin,
    uninstallPlugin: uninstallPlugin
  };

  // 8. Mobile Touch, BiDi/RTL Prose Protection & Virtual Viewport CSS
  function injectPlatformCss() {
    if (document.getElementById("mm-android-platform-css")) return;
    var st = document.createElement("style");
    st.id = "mm-android-platform-css";
    st.textContent = [
      "button, a, [role='button'], [role='tab'], input, select, textarea { touch-action: manipulation; -webkit-tap-highlight-color: transparent; }",
      "html, body, #__next { min-height: var(--mm-vvh, 100dvh); max-height: var(--mm-vvh, 100dvh); }",
      "textarea, [contenteditable='true'], .prose p, .prose li { unicode-bidi: plaintext; }",
      "pre, code, .xterm, .monaco-editor, [data-code-block] { direction: ltr !important; unicode-bidi: isolate !important; text-align: left !important; }",
      ".mm-and-backdrop { position: fixed; inset: 0; z-index: 2147483000; background: rgba(0,0,0,0.68); backdrop-filter: blur(6px); display: flex; align-items: center; justify-content: center; padding: 16px; font-family: system-ui, -apple-system, sans-serif; }",
      ".mm-and-dialog { width: 100%; max-width: 480px; background: #141418; color: #f4f4f6; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; box-shadow: 0 24px 64px rgba(0,0,0,0.65); overflow: hidden; display: flex; flex-direction: column; max-height: 88dvh; }",
      ".mm-and-dialog-wide { max-width: 640px; }",
      "html.dark .mm-and-dialog { background: #0c0c10; }",
      ".mm-and-hdr { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 18px; border-bottom: 1px solid rgba(255,255,255,0.08); }",
      ".mm-and-title { font-size: 15px; font-weight: 600; display: flex; align-items: center; gap: 8px; }",
      ".mm-and-badge { font-size: 11px; font-weight: 500; padding: 2px 7px; border-radius: 999px; background: rgba(255,90,54,0.18); color: #ff7854; }",
      ".mm-and-sub { font-size: 12px; color: #9a9aa6; margin-top: 2px; }",
      ".mm-and-iconbtn { background: transparent; border: none; color: #9a9aa6; font-size: 16px; padding: 6px 8px; border-radius: 8px; cursor: pointer; }",
      ".mm-and-body { padding: 14px 18px; display: flex; flex-direction: column; gap: 10px; }",
      ".mm-and-scroll { overflow-y: auto; }",
      ".mm-and-ftr { padding: 12px 18px; border-top: 1px solid rgba(255,255,255,0.08); display: flex; justify-content: flex-end; gap: 8px; }",
      ".mm-and-choice { width: 100%; text-align: start; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.09); border-radius: 12px; padding: 11px 14px; color: #f4f4f6; display: flex; flex-direction: column; gap: 3px; cursor: pointer; }",
      ".mm-and-choice-primary { border-color: rgba(255,98,62,0.45); background: rgba(255,98,62,0.10); }",
      ".mm-and-choice-lbl { font-size: 13px; font-weight: 600; }",
      ".mm-and-choice-path { font-size: 11px; color: #9a9aa6; font-family: ui-monospace, monospace; direction: ltr; text-align: left; }",
      ".mm-and-newrow { display: flex; gap: 8px; margin-top: 4px; }",
      ".mm-and-input { flex: 1; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.14); border-radius: 10px; padding: 8px 12px; color: #fff; font-size: 13px; outline: none; }",
      ".mm-and-btn { background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.12); color: #f4f4f6; border-radius: 10px; padding: 7px 12px; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; }",
      ".mm-and-btn-accent { background: linear-gradient(135deg, #ff5436, #ff2e63); border-color: transparent; color: #fff; }",
      ".mm-and-err { font-size: 12px; color: #ff6b6b; min-height: 16px; }",
      ".mm-and-cardRow { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-radius: 12px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); }",
      ".mm-and-secHdr { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; }",
      ".mm-and-secTitle { font-size: 13px; font-weight: 600; }",
      ".mm-and-actions { display: flex; align-items: center; gap: 6px; }",
      ".mm-and-plgGrid { display: flex; flex-direction: column; gap: 8px; }",
      ".mm-and-plgCard { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border-radius: 11px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.07); }",
      ".mm-and-plgName { font-size: 13px; font-weight: 600; }",
      ".mm-and-plgDesc { font-size: 11px; color: #9a9aa6; margin-top: 2px; }",
      ".mm-and-settings-entry { margin-top: 8px; width: 100%; text-align: start; padding: 8px 12px; border-radius: 8px; font-size: 12px; font-weight: 600; background: rgba(255,84,54,0.12); color: #ff6e52; border: 1px solid rgba(255,84,54,0.28); cursor: pointer; }"
    ].join("\n");
    (document.head || document.documentElement).appendChild(st);
  }

  function updateVisualViewport() {
    if (!window.visualViewport) return;
    var h = Math.round(window.visualViewport.height);
    if (h > 120) {
      document.documentElement.style.setProperty("--mm-vvh", h + "px");
    }
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", updateVisualViewport);
    updateVisualViewport();
  }

  // 9. Zero-flicker Splash Dismissal once Next.js (#__next / body) renders content
  var uiSignaled = false;
  function signalReady() {
    if (uiSignaled) return;
    var host = getHost();
    if (!host) return;
    uiSignaled = true;
    window.__MM_ANDROID_BOOTED__ = true;
    try {
      if (typeof host.onUiReady === "function") host.onUiReady();
    } catch (_) {}
  }

  function checkNextMounted() {
    var root = document.getElementById("__next") || document.body;
    if (!root || !root.childNodes || root.childNodes.length === 0) return false;
    var hasUi = (root.innerText && root.innerText.trim().length > 0)
      || Boolean(root.querySelector("main, nav, form, button, input, textarea, svg, canvas"));
    if (hasUi) {
      requestAnimationFrame(function () {
        requestAnimationFrame(signalReady);
      });
      return true;
    }
    return false;
  }

  // Hook electronObservability.reportStartupMilestone if present so MiniMax's own milestone dismisses splash too
  try {
    if (window.electronObservability && typeof window.electronObservability.reportStartupMilestone === "function") {
      var origMilestone = window.electronObservability.reportStartupMilestone.bind(window.electronObservability);
      window.electronObservability.reportStartupMilestone = function (payload) {
        requestAnimationFrame(signalReady);
        return origMilestone(payload);
      };
    }
  } catch (_) {}

  // 10. Resume health probe & DOM observers
  function checkResumeHealth() {
    if (document.visibilityState === "hidden") return;
    fetch("/api/android/health", { cache: "no-store" }).catch(function () {});
  }
  document.addEventListener("visibilitychange", checkResumeHealth);
  window.addEventListener("focus", checkResumeHealth);
  window.addEventListener("mm:host-theme", syncTheme);

  var domSyncTimer = null;
  function scheduleDomSync() {
    if (domSyncTimer || document.visibilityState === "hidden") return;
    domSyncTimer = setTimeout(function () {
      domSyncTimer = null;
      if (!uiSignaled) checkNextMounted();
      syncTheme();
      syncRtlDirection();
      syncSidebarHeaderControls();
      syncSettingsIntegration();
    }, 90);
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target && ev.target.closest ? ev.target.closest("[data-testid='mavis-sidebar-toggle'], [data-testid='mavis-sidebar-overlay-mask']") : null;
    if (t) {
      requestAnimationFrame(function () {
        syncSidebarHeaderControls();
        setTimeout(syncSidebarHeaderControls, 60);
        setTimeout(syncSidebarHeaderControls, 220);
      });
    }
  }, true);

  function startObservers() {
    injectPlatformCss();
    updateVisualViewport();
    syncTheme();
    syncRtlDirection();
    syncSidebarHeaderControls();
    checkNextMounted();

    if (typeof MutationObserver === "function") {
      var bodyObs = new MutationObserver(scheduleDomSync);
      bodyObs.observe(document.body || document.documentElement, { childList: true, subtree: true });

      if (document.documentElement) {
        var attrObs = new MutationObserver(function () {
          syncTheme();
          syncRtlDirection();
        });
        attrObs.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class", "data-theme", "data-color-scheme", "lang", "style"]
        });
      }
    }
    setTimeout(signalReady, 5000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObservers, { once: true });
  } else {
    startObservers();
  }
})();
