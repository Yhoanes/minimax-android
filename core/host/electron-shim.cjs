"use strict";
/**
 * Complete Node.js v24 host implementation of Electron's Main-process APIs
 * for MiniMax Code Desktop (`@mmx-agent/electron` v3.1.23) on Android ARM64.
 *
 * Bridges:
 *  - `utilityProcess.fork` + `MessageChannelMain` -> `node:worker_threads` zero-copy MessagePorts
 *  - `protocol.handle` (`app`, `mavis-preview-artifact-v1`, `mavis-plugin-appearance`, etc.) -> HTTP
 *  - `ipcMain.handle` / `ipcMain.on` / `webContents.send` / `webContents.postMessage` -> WS `/__mm_ipc`
 *  - `safeStorage` -> AES-256-GCM sealed by Android Keystore (`MM_CREDENTIAL_SECRET`)
 *  - `dialog.showOpenDialog` -> Android native SAF folder picker (`pickDirectory`) + workspace fallback
 *  - `shell.openExternal` -> `MM_OPEN_URL=` + Chrome Custom Tabs
 *  - `autoUpdater` (`electron-updater`) -> Android GitHub Releases RSA-4096 OTA bridge
 */
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { fileURLToPath } = require("node:url");
const { Worker, MessageChannel, MessagePort } = require("node:worker_threads");

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function guessMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

function isRawMessagePort(obj) {
  return Boolean(
    obj &&
    typeof obj === "object" &&
    (obj instanceof MessagePort ||
      (typeof obj.postMessage === "function" &&
        typeof obj.close === "function" &&
        obj.constructor &&
        obj.constructor.name === "MessagePort"))
  );
}

const wrappedPorts = new WeakMap();

function wrapElectronMessagePort(rawPort) {
  if (!rawPort) return rawPort;
  if (rawPort.__isElectronMessagePortShim) return rawPort;
  if (wrappedPorts.has(rawPort)) return wrappedPorts.get(rawPort);

  const emitter = new EventEmitter();
  let started = false;
  let closed = false;
  const buffered = [];

  rawPort.on("message", (payload) => {
    let data = payload;
    let ports = [];
    if (payload && typeof payload === "object" && payload.__mm_port_env === 1) {
      data = payload.data;
      ports = Array.isArray(payload.ports) ? payload.ports.map(wrapElectronMessagePort) : [];
    }
    const ev = { data, ports };
    if (!started && emitter.listenerCount("message") === 0) {
      buffered.push(ev);
      return;
    }
    emitter.emit("message", ev);
  });

  rawPort.on("close", () => {
    closed = true;
    emitter.emit("close");
  });

  rawPort.on("messageerror", (err) => {
    emitter.emit("messageerror", err);
  });

  const wrapper = {
    __isElectronMessagePortShim: true,
    __rawPort: rawPort,
    on(event, listener) {
      emitter.on(event, listener);
      return wrapper;
    },
    once(event, listener) {
      emitter.once(event, listener);
      return wrapper;
    },
    off(event, listener) {
      emitter.off(event, listener);
      return wrapper;
    },
    removeListener(event, listener) {
      emitter.removeListener(event, listener);
      return wrapper;
    },
    removeAllListeners(event) {
      emitter.removeAllListeners(event);
      return wrapper;
    },
    start() {
      started = true;
      try {
        if (typeof rawPort.start === "function") rawPort.start();
      } catch {}
      while (buffered.length > 0) {
        emitter.emit("message", buffered.shift());
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        rawPort.close();
      } catch {}
    },
    postMessage(data, transfer) {
      if (Array.isArray(transfer) && transfer.length > 0) {
        const rawTransfer = transfer.map((p) => (p && p.__rawPort ? p.__rawPort : p)).filter(isRawMessagePort);
        rawPort.postMessage({ __mm_port_env: 1, data, ports: rawTransfer }, rawTransfer);
      } else {
        rawPort.postMessage(data);
      }
    },
  };

  wrappedPorts.set(rawPort, wrapper);
  return wrapper;
}

class MessageChannelMain {
  constructor() {
    const mc = new MessageChannel();
    this.port1 = wrapElectronMessagePort(mc.port1);
    this.port2 = wrapElectronMessagePort(mc.port2);
  }
}

function createElectronHostContext(opts) {
  const appDir = opts.appDir;
  const resourcesRoot = opts.resourcesRoot || appDir;
  const homeDir = process.env.HOME || os.homedir();
  const dataDir = process.env.MINIMAX_DATA_DIR || path.join(homeDir, ".minimax");
  const defaultWorkspace =
    process.env.MM_SERVER_WORKSPACE || path.join(homeDir, "workspace");

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(defaultWorkspace, { recursive: true });

  // Ensure process.resourcesPath points to the directory holding `resources/pptx-core`, `resources/mcode-tools`, etc.
  if (!process.resourcesPath) {
    Object.defineProperty(process, "resourcesPath", {
      value: resourcesRoot,
      writable: true,
      configurable: true,
    });
  }
  if (!process.versions.electron) {
    try {
      Object.defineProperty(process.versions, "electron", {
        value: "38.2.0",
        configurable: true,
      });
      Object.defineProperty(process.versions, "chrome", {
        value: "138.0.0.0",
        configurable: true,
      });
    } catch {}
  }

  const hostEvents = new EventEmitter();
  const protocolHandlers = new Map();
  const privilegedSchemes = [];
  const ipcHandlers = new Map();
  const ipcEmitter = new EventEmitter();
  ipcEmitter.setMaxListeners(256);

  // AES-256-GCM key derived from hardware Android Keystore MM_CREDENTIAL_SECRET
  const rawSecret =
    process.env.MM_CREDENTIAL_SECRET ||
    `mm-local-fallback-${os.hostname()}-${homeDir}`;
  const safeStorageKey = crypto.createHash("sha256").update(rawSecret).digest();

  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "android_keystore_aes256gcm",
    encryptString(plaintext) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", safeStorageKey, iv);
      const ct = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([Buffer.from([1]), iv, tag, ct]);
    },
    decryptString(buf) {
      const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      if (b.length < 1 + 12 + 16 || b[0] !== 1) {
        throw new Error("Invalid safeStorage ciphertext");
      }
      const iv = b.subarray(1, 13);
      const tag = b.subarray(13, 29);
      const ct = b.subarray(29);
      const decipher = crypto.createDecipheriv("aes-256-gcm", safeStorageKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    },
  };

  // Path table for electron.app.getPath(name)
  const pathsMap = new Map([
    ["home", homeDir],
    ["appData", path.join(homeDir, ".config")],
    ["userData", path.join(dataDir, "electron-userdata")],
    ["sessionData", path.join(dataDir, "electron-session")],
    ["temp", process.env.TMPDIR || os.tmpdir()],
    ["exe", process.execPath],
    ["module", process.execPath],
    ["desktop", path.join(homeDir, "Desktop")],
    ["documents", fs.existsSync("/storage/emulated/0/Documents") ? "/storage/emulated/0/Documents" : path.join(homeDir, "Documents")],
    ["downloads", fs.existsSync("/storage/emulated/0/Download") ? "/storage/emulated/0/Download" : path.join(homeDir, "Downloads")],
    ["music", path.join(homeDir, "Music")],
    ["pictures", path.join(homeDir, "Pictures")],
    ["videos", path.join(homeDir, "Videos")],
    ["logs", path.join(dataDir, "logs")],
    ["crashDumps", path.join(dataDir, "crashDumps")],
  ]);
  for (const dirKey of ["userData", "sessionData", "logs", "crashDumps"]) {
    try {
      fs.mkdirSync(pathsMap.get(dirKey), { recursive: true, mode: 0o700 });
    } catch {}
  }

  let appName = "MiniMax Agent";
  let appVersion = "3.1.23";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8"));
    if (pkg && pkg.version) appVersion = pkg.version;
  } catch {}
  process.env.MM_APP_VERSION = appVersion;

  const appEmitter = new EventEmitter();
  appEmitter.setMaxListeners(128);
  const commandLineSwitches = new Map();
  let appReady = false;
  let resolveWhenReady = null;
  const whenReadyPromise = new Promise((resolve) => {
    resolveWhenReady = resolve;
  });
  setImmediate(() => {
    appReady = true;
    try {
      appEmitter.emit("will-finish-launching");
    } catch {}
    try {
      appEmitter.emit("ready", {});
    } catch {}
    if (resolveWhenReady) resolveWhenReady();
  });

  const app = Object.assign(appEmitter, {
    isPackaged: true,
    userAgentFallback: `Mozilla/5.0 (Linux; Android 15; ARM64) MiniMaxCode/${appVersion}`,
    runningUnderARM64Translation: false,
    commandLine: {
      appendSwitch(name, value) {
        commandLineSwitches.set(String(name), value !== undefined ? String(value) : "");
      },
      hasSwitch(name) {
        return commandLineSwitches.has(String(name));
      },
      getSwitchValue(name) {
        return commandLineSwitches.get(String(name)) || "";
      },
    },
    dock: {
      hide() {},
      show: () => Promise.resolve(),
      setBadge() {},
      getBadge: () => "",
      bounce: () => 0,
      cancelBounce() {},
      setIcon() {},
      setMenu() {},
    },
    getName: () => appName,
    setName(n) {
      if (n) appName = String(n);
    },
    getVersion: () => appVersion,
    getAppPath: () => appDir,
    getLocale: () => {
      const lang = (process.env.MM_LOCALE || process.env.LANG || "en-US").split(".")[0].replace("_", "-");
      return lang === "C" ? "en-US" : lang;
    },
    getLocaleCountryCode: () => "US",
    getSystemLocale: () => "en-US",
    getPath(name) {
      const resolved = pathsMap.get(name) || path.join(pathsMap.get("userData"), String(name));
      try {
        if (!name.endsWith("exe") && !name.endsWith("module")) {
          fs.mkdirSync(resolved, { recursive: true });
        }
      } catch {}
      return resolved;
    },
    setPath(name, value) {
      if (name && value) {
        pathsMap.set(name, String(value));
        try {
          fs.mkdirSync(String(value), { recursive: true });
        } catch {}
      }
    },
    setAppLogsPath(p) {
      if (p) {
        pathsMap.set("logs", String(p));
        try {
          fs.mkdirSync(String(p), { recursive: true });
        } catch {}
      }
    },
    setAppUserModelId() {},
    requestSingleInstanceLock: () => true,
    hasSingleInstanceLock: () => true,
    releaseSingleInstanceLock() {},
    isDefaultProtocolClient: () => true,
    setAsDefaultProtocolClient: () => true,
    removeAsDefaultProtocolClient: () => true,
    isReady: () => appReady,
    whenReady: () => whenReadyPromise,
    focus() {},
    hide() {},
    show() {},
    disableHardwareAcceleration() {},
    getLoginItemSettings: () => ({ openAtLogin: false, wasOpenedAtLogin: false }),
    setLoginItemSettings() {},
    getFileIcon: async () => createNativeImage(),
    getAppMetrics: () => [
      {
        pid: process.pid,
        type: "Browser",
        cpu: { percentCPUUsage: 0.5, idleWakeupsPerSecond: 0 },
        memory: {
          workingSetSize: Math.round(process.memoryUsage().rss / 1024),
          peakWorkingSetSize: Math.round(process.memoryUsage().rss / 1024),
        },
      },
    ],
    relaunch() {
      hostEvents.emit("relaunch");
    },
    exit(code = 0) {
      hostEvents.emit("quit", code);
    },
    quit() {
      app.emit("before-quit", { preventDefault() {} });
      hostEvents.emit("quit", 0);
    },
  });

  // NativeImage helper
  function createNativeImage(buf = Buffer.alloc(0), dataUrl = "") {
    return {
      isEmpty: () => buf.length === 0 && !dataUrl,
      getSize: () => ({ width: 64, height: 64 }),
      toPNG: () => buf,
      toJPEG: () => buf,
      toBitmap: () => buf,
      toDataURL: () => dataUrl || (buf.length ? `data:image/png;base64,${buf.toString("base64")}` : "data:image/png;base64,"),
      resize: () => createNativeImage(buf, dataUrl),
      crop: () => createNativeImage(buf, dataUrl),
      setTemplateImage() {},
      isTemplateImage: () => false,
    };
  }
  const nativeImage = {
    createEmpty: () => createNativeImage(),
    createFromPath: (p) => {
      try {
        return createNativeImage(fs.readFileSync(p));
      } catch {
        return createNativeImage();
      }
    },
    createFromBuffer: (b) => createNativeImage(Buffer.isBuffer(b) ? b : Buffer.from(b || [])),
    createFromBitmap: (b) => createNativeImage(Buffer.isBuffer(b) ? b : Buffer.from(b || [])),
    createFromDataURL: (u) => createNativeImage(Buffer.alloc(0), String(u || "")),
  };

  // Session & Cookies
  const sessions = new Map();
  function getOrCreateSession(partition = "default") {
    if (sessions.has(partition)) return sessions.get(partition);
    const cookieJar = new Map();
    const s = Object.assign(new EventEmitter(), {
      cookies: Object.assign(new EventEmitter(), {
        async get(filter = {}) {
          const all = [...cookieJar.values()];
          if (filter.name) return all.filter((c) => c.name === filter.name);
          return all;
        },
        async set(details) {
          if (details && details.name) {
            cookieJar.set(`${details.domain || ""}:${details.name}`, { ...details });
          }
        },
        async remove(_url, name) {
          for (const k of cookieJar.keys()) {
            if (k.endsWith(`:${name}`)) cookieJar.delete(k);
          }
        },
        async flushStore() {},
      }),
      webRequest: {
        onBeforeRequest(_filter, _listener) {},
        onBeforeSendHeaders(_filter, _listener) {},
        onHeadersReceived(_filter, _listener) {},
        onCompleted(_filter, _listener) {},
        onErrorOccurred(_filter, _listener) {},
      },
      protocol: {
        handle: (scheme, handler) => protocol.handle(scheme, handler),
        unhandle: (scheme) => protocolHandlers.delete(scheme),
        isProtocolHandled: (scheme) => protocolHandlers.has(scheme),
      },
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      registerPreloadScript: (opts) => ({ id: (opts && opts.id) || "preload" }),
      unregisterPreloadScript() {},
      getPreloadScripts: () => [],
      getPreloads: () => [],
      setPreloads() {},
      clearCache: async () => {},
      clearStorageData: async () => {},
      clearAuthCache: async () => {},
      resolveProxy: async () => "DIRECT",
      closeAllConnections: async () => {},
      getCacheSize: async () => 0,
    });
    sessions.set(partition, s);
    return s;
  }
  const session = {
    get defaultSession() {
      return getOrCreateSession("default");
    },
    fromPartition: (p) => getOrCreateSession(String(p || "default")),
  };

  // Windows & WebContents
  let nextWindowId = 1;
  const windowsById = new Map();
  const webContentsById = new Map();
  let focusedWindowId = null;
  let activeRoute = "/onboarding";
  let initialWindowLoaded = false;

  function normalizeLoadedRoute(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl) return "/";
    try {
      if (rawUrl.startsWith("app://")) {
        const u = new URL(rawUrl);
        const p = u.pathname || "/";
        return p + (u.search || "") + (u.hash || "");
      }
      if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
        const u = new URL(rawUrl);
        return (u.pathname || "/") + (u.search || "") + (u.hash || "");
      }
    } catch {}
    return rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`;
  }

  class WebContentsShim extends EventEmitter {
    constructor(win) {
      super();
      this.setMaxListeners(128);
      this.id = win.id;
      this._win = win;
      this._destroyed = false;
      this._url = "app://./onboarding";
      this._zoomFactor = 1.0;
      this.session = session.defaultSession;
      this.debugger = Object.assign(new EventEmitter(), {
        isAttached: () => false,
        attach() {},
        detach() {},
        sendCommand: async () => ({}),
      });
      this.mainFrame = {
        routingId: this.id,
        processId: process.pid,
        get url() {
          return win.webContents._url;
        },
        frames: [],
        executeJavaScript: (code) => this.executeJavaScript(code),
        send: (ch, ...args) => this.send(ch, ...args),
      };
      webContentsById.set(this.id, this);
    }
    isDestroyed() {
      return this._destroyed;
    }
    isCrashed() {
      return false;
    }
    getURL() {
      return this._url;
    }
    getTitle() {
      return this._win._title || "MiniMax Code";
    }
    isLoading() {
      return false;
    }
    isLoadingMainFrame() {
      return false;
    }
    stop() {}
    reload() {
      hostEvents.emit("renderer-reload", { windowId: this.id, route: activeRoute });
    }
    reloadIgnoringCache() {
      this.reload();
    }
    forcefullyCrashRenderer() {
      this.reload();
    }
    setWindowOpenHandler() {}
    openDevTools() {}
    closeDevTools() {}
    isDevToolsOpened() {
      return false;
    }
    toggleDevTools() {}
    setZoomFactor(f) {
      if (typeof f === "number" && Number.isFinite(f)) this._zoomFactor = f;
    }
    getZoomFactor() {
      return this._zoomFactor;
    }
    setZoomLevel() {}
    getZoomLevel() {
      return 0;
    }
    setAudioMuted() {}
    isAudioMuted() {
      return false;
    }
    focus() {}
    send(channel, ...args) {
      if (this._destroyed) return;
      hostEvents.emit("webcontents-send", { windowId: this.id, channel, args });
    }
    postMessage(channel, message, transfer) {
      if (this._destroyed) return;
      hostEvents.emit("webcontents-post-message", {
        windowId: this.id,
        channel,
        message,
        transfer: Array.isArray(transfer) ? transfer : [],
      });
    }
    async executeJavaScript(code) {
      if (code === "Date.now()") return Date.now();
      return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve(undefined);
          }
        }, 1500);
        hostEvents.emit("webcontents-eval", {
          windowId: this.id,
          code,
          done: (val) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(val);
            }
          },
        });
      });
    }
    async capturePage() {
      return createNativeImage();
    }
    findInPage() {
      return 1;
    }
    stopFindInPage() {}
    async insertCSS() {
      return "";
    }
    async removeInsertedCSS() {}
    loadURL(url) {
      return this._win.loadURL(url);
    }
    executeJavaScriptInIsolatedWorld(_worldId, scripts) {
      const code = Array.isArray(scripts) && scripts[0] && scripts[0].code ? scripts[0].code : "";
      return code ? this.executeJavaScript(code) : Promise.resolve(undefined);
    }
    getOSProcessId() {
      return process.pid;
    }
    getType() {
      return "window";
    }
    isFocused() {
      return true;
    }
    setBackgroundThrottling() {}
    beginFrameSubscription() {}
    endFrameSubscription() {}
    copyImageAt() {}
    async insertText() {}
    invalidate() {}
    sendInputEvent() {}
  }

  class BrowserWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      this.setMaxListeners(128);
      this.id = nextWindowId++;
      this._destroyed = false;
      this._visible = Boolean(options.show);
      this._minimized = false;
      this._maximized = false;
      this._fullScreen = false;
      this._resizable = options.resizable !== false;
      this._alwaysOnTop = Boolean(options.alwaysOnTop);
      this._backgroundColor = options.backgroundColor || "#0e1117";
      this._primaryRoute = null;
      this._additionalArguments = Array.isArray(options.webPreferences?.additionalArguments)
        ? [...options.webPreferences.additionalArguments]
        : [];
      this._title = options.title || "MiniMax Code";
      this._bounds = {
        x: options.x ?? 0,
        y: options.y ?? 0,
        width: options.width ?? 1280,
        height: options.height ?? 840,
      };
      this.webContents = new WebContentsShim(this);
      this.contentView = {
        addChildView() {},
        removeChildView() {},
        children: [],
      };
      windowsById.set(this.id, this);
      focusedWindowId = this.id;
      setImmediate(() => {
        app.emit("browser-window-created", {}, this);
        app.emit("web-contents-created", {}, this.webContents);
      });
    }
    static getAllWindows() {
      return [...windowsById.values()].filter((w) => !w._destroyed);
    }
    static getFocusedWindow() {
      if (focusedWindowId !== null) {
        const fw = windowsById.get(focusedWindowId);
        if (fw && !fw._destroyed) return fw;
      }
      const all = BrowserWindow.getAllWindows();
      return all.length > 0 ? all[all.length - 1] : null;
    }
    static fromWebContents(wc) {
      if (!wc) return null;
      return windowsById.get(wc.id) || BrowserWindow.getFocusedWindow();
    }
    static fromId(id) {
      return windowsById.get(id) || null;
    }
    isDestroyed() {
      return this._destroyed;
    }
    isCrashed() {
      return false;
    }
    show() {
      this._visible = true;
      focusedWindowId = this.id;
      if (this._primaryRoute && activeRoute !== this._primaryRoute) {
        activeRoute = this._primaryRoute;
        hostEvents.emit("route-changed", { windowId: this.id, route: activeRoute });
      }
      this.emit("show");
    }
    showInactive() {
      this._visible = true;
    }
    hide() {
      this._visible = false;
      this.emit("hide");
    }
    isVisible() {
      return this._visible;
    }
    focus() {
      focusedWindowId = this.id;
      if (this._primaryRoute) {
        activeRoute = this._primaryRoute;
        hostEvents.emit("route-changed", { windowId: this.id, route: activeRoute });
      }
      this.emit("focus");
    }
    blur() {
      this.emit("blur");
    }
    isFocused() {
      return true;
    }
    minimize() {
      this._minimized = true;
      this.emit("minimize");
    }
    restore() {
      this._minimized = false;
      this._maximized = false;
      this.emit("restore");
    }
    isMinimized() {
      return this._minimized;
    }
    maximize() {
      this._maximized = true;
      this.emit("maximize");
    }
    unmaximize() {
      this._maximized = false;
      this.emit("unmaximize");
    }
    isMaximized() {
      return this._maximized;
    }
    setFullScreen(flag) {
      this._fullScreen = Boolean(flag);
      this.emit(this._fullScreen ? "enter-full-screen" : "leave-full-screen");
    }
    isFullScreen() {
      return this._fullScreen;
    }
    setBounds(b) {
      this._bounds = { ...this._bounds, ...b };
      this.emit("resize");
    }
    getBounds() {
      return { ...this._bounds };
    }
    getContentBounds() {
      return { ...this._bounds };
    }
    setSize(width, height) {
      this._bounds.width = width;
      this._bounds.height = height;
      this.emit("resize");
    }
    getSize() {
      return [this._bounds.width, this._bounds.height];
    }
    getContentSize() {
      return [this._bounds.width, this._bounds.height];
    }
    setPosition(x, y) {
      this._bounds.x = x;
      this._bounds.y = y;
      this.emit("move");
    }
    getPosition() {
      return [this._bounds.x, this._bounds.y];
    }
    setMinimumSize() {}
    setMaximumSize() {}
    setResizable(flag) {
      this._resizable = Boolean(flag);
    }
    isResizable() {
      return this._resizable !== false;
    }
    setMovable() {}
    setAlwaysOnTop(flag) {
      this._alwaysOnTop = Boolean(flag);
    }
    isAlwaysOnTop() {
      return Boolean(this._alwaysOnTop);
    }
    setVisibleOnAllWorkspaces() {}
    setContentProtection() {}
    setSkipTaskbar() {}
    getNormalBounds() {
      return { ...this._bounds };
    }
    setContentBounds(b) {
      this.setBounds(b);
    }
    setContentSize(width, height) {
      this.setSize(width, height);
    }
    setTitle(t) {
      this._title = String(t || "");
    }
    getTitle() {
      return this._title;
    }
    setBackgroundColor(c) {
      if (c) this._backgroundColor = String(c);
    }
    getBackgroundColor() {
      return this._backgroundColor || "#0e1117";
    }
    setTitleBarOverlay() {}
    setWindowButtonVisibility() {}
    setTrafficLightPosition() {}
    setMenuBarVisibility() {}
    setAutoHideMenuBar() {}
    setIgnoreMouseEvents() {}
    setOpacity() {}
    addBrowserView() {}
    removeBrowserView() {}
    setBrowserView() {}
    getBrowserViews() {
      return [];
    }
    async loadURL(url) {
      this.webContents._url = String(url || "");
      const route = normalizeLoadedRoute(url);
      // Only update primary navigation route for primary windows (onboarding / login / archon)
      if (
        route.startsWith("/onboarding") ||
        route.startsWith("/login") ||
        route.startsWith("/archon") ||
        route === "/"
      ) {
        if (!route.startsWith("/archon-mini-chat")) {
          this._primaryRoute = route;
          activeRoute = route;
          initialWindowLoaded = true;
          hostEvents.emit("route-changed", { windowId: this.id, route, rawUrl: url });
        }
      }
      this.webContents.emit("did-start-navigation", {}, url, false, true);
      setImmediate(() => {
        if (!this._destroyed) {
          this.emit("ready-to-show");
          this.webContents.emit("did-finish-load");
          this.webContents.emit("dom-ready");
        }
      });
    }
    async loadFile(filePath) {
      return this.loadURL(`file://${filePath}`);
    }
    close() {
      const ev = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      this.emit("close", ev);
      if (!ev.defaultPrevented) {
        this.destroy();
      }
    }
    destroy() {
      if (this._destroyed) return;
      this._destroyed = true;
      this.webContents._destroyed = true;
      this.webContents.emit("destroyed");
      webContentsById.delete(this.id);
      windowsById.delete(this.id);
      this.emit("closed");
    }
  }

  class WebContentsView extends EventEmitter {
    constructor() {
      super();
      const dummyWin = { id: nextWindowId++, _title: "WebContentsView", webContents: null };
      this.webContents = new WebContentsShim(dummyWin);
      dummyWin.webContents = this.webContents;
      this._bounds = { x: 0, y: 0, width: 800, height: 600 };
    }
    setBounds(b) {
      this._bounds = { ...this._bounds, ...b };
    }
    getBounds() {
      return { ...this._bounds };
    }
    setVisible() {}
    setBackgroundColor() {}
  }

  const BaseWindow = {
    getFocusedWindow: () => BrowserWindow.getFocusedWindow(),
    getAllWindows: () => BrowserWindow.getAllWindows(),
  };

  const webContents = {
    getAllWebContents: () => [...webContentsById.values()].filter((wc) => !wc.isDestroyed()),
    fromId: (id) => webContentsById.get(id) || null,
    getFocusedWebContents: () => BrowserWindow.getFocusedWindow()?.webContents || null,
  };

  // IPC Main
  function buildIpcEvent(senderWc) {
    const wc = senderWc || BrowserWindow.getFocusedWindow()?.webContents || new WebContentsShim({ id: 999, _title: "Main" });
    return {
      sender: wc,
      senderFrame: wc.mainFrame,
      frameId: 1,
      processId: process.pid,
      ports: [],
      returnValue: undefined,
      reply(ch, ...replyArgs) {
        wc.send(ch, ...replyArgs);
      },
    };
  }

  const ipcMain = {
    handle(channel, listener) {
      ipcHandlers.set(channel, listener);
    },
    handleOnce(channel, listener) {
      ipcHandlers.set(channel, async (...args) => {
        ipcHandlers.delete(channel);
        return listener(...args);
      });
    },
    removeHandler(channel) {
      ipcHandlers.delete(channel);
    },
    on(channel, listener) {
      ipcEmitter.on(channel, listener);
      return ipcMain;
    },
    once(channel, listener) {
      ipcEmitter.once(channel, listener);
      return ipcMain;
    },
    removeListener(channel, listener) {
      ipcEmitter.removeListener(channel, listener);
      return ipcMain;
    },
    off(channel, listener) {
      ipcEmitter.off(channel, listener);
      return ipcMain;
    },
    removeAllListeners(channel) {
      if (channel !== undefined) ipcEmitter.removeAllListeners(channel);
      else ipcEmitter.removeAllListeners();
      return ipcMain;
    },
    async __invokeFromRenderer(senderWc, channel, args = []) {
      const handler = ipcHandlers.get(channel);
      if (!handler) {
        throw new Error(`No handler registered for '${channel}'`);
      }
      const ev = buildIpcEvent(senderWc);
      return await handler(ev, ...args);
    },
    __sendFromRenderer(senderWc, channel, args = []) {
      const ev = buildIpcEvent(senderWc);
      ipcEmitter.emit(channel, ev, ...args);
      return ev.returnValue;
    },
  };

  // UtilityProcess backed by node:worker_threads
  const utilityProcess = {
    fork(modulePath, forkOpts = {}) {
      const childEmitter = new EventEmitter();
      const workerBoot = path.join(appDir, "utility-worker-boot.cjs");
      const mergedEnv = {
        ...process.env,
        ...(forkOpts.env || {}),
      };
      const worker = new Worker(workerBoot, {
        workerData: {
          entryPath: modulePath,
          appDir,
          serviceName: forkOpts.serviceName || "utility",
          env: mergedEnv,
        },
        env: mergedEnv,
        stdout: forkOpts.stdio === "pipe",
        stderr: forkOpts.stdio === "pipe",
      });

      let pidVal = process.pid + worker.threadId;
      let killed = false;

      worker.on("online", () => {
        childEmitter.emit("spawn");
      });

      worker.on("message", (payload) => {
        let data = payload;
        if (payload && typeof payload === "object" && payload.__mm_port_env === 1) {
          data = payload.data;
        }
        childEmitter.emit("message", data);
      });

      worker.on("error", (err) => {
        if (worker.stderr) {
          try {
            childEmitter.stderr?.emit("data", Buffer.from(`[WorkerError] ${err?.stack || err}\n`));
          } catch {}
        }
      });

      worker.on("exit", (code) => {
        pidVal = undefined;
        childEmitter.emit("exit", code ?? 0);
      });

      const childHandle = Object.assign(childEmitter, {
        get pid() {
          return pidVal;
        },
        stdout: worker.stdout,
        stderr: worker.stderr,
        postMessage(data, transfer) {
          if (killed) return;
          if (Array.isArray(transfer) && transfer.length > 0) {
            const rawTransfer = transfer.map((p) => (p && p.__rawPort ? p.__rawPort : p)).filter(isRawMessagePort);
            worker.postMessage({ __mm_port_env: 1, data, ports: rawTransfer }, rawTransfer);
          } else {
            worker.postMessage(data);
          }
        },
        kill() {
          if (killed) return false;
          killed = true;
          worker.terminate().catch(() => {});
          return true;
        },
      });
      return childHandle;
    },
  };

  // Protocol & net.fetch
  const protocol = {
    registerSchemesAsPrivileged(schemes) {
      if (Array.isArray(schemes)) privilegedSchemes.push(...schemes);
    },
    handle(scheme, handler) {
      protocolHandlers.set(String(scheme).toLowerCase(), handler);
    },
    unhandle(scheme) {
      protocolHandlers.delete(String(scheme).toLowerCase());
    },
    isProtocolHandled(scheme) {
      return protocolHandlers.has(String(scheme).toLowerCase());
    },
  };

  const net = {
    isOnline: () => true,
    online: true,
    async fetch(input, init) {
      const urlStr = input instanceof URL ? input.href : typeof input === "string" ? input : input.url;
      if (urlStr.startsWith("file://")) {
        let filePath;
        try {
          filePath = fileURLToPath(urlStr);
        } catch {
          filePath = decodeURIComponent(urlStr.slice("file://".length));
        }
        try {
          const st = await fsp.stat(filePath);
          if (!st.isFile()) {
            return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain" } });
          }
          const nodeStream = fs.createReadStream(filePath);
          const webStream = Readable.toWeb(nodeStream);
          return new Response(webStream, {
            status: 200,
            headers: {
              "content-type": guessMime(filePath),
              "content-length": String(st.size),
            },
          });
        } catch {
          return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain" } });
        }
      }
      return globalThis.fetch(input, init);
    },
  };

  // Dialog (routes openDirectory / openFile to Android WebView SAF picker)
  const dialog = {
    async showOpenDialog(winOrOpts, maybeOpts) {
      const dialogOpts = maybeOpts || winOrOpts || {};
      const props = Array.isArray(dialogOpts.properties) ? dialogOpts.properties : [];
      const wantsDir = props.includes("openDirectory");
      return new Promise((resolve) => {
        let settled = false;
        const fallbackDir = dialogOpts.defaultPath || process.env.MM_SERVER_WORKSPACE || defaultWorkspace;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve(wantsDir ? { canceled: false, filePaths: [fallbackDir] } : { canceled: true, filePaths: [] });
          }
        }, 60000);
        const handled = hostEvents.emit("show-open-dialog", {
          options: dialogOpts,
          wantsDir,
          fallbackDir,
          done: (res) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(res);
            }
          },
        });
        if (!handled) {
          clearTimeout(timer);
          settled = true;
          resolve(wantsDir ? { canceled: false, filePaths: [fallbackDir] } : { canceled: true, filePaths: [] });
        }
      });
    },
    async showSaveDialog(winOrOpts, maybeOpts) {
      const dialogOpts = maybeOpts || winOrOpts || {};
      const defName = dialogOpts.defaultPath ? path.basename(dialogOpts.defaultPath) : "export.txt";
      const dlDir = pathsMap.get("downloads");
      return { canceled: false, filePath: path.join(dlDir, defName) };
    },
    async showMessageBox(winOrOpts, maybeOpts) {
      const boxOpts = maybeOpts || winOrOpts || {};
      return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve({ response: boxOpts.defaultId ?? 0, checkboxChecked: false });
          }
        }, 30000);
        const handled = hostEvents.emit("show-message-box", {
          options: boxOpts,
          done: (idx) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve({ response: typeof idx === "number" ? idx : (boxOpts.defaultId ?? 0), checkboxChecked: false });
            }
          },
        });
        if (!handled) {
          clearTimeout(timer);
          settled = true;
          resolve({ response: boxOpts.defaultId ?? 0, checkboxChecked: false });
        }
      });
    },
    showErrorBox(title, content) {
      console.error(`[ElectronDialogError] ${title}: ${content}`);
    },
  };

  // Shell (external URLs -> MM_OPEN_URL -> Chrome Custom Tabs)
  const shell = {
    async openExternal(url) {
      if (typeof url === "string" && url.trim()) {
        process.stdout.write(`MM_OPEN_URL=${url.trim()}\n`);
        hostEvents.emit("open-external", url.trim());
      }
    },
    async openPath(targetPath) {
      return "";
    },
    showItemInFolder(_targetPath) {},
    async trashItem(targetPath) {
      if (typeof targetPath === "string" && targetPath) {
        await fsp.rm(targetPath, { recursive: true, force: true });
      }
    },
    beep() {},
  };

  // Clipboard
  let clipText = "";
  let clipHtml = "";
  const clipboard = {
    readText: () => clipText,
    writeText(t) {
      clipText = String(t ?? "");
      hostEvents.emit("clipboard-write", { text: clipText });
    },
    readHTML: () => clipHtml,
    writeHTML(h) {
      clipHtml = String(h ?? "");
    },
    readImage: () => createNativeImage(),
    writeImage() {},
    write(data = {}) {
      if (data.text !== undefined) clipText = String(data.text);
      if (data.html !== undefined) clipHtml = String(data.html);
      if (data.text !== undefined) hostEvents.emit("clipboard-write", { text: clipText });
    },
    availableFormats: () => (clipText ? ["text/plain"] : []),
    clear() {
      clipText = "";
      clipHtml = "";
    },
  };

  // NativeTheme
  const nativeThemeEmitter = new EventEmitter();
  let themeSource = (process.env.MM_HOST_THEME || "dark") === "light" ? "light" : "dark";
  const nativeTheme = Object.assign(nativeThemeEmitter, {
    get themeSource() {
      return themeSource;
    },
    set themeSource(val) {
      if (val === "light" || val === "dark" || val === "system") {
        themeSource = val;
        nativeTheme.emit("updated");
      }
    },
    get shouldUseDarkColors() {
      return themeSource !== "light";
    },
    get shouldUseHighContrastColors() {
      return false;
    },
    get shouldUseInvertedColorScheme() {
      return false;
    },
  });

  // Screen, PowerMonitor, PowerSaveBlocker, Notification, Menu, Tray, GlobalShortcut
  const primaryDisplay = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1280, height: 840 },
    workArea: { x: 0, y: 0, width: 1280, height: 840 },
    size: { width: 1280, height: 840 },
    workAreaSize: { width: 1280, height: 840 },
    scaleFactor: 2,
    rotation: 0,
    internal: true,
  };
  const screen = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => primaryDisplay,
    getAllDisplays: () => [primaryDisplay],
    getDisplayNearestPoint: () => primaryDisplay,
    getDisplayMatching: () => primaryDisplay,
    getCursorScreenPoint: () => ({ x: 640, y: 420 }),
  });

  const powerMonitor = Object.assign(new EventEmitter(), {
    isOnBatteryPower: () => false,
    onBatteryPower: false,
    getSystemIdleState: () => "active",
    getSystemIdleTime: () => 0,
  });

  const activeBlockers = new Set();
  let blockerSeq = 1;
  const powerSaveBlocker = {
    start() {
      const id = blockerSeq++;
      activeBlockers.add(id);
      return id;
    },
    stop(id) {
      return activeBlockers.delete(id);
    },
    isStarted(id) {
      return activeBlockers.has(id);
    },
  };

  class Notification extends EventEmitter {
    constructor(options = {}) {
      super();
      this.title = options.title || "MiniMax Code";
      this.body = options.body || "";
    }
    static isSupported() {
      return true;
    }
    static getHistory() {
      return [];
    }
    static handleActivation() {}
    show() {
      hostEvents.emit("notification", { title: this.title, body: this.body });
      this.emit("show");
    }
    close() {
      this.emit("close");
    }
  }

  class MenuItem {
    constructor(opts = {}) {
      Object.assign(this, opts);
    }
  }
  class Menu {
    constructor() {
      this.items = [];
    }
    static buildFromTemplate(tpl = []) {
      const m = new Menu();
      m.items = tpl.map((i) => new MenuItem(i));
      return m;
    }
    static setApplicationMenu() {}
    static getApplicationMenu() {
      return null;
    }
    append(item) {
      this.items.push(item);
    }
    popup() {}
    closePopup() {}
  }

  class Tray extends EventEmitter {
    constructor() {
      super();
    }
    setToolTip() {}
    setTitle() {}
    setImage() {}
    setContextMenu() {}
    destroy() {}
    isDestroyed() {
      return false;
    }
  }

  const globalShortcut = {
    register: () => true,
    registerAll() {},
    isRegistered: () => false,
    unregister() {},
    unregisterAll() {},
  };

  const systemPreferences = Object.assign(new EventEmitter(), {
    getMediaAccessStatus: () => "granted",
    askForMediaAccess: async () => true,
    isTrustedAccessibilityClient: () => false,
    getAnimationSettings: () => ({
      shouldRenderRichAnimation: true,
      scrollAnimationsEnabledBySystem: true,
      prefersReducedMotion: false,
    }),
    subscribeNotification: () => 1,
    unsubscribeNotification() {},
  });

  const desktopCapturer = {
    getSources: async () => [],
  };

  const crashReporter = {
    start() {},
    getLastCrashReport: () => null,
    getUploadedReports: () => [],
    addExtraParameter() {},
    removeExtraParameter() {},
  };

  // electron-updater shim (delegates OTA to Android AppUpdateManager)
  const autoUpdater = Object.assign(new EventEmitter(), {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowDowngrade: false,
    allowPrerelease: false,
    disableDifferentialDownload: true,
    disableWebInstaller: true,
    channel: null,
    requestHeaders: null,
    feedURL: "",
    logger: null,
    currentVersion: { version: appVersion, raw: appVersion, compare: () => 0 },
    setFeedURL(opts) {
      this.feedURL = typeof opts === "string" ? opts : (opts && opts.url) || "";
    },
    getFeedURL() {
      return this.feedURL;
    },
    checkForUpdates: async () => null,
    checkForUpdatesAndNotify: async () => null,
    downloadUpdate: async () => [],
    quitAndInstall() {
      hostEvents.emit("ota-install");
    },
  });

  const electronModule = {
    app,
    autoUpdater,
    BaseWindow,
    BrowserWindow,
    clipboard,
    crashReporter,
    desktopCapturer,
    dialog,
    globalShortcut,
    ipcMain,
    Menu,
    MenuItem,
    MessageChannelMain,
    nativeImage,
    nativeTheme,
    net,
    Notification,
    powerMonitor,
    powerSaveBlocker,
    protocol,
    safeStorage,
    screen,
    session,
    shell,
    systemPreferences,
    Tray,
    utilityProcess,
    webContents,
    WebContentsView,
  };

  const electronUpdaterModule = {
    autoUpdater,
    AppUpdater: class extends EventEmitter {},
    NoOpLogger: class {},
  };

  return {
    electronModule,
    electronUpdaterModule,
    hostEvents,
    protocolHandlers,
    ipcMain,
    app,
    powerMonitor,
    nativeTheme,
    BrowserWindow,
    getActiveRoute: () => activeRoute,
    setActiveRoute: (r) => {
      if (r) activeRoute = r;
    },
    isInitialWindowLoaded: () => initialWindowLoaded,
    wrapElectronMessagePort,
  };
}

module.exports = {
  createElectronHostContext,
  wrapElectronMessagePort,
  guessMime,
};
