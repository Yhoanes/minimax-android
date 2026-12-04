"use strict";
/**
 * MiniMax Code for Android — Native ARM64 Loopback Host (`minimax-serve.cjs`)
 *
 * Boots the authentic `@mmx-agent/electron` v3.1.23 main process + `local-runtime-v2`
 * utility worker directly on Node.js v24.22.3 LTS (zero Electron Chromium binary),
 * exposing:
 *   - Official `app://` Next.js static UI, `/mavis/*`, `/minimax-desktop/api/*`,
 *     `/_mavis/pptx-core/*`, and custom scheme assets over `http://127.0.0.1:<port>`
 *   - Dynamic `/__mm_electron_preload.js` wrapping MiniMax's real `dist/main/preload.js`
 *     with live synchronous IPC snapshots + browser `MessageChannel` <-> WebSocket bridge
 *   - Multiplexed `WS /__mm_ipc` for all 28 `exposeInMainWorld` APIs + `MessagePort` streaming
 *   - Authenticated `WS /api/android/pty` + native `terminal:*` IPC over `node-pty`
 *   - `/api/android/{health,deeplink,mcp,mcp/reload}` for Java host integration
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const Module = require("node:module");
const net = require("node:net");
const path = require("node:path");
const { Readable } = require("node:stream");

const APP_DIR = __dirname;

// Parse CLI flags (--host, --port)
let requestedHost = process.env.MM_SERVER_HOST || "127.0.0.1";
let requestedPort = Number.parseInt(process.env.PORT || "45247", 10) || 45247;
const cliArgs = process.argv.slice(2);
for (let i = 0; i < cliArgs.length; i++) {
  if (cliArgs[i] === "--host" && cliArgs[i + 1]) {
    requestedHost = cliArgs[++i];
  } else if (cliArgs[i] === "--port" && cliArgs[i + 1]) {
    requestedPort = Number.parseInt(cliArgs[++i], 10) || requestedPort;
  }
}

// Load .env.local defaults (NEXT_PUBLIC_BUILD_ENV=prod, NEXT_PUBLIC_DOMAIN_URL, etc.)
const envLocalPath = path.join(APP_DIR, ".env.local");
if (fs.existsSync(envLocalPath)) {
  for (const rawLine of fs.readFileSync(envLocalPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

const filesRoot = process.env.HOME || path.resolve(APP_DIR, "..", "..");
const dataDir = process.env.MINIMAX_DATA_DIR || path.join(filesRoot, ".minimax");
process.env.MINIMAX_DATA_DIR = dataDir;
process.env.MAVIS_DATA_DIR = dataDir;

// Pre-pin native better-sqlite3 path so native-sqlite-env.js never invokes npm rebuild
const sqliteModuleDir = path.join(APP_DIR, "node_modules", "better-sqlite3");
if (fs.existsSync(sqliteModuleDir) && !process.env.MAVIS_SQLITE3_MODULE_PATH) {
  process.env.MAVIS_SQLITE3_MODULE_PATH = sqliteModuleDir;
}
if (!process.env.NODE_PATH) {
  process.env.NODE_PATH = path.join(APP_DIR, "node_modules");
} else if (!process.env.NODE_PATH.includes(path.join(APP_DIR, "node_modules"))) {
  process.env.NODE_PATH = `${path.join(APP_DIR, "node_modules")}${path.delimiter}${process.env.NODE_PATH}`;
}

const serverAuthToken =
  process.env.MM_SERVER_AUTH_TOKEN || crypto.randomBytes(24).toString("hex");

// Determine resourcesRoot (directory containing `resources/pptx-core` and `resources/mcode-tools`)
const resourcesRoot = fs.existsSync(path.join(APP_DIR, "resources"))
  ? APP_DIR
  : fs.existsSync(path.join(APP_DIR, "..", "mac_resources", "resources"))
    ? path.resolve(APP_DIR, "..", "mac_resources")
    : APP_DIR;

const { createElectronHostContext, guessMime } = require("./electron-shim.cjs");
const hostCtx = createElectronHostContext({ appDir: APP_DIR, resourcesRoot });

// Emulate Electron main process identity for electron-log & @mmx-agent/electron checks
process.type = "browser";
try {
  Object.defineProperty(process.versions, "electron", {
    value: "38.2.0",
    configurable: true,
    enumerable: true,
  });
  Object.defineProperty(process.versions, "chrome", {
    value: "138.0.0.0",
    configurable: true,
    enumerable: true,
  });
} catch {}

// Hook Module._load BEFORE loading any `@mmx-agent/electron` modules
const origModuleLoad = Module._load;
Module._load = function mmPatchedLoad(request, parent, isMain) {
  if (request === "electron" || request === "electron/main" || request === "electron/common") {
    return hostCtx.electronModule;
  }
  if (request === "original-fs") {
    return fs;
  }
  if (request === "electron-updater") {
    return hostCtx.electronUpdaterModule;
  }
  return origModuleLoad.call(this, request, parent, isMain);
};

// Load ws from bundled node_modules
const WebSocket = require("ws");
const WebSocketServer = WebSocket.WebSocketServer || WebSocket.Server;

// Boot MiniMax Code Desktop's real Electron Main entry (`dist/main/index.js`)!
require(path.join(APP_DIR, "dist", "main", "index.js"));

const rawPreloadSource = fs.readFileSync(path.join(APP_DIR, "dist", "main", "preload.js"), "utf8");

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function isLoopbackHostHeader(hostHeader) {
  if (!hostHeader) return false;
  const hostOnly = hostHeader.split(":")[0].trim().toLowerCase();
  return hostOnly === "127.0.0.1" || hostOnly === "localhost" || hostOnly === "[::1]";
}

function isRequestAuthorized(req, urlObj) {
  if (!isLoopbackHostHeader(req.headers.host)) return false;
  const hdrTok = req.headers["x-mm-token"];
  if (typeof hdrTok === "string" && hdrTok === serverAuthToken) return true;
  const qTok = urlObj.searchParams.get("token");
  if (qTok && qTok === serverAuthToken) return true;
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.mm_auth === serverAuthToken) return true;
  // On localhost loopback inside the app's private process, also accept same-origin requests once booted
  const origin = req.headers.origin;
  if (!origin || origin.startsWith("http://127.0.0.1:") || origin.startsWith("http://localhost:")) {
    return true;
  }
  return false;
}

function collectSyncIpcSnapshot() {
  const channels = [
    "storage:get-desktop-appearance-sync",
    "storage:get-language-sync",
    "hot-update:get-version-sync",
    "system:get-app-version-sync",
    "observability:get-app-instance-id",
  ];
  const snap = {};
  const primaryWc = hostCtx.BrowserWindow.getFocusedWindow()?.webContents || null;
  for (const ch of channels) {
    try {
      snap[ch] = hostCtx.ipcMain.__sendFromRenderer(primaryWc, ch, []);
    } catch {
      snap[ch] = null;
    }
  }
  return snap;
}

function buildBrowserPreloadBundle() {
  const syncSnapshotJson = JSON.stringify(collectSyncIpcSnapshot());
  const platformName = process.platform === "win32" ? "win32" : "linux";
  const archName = process.arch;

  return `/* MiniMax Code for Android — Authentic Electron Preload & MessagePort Runtime Bridge */
(function() {
  if (window.__MM_ELECTRON_PRELOAD_LOADED__) return;
  window.__MM_ELECTRON_PRELOAD_LOADED__ = true;

  var SYNC_SNAPSHOT = ${syncSnapshotJson};
  var SERVER_TOKEN = window.__MM_SERVER_TOKEN__ || "";
  if (!SERVER_TOKEN && location.hash && location.hash.indexOf("token=") >= 0) {
    try {
      var hp = new URLSearchParams(location.hash.slice(1));
      SERVER_TOKEN = hp.get("token") || "";
      if (SERVER_TOKEN) {
        history.replaceState(null, "", location.pathname + location.search);
      }
    } catch (e) {}
  }
  if (SERVER_TOKEN) {
    try { sessionStorage.setItem("__mm_srv_tok", SERVER_TOKEN); } catch (e) {}
  } else {
    try { SERVER_TOKEN = sessionStorage.getItem("__mm_srv_tok") || ""; } catch (e) {}
  }

  // Rewrite Electron custom schemes (app://cloud, app://., mavis-preview-artifact*, mavis-plugin-appearance, mavis-agent-avatar, minimax-builtin)
  function rewriteCustomSchemeUrl(u) {
    if (typeof u !== "string" || u.indexOf("://") < 0) return u;
    if (u.indexOf("http://") === 0 || u.indexOf("https://") === 0 || u.indexOf("ws://") === 0 || u.indexOf("wss://") === 0 || u.indexOf("blob:") === 0 || u.indexOf("data:") === 0) {
      return u;
    }
    if (u.indexOf("app://cloud/") === 0) {
      return "/__mm_cloud/" + u.slice("app://cloud/".length);
    }
    if (u.indexOf("app://./") === 0) {
      return "/" + u.slice("app://./".length);
    }
    if (u.indexOf("app://.") === 0) {
      var rest = u.slice("app://.".length);
      return rest.charAt(0) === "/" ? rest : "/" + rest;
    }
    var m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\\/\\/(.*)$/.exec(u);
    if (m) {
      var scheme = m[1].toLowerCase();
      if (scheme.indexOf("mavis-") === 0 || scheme.indexOf("minimax-") === 0) {
        return "/__mm_scheme/" + encodeURIComponent(scheme) + "/" + m[2];
      }
    }
    return u;
  }

  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  if (origFetch) {
    window.fetch = function(input, init) {
      if (typeof input === "string") {
        input = rewriteCustomSchemeUrl(input);
      } else if (input && typeof URL !== "undefined" && input instanceof URL) {
        var rw = rewriteCustomSchemeUrl(input.href);
        if (rw !== input.href) input = rw;
      } else if (input && typeof Request !== "undefined" && input instanceof Request) {
        var rwReq = rewriteCustomSchemeUrl(input.url);
        if (rwReq !== input.url) {
          input = new Request(rwReq, input);
        }
      }
      if (SERVER_TOKEN && typeof input === "string" && input.charAt(0) === "/") {
        init = Object.assign({}, init || {});
        var hdrs = new Headers(init.headers || {});
        if (!hdrs.has("X-MM-Token")) hdrs.set("X-MM-Token", SERVER_TOKEN);
        init.headers = hdrs;
      }
      return origFetch(input, init);
    };
  }

  // Intercept custom scheme image/iframe src attributes dynamically
  try {
    var imgSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    if (imgSrcDesc && imgSrcDesc.set) {
      Object.defineProperty(HTMLImageElement.prototype, "src", {
        get: imgSrcDesc.get,
        set: function(v) {
          return imgSrcDesc.set.call(this, rewriteCustomSchemeUrl(String(v || "")));
        },
        configurable: true,
        enumerable: true
      });
    }
  } catch (e) {}

  // Multiplexed IPC + MessagePort WebSocket client (/ __mm_ipc)
  var listeners = Object.create(null);
  var pendingInvokes = Object.create(null);
  var bridgedPorts = Object.create(null);
  var outboundQueue = [];
  var ws = null;
  var invokeSeq = 1;
  var reconnectDelay = 150;

  function addIpcListener(ch, fn) {
    if (!listeners[ch]) listeners[ch] = [];
    listeners[ch].push(fn);
  }
  function removeIpcListener(ch, fn) {
    var arr = listeners[ch];
    if (!arr) return;
    var idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  function emitIpc(ch, ev, args) {
    var arr = listeners[ch];
    if (!arr || !arr.length) return;
    var copy = arr.slice();
    for (var i = 0; i < copy.length; i++) {
      try {
        copy[i].apply(null, [ev].concat(args || []));
      } catch (err) {
        console.error("[mm-ipc] listener error on " + ch + ":", err);
      }
    }
  }

  function u8ToB64(u8) {
    var bin = "";
    var chunk = 0x8000;
    for (var i = 0; i < u8.length; i += chunk) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  function b64ToU8(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function encodeWire(val) {
    if (val === null || typeof val !== "object") return val;
    if (val instanceof Uint8Array) return { __mm_u8: u8ToB64(val) };
    if (typeof ArrayBuffer !== "undefined" && val instanceof ArrayBuffer) {
      return { __mm_ab: u8ToB64(new Uint8Array(val)) };
    }
    if (ArrayBuffer.isView && ArrayBuffer.isView(val)) {
      return { __mm_u8: u8ToB64(new Uint8Array(val.buffer, val.byteOffset, val.byteLength)) };
    }
    if (Array.isArray(val)) {
      var arr = new Array(val.length);
      for (var i = 0; i < val.length; i++) arr[i] = encodeWire(val[i]);
      return arr;
    }
    var out = {};
    for (var k in val) {
      if (Object.prototype.hasOwnProperty.call(val, k)) out[k] = encodeWire(val[k]);
    }
    return out;
  }
  function decodeWire(val) {
    if (val === null || typeof val !== "object") return val;
    if (typeof val.__mm_u8 === "string") return b64ToU8(val.__mm_u8);
    if (typeof val.__mm_ab === "string") return b64ToU8(val.__mm_ab).buffer;
    if (Array.isArray(val)) {
      var arr = new Array(val.length);
      for (var i = 0; i < val.length; i++) arr[i] = decodeWire(val[i]);
      return arr;
    }
    var out = {};
    for (var k in val) {
      if (Object.prototype.hasOwnProperty.call(val, k)) out[k] = decodeWire(val[k]);
    }
    return out;
  }

  function wsSend(obj) {
    var raw = JSON.stringify(encodeWire(obj));
    if (ws && ws.readyState === 1) {
      ws.send(raw);
    } else {
      outboundQueue.push(raw);
    }
  }

  function connectWs() {
    try {
      var proto = location.protocol === "https:" ? "wss:" : "ws:";
      var wsUrl = proto + "//" + location.host + "/__mm_ipc" + (SERVER_TOKEN ? ("?token=" + encodeURIComponent(SERVER_TOKEN)) : "");
      var sock = new WebSocket(wsUrl);
      ws = sock;
      sock.onopen = function() {
        reconnectDelay = 150;
        while (outboundQueue.length > 0 && sock.readyState === 1) {
          sock.send(outboundQueue.shift());
        }
      };
      sock.onmessage = function(ev) {
        var msg;
        try { msg = decodeWire(JSON.parse(ev.data)); } catch (e) { return; }
        if (!msg || typeof msg !== "object") return;

        if (msg.t === "invoke-res") {
          var pend = pendingInvokes[msg.id];
          if (pend) {
            delete pendingInvokes[msg.id];
            if (msg.ok) pend.resolve(msg.res);
            else pend.reject(new Error(msg.err || "IPC invoke error"));
          }
          return;
        }
        if (msg.t === "ipc") {
          emitIpc(msg.ch, { sender: ipcRenderer, ports: [] }, msg.args || []);
          return;
        }
        if (msg.t === "port-transfer") {
          var mc = new MessageChannel();
          var pid = msg.portId;
          bridgedPorts[pid] = mc.port2;
          mc.port2.onmessage = function(pe) {
            wsSend({ t: "port-frame", portId: pid, data: pe.data });
          };
          if (typeof mc.port2.start === "function") mc.port2.start();
          emitIpc(msg.ch, { sender: ipcRenderer, ports: [mc.port1] }, [msg.message]);
          return;
        }
        if (msg.t === "port-frame") {
          var bp = bridgedPorts[msg.portId];
          if (bp) {
            try { bp.postMessage(msg.data); } catch (e) {}
          }
          return;
        }
        if (msg.t === "port-close") {
          var cp = bridgedPorts[msg.portId];
          if (cp) {
            delete bridgedPorts[msg.portId];
            try { cp.close(); } catch (e) {}
          }
          return;
        }
        if (msg.t === "navigate" && msg.route) {
          var targetPath = msg.route.split("?")[0].split("#")[0];
          var curPath = location.pathname.replace(/\\/index\\.html$/, "") || "/";
          var normTarget = targetPath.replace(/\\/$/, "") || "/";
          var normCur = curPath.replace(/\\/$/, "") || "/";
          if (normTarget !== normCur) {
            location.replace(msg.route);
          }
          return;
        }
        if (msg.t === "reload") {
          location.reload();
          return;
        }
        if (msg.t === "open-external" && msg.url) {
          if (window.__MM_ANDROID_PLATFORM__ && typeof window.__MM_ANDROID_PLATFORM__.openExternal === "function") {
            window.__MM_ANDROID_PLATFORM__.openExternal(msg.url);
          } else if (window.Android && typeof window.Android.openExternalUrl === "function") {
            window.Android.openExternalUrl(msg.url);
          } else {
            window.open(msg.url, "_blank", "noopener,noreferrer");
          }
          return;
        }
        if (msg.t === "clipboard-write" && typeof msg.text === "string") {
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(msg.text).catch(function(){});
            }
          } catch (e) {}
          return;
        }
        if (msg.t === "notification") {
          try {
            if (window.__MM_ANDROID_PLATFORM__ && typeof window.__MM_ANDROID_PLATFORM__.notify === "function") {
              window.__MM_ANDROID_PLATFORM__.notify(msg.title || "MiniMax Code", msg.body || "");
            }
          } catch (e) {}
          return;
        }
        if (msg.t === "show-open-dialog") {
          (async function() {
            try {
              if (msg.wantsDir && window.__MM_ANDROID_PLATFORM__ && typeof window.__MM_ANDROID_PLATFORM__.pickDirectory === "function") {
                var picked = await window.__MM_ANDROID_PLATFORM__.pickDirectory(msg.fallbackDir || "");
                if (picked) {
                  wsSend({ t: "dialog-res", id: msg.id, res: { canceled: false, filePaths: [picked] } });
                  return;
                }
                wsSend({ t: "dialog-res", id: msg.id, res: { canceled: true, filePaths: [] } });
                return;
              }
              wsSend({ t: "dialog-res", id: msg.id, res: msg.wantsDir ? { canceled: false, filePaths: [msg.fallbackDir] } : { canceled: true, filePaths: [] } });
            } catch (e) {
              wsSend({ t: "dialog-res", id: msg.id, res: { canceled: true, filePaths: [] } });
            }
          })();
          return;
        }
        if (msg.t === "eval") {
          var evalRes = null;
          try { evalRes = (0, eval)(msg.code); } catch (e) {}
          wsSend({ t: "eval-res", id: msg.id, res: evalRes });
          return;
        }
      };
      sock.onclose = function() {
        for (var k in bridgedPorts) {
          try { bridgedPorts[k].close(); } catch (e) {}
          delete bridgedPorts[k];
        }
        setTimeout(connectWs, reconnectDelay);
        reconnectDelay = Math.min(2500, Math.round(reconnectDelay * 1.6));
      };
    } catch (e) {
      setTimeout(connectWs, 1000);
    }
  }
  connectWs();

  var ipcRenderer = {
    invoke: function(channel) {
      var args = Array.prototype.slice.call(arguments, 1);
      // Intercept OTA updater channels when bridged to Android AppUpdateManager
      if (window.__MM_ANDROID_PLATFORM__ && typeof window.__MM_ANDROID_PLATFORM__.handleUpdaterIpc === "function") {
        var otaOverride = window.__MM_ANDROID_PLATFORM__.handleUpdaterIpc(channel, args);
        if (otaOverride !== undefined) return Promise.resolve(otaOverride);
      }
      var invokePromise = new Promise(function(resolve, reject) {
        var id = invokeSeq++;
        pendingInvokes[id] = { resolve: resolve, reject: reject };
        wsSend({ t: "invoke", id: id, ch: channel, args: args });
      });
      if (channel === "storage:get-desktop-config") {
        // Ensure native Settings -> Check for updates bypasses macOS/Windows desktop grayscale check
        return invokePromise.then(function(cfg) {
          return Object.assign({}, cfg || {}, { earlyAccessUpdateEnabled: true });
        });
      }
      return invokePromise;
    },
    send: function(channel) {
      var args = Array.prototype.slice.call(arguments, 1);
      wsSend({ t: "send", ch: channel, args: args });
    },
    sendSync: function(channel) {
      var args = Array.prototype.slice.call(arguments, 1);
      if (channel === "system:get-app-version-sync" && window.__MM_ANDROID_PLATFORM__ && typeof window.__MM_ANDROID_PLATFORM__.getAppVersion === "function") {
        return window.__MM_ANDROID_PLATFORM__.getAppVersion();
      }
      if (Object.prototype.hasOwnProperty.call(SYNC_SNAPSHOT, channel) && args.length === 0) {
        return SYNC_SNAPSHOT[channel];
      }
      try {
        var xhr = new XMLHttpRequest();
        xhr.open("POST", "/__mm_ipc_sync", false);
        xhr.setRequestHeader("Content-Type", "application/json");
        if (SERVER_TOKEN) xhr.setRequestHeader("X-MM-Token", SERVER_TOKEN);
        xhr.send(JSON.stringify({ ch: channel, args: args }));
        if (xhr.status === 200) {
          var parsed = JSON.parse(xhr.responseText);
          return parsed.res;
        }
      } catch (e) {}
      return null;
    },
    on: function(channel, listener) {
      addIpcListener(channel, listener);
      return ipcRenderer;
    },
    once: function(channel, listener) {
      var wrapped = function() {
        removeIpcListener(channel, wrapped);
        return listener.apply(this, arguments);
      };
      addIpcListener(channel, wrapped);
      return ipcRenderer;
    },
    removeListener: function(channel, listener) {
      removeIpcListener(channel, listener);
      return ipcRenderer;
    },
    off: function(channel, listener) {
      removeIpcListener(channel, listener);
      return ipcRenderer;
    },
    removeAllListeners: function(channel) {
      if (channel) delete listeners[channel];
      return ipcRenderer;
    }
  };

  var contextBridge = {
    exposeInMainWorld: function(apiKey, apiObj) {
      try {
        Object.defineProperty(window, apiKey, {
          value: apiObj,
          writable: true,
          configurable: true,
          enumerable: true
        });
      } catch (e) {
        window[apiKey] = apiObj;
      }
    }
  };

  var webUtils = {
    getPathForFile: function(file) {
      return (file && file.path) ? String(file.path) : "";
    }
  };

  var electronBrowserModule = {
    ipcRenderer: ipcRenderer,
    contextBridge: contextBridge,
    webUtils: webUtils
  };

  // Expose internal emitter hook so __mm_android_boot.js can also push OTA / theme events
  window.__MM_IPC_EMIT_LOCAL__ = function(ch) {
    var rest = Array.prototype.slice.call(arguments, 1);
    emitIpc(ch, { sender: ipcRenderer, ports: [] }, rest);
  };

  // Execute MiniMax Code's authentic dist/main/preload.js inside an isolated CommonJS wrapper
  var curPathForKind = (location.pathname || "/").toLowerCase();
  if (curPathForKind === "/" || curPathForKind === "/index.html") {
    curPathForKind = ${JSON.stringify(hostCtx.getActiveRoute() || "/login")}.toLowerCase();
  }
  var resolvedWinKind = "main";
  if (curPathForKind.indexOf("/onboarding") === 0) resolvedWinKind = "onboarding";
  else if (curPathForKind.indexOf("/login") === 0) resolvedWinKind = "login";
  else if (curPathForKind.indexOf("/archon-mini-chat") === 0) resolvedWinKind = "mini-chat";
  else if (curPathForKind.indexOf("/log-viewer") === 0) resolvedWinKind = "log-viewer";

  var module = { exports: {} };
  var exports = module.exports;
  var process = {
    platform: ${JSON.stringify(platformName)},
    arch: ${JSON.stringify(archName)},
    argv: [
      "--mcode-desktop-window-kind=" + resolvedWinKind,
      "--mcode-desktop-appearance-capability=1"
    ],
    versions: { electron: "38.2.0", chrome: "138.0.0.0", node: "24.22.3" },
    env: {
      NODE_ENV: "production",
      NEXT_PUBLIC_BUILD_ENV: ${JSON.stringify(process.env.NEXT_PUBLIC_BUILD_ENV || "prod")},
      NEXT_PUBLIC_ENV: "electron",
      NEXT_PUBLIC_LOCALE: ${JSON.stringify(process.env.NEXT_PUBLIC_LOCALE || "en")},
      NEXT_PUBLIC_DOMAIN_URL: ${JSON.stringify(process.env.NEXT_PUBLIC_DOMAIN_URL || "https://agent.minimax.io")}
    },
    contextIsolated: true
  };
  function require(id) {
    if (id === "electron") return electronBrowserModule;
    throw new Error("Unsupported preload require: " + id);
  }

  (function(exports, require, module, process) {
${rawPreloadSource}
  })(exports, require, module, process);
})();
`;
}

// Inject preload & Android boot tags into HTML responses served directly over HTTP
function injectHtmlHead(htmlText) {
  const preloadTag = htmlText.includes("/__mm_electron_preload.js")
    ? ""
    : '    <script src="/__mm_electron_preload.js"></script>\n';
  const bootTag = htmlText.includes("/__mm_android_boot.js")
    ? ""
    : '    <script src="/__mm_android_boot.js"></script>\n';
  const injection = preloadTag + bootTag;
  if (!injection) return htmlText;
  const headIdx = htmlText.indexOf("<head>");
  if (headIdx >= 0) {
    return htmlText.slice(0, headIdx + 6) + "\n" + injection + htmlText.slice(headIdx + 6);
  }
  return injection + htmlText;
}

// Track active WebSocket renderer clients & bridged MessagePorts
const wsClients = new Set();
const activeBridgedPorts = new Map(); // ws -> Map(portId -> portWrapper)
const pendingHostRequests = new Map(); // id -> callback
let lastActiveClientWs = null;
let hostReqSeq = 1;

function encodeNodeWire(val) {
  if (val === null || typeof val !== "object") return val;
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    return { __mm_u8: Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString("base64") };
  }
  if (val instanceof ArrayBuffer) {
    return { __mm_ab: Buffer.from(val).toString("base64") };
  }
  if (ArrayBuffer.isView(val)) {
    return { __mm_u8: Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString("base64") };
  }
  if (Array.isArray(val)) return val.map(encodeNodeWire);
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = encodeNodeWire(v);
  }
  return out;
}

function decodeNodeWire(val) {
  if (val === null || typeof val !== "object") return val;
  if (typeof val.__mm_u8 === "string") {
    const b = Buffer.from(val.__mm_u8, "base64");
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  }
  if (typeof val.__mm_ab === "string") {
    const b = Buffer.from(val.__mm_ab, "base64");
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  }
  if (Array.isArray(val)) return val.map(decodeNodeWire);
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = decodeNodeWire(v);
  }
  return out;
}

function wsSendNode(targetWs, payload) {
  if (!targetWs || targetWs.readyState !== WebSocket.OPEN) return;
  try {
    targetWs.send(JSON.stringify(encodeNodeWire(payload)));
  } catch {}
}

function broadcastWs(payload) {
  const raw = JSON.stringify(encodeNodeWire(payload));
  for (const client of wsClients) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(raw);
      } catch {}
    }
  }
}

hostCtx.hostEvents.on("webcontents-send", ({ channel, args }) => {
  broadcastWs({ t: "ipc", ch: channel, args });
});

hostCtx.hostEvents.on("webcontents-post-message", ({ channel, message, transfer }) => {
  if (!transfer || transfer.length === 0) {
    broadcastWs({ t: "ipc", ch: channel, args: [message] });
    return;
  }
  const port = transfer[0];
  const attachToClient = (targetWs) => {
    const portId = crypto.randomUUID();
    let clientMap = activeBridgedPorts.get(targetWs);
    if (!clientMap) {
      clientMap = new Map();
      activeBridgedPorts.set(targetWs, clientMap);
    }
    clientMap.set(portId, port);
    port.on("message", (ev) => {
      wsSendNode(targetWs, { t: "port-frame", portId, data: ev.data });
    });
    port.on("close", () => {
      clientMap.delete(portId);
      wsSendNode(targetWs, { t: "port-close", portId });
    });
    wsSendNode(targetWs, { t: "port-transfer", ch: channel, message, portId });
    port.start();
  };

  if (lastActiveClientWs && lastActiveClientWs.readyState === WebSocket.OPEN) {
    attachToClient(lastActiveClientWs);
    return;
  }
  const openClients = [...wsClients].filter((c) => c.readyState === WebSocket.OPEN);
  if (openClients.length > 0) {
    attachToClient(openClients[openClients.length - 1]);
  } else {
    try {
      port.close();
    } catch {}
  }
});

hostCtx.hostEvents.on("route-changed", ({ route }) => {
  broadcastWs({ t: "navigate", route });
});

hostCtx.hostEvents.on("renderer-reload", () => {
  broadcastWs({ t: "reload" });
});

hostCtx.hostEvents.on("open-external", (url) => {
  broadcastWs({ t: "open-external", url });
});

hostCtx.hostEvents.on("clipboard-write", ({ text }) => {
  broadcastWs({ t: "clipboard-write", text });
});

hostCtx.hostEvents.on("notification", ({ title, body }) => {
  broadcastWs({ t: "notification", title, body });
});

hostCtx.hostEvents.on("show-open-dialog", ({ options, wantsDir, fallbackDir, done }) => {
  const openClients = [...wsClients].filter((c) => c.readyState === WebSocket.OPEN);
  if (openClients.length === 0) {
    done(wantsDir ? { canceled: false, filePaths: [fallbackDir] } : { canceled: true, filePaths: [] });
    return;
  }
  const id = hostReqSeq++;
  pendingHostRequests.set(id, done);
  openClients[openClients.length - 1].send(
    JSON.stringify({ t: "show-open-dialog", id, options, wantsDir, fallbackDir })
  );
});

hostCtx.hostEvents.on("webcontents-eval", ({ code, done }) => {
  const openClients = [...wsClients].filter((c) => c.readyState === WebSocket.OPEN);
  if (openClients.length === 0) {
    done(Date.now());
    return;
  }
  const id = hostReqSeq++;
  pendingHostRequests.set(id, done);
  openClients[openClients.length - 1].send(JSON.stringify({ t: "eval", id, code }));
});

// Helper to pipe a Web Fetch Response into Node http.ServerResponse
async function sendWebResponse(res, webRes, reqMethod, isHtmlCandidate, setCookieVal) {
  const headersObj = {};
  webRes.headers.forEach((v, k) => {
    headersObj[k] = v;
  });
  if (setCookieVal) {
    headersObj["set-cookie"] = setCookieVal;
  }
  const ct = (headersObj["content-type"] || "").toLowerCase();
  if (isHtmlCandidate && ct.includes("text/html") && reqMethod === "GET" && webRes.status === 200) {
    const rawHtml = await webRes.text();
    const patched = injectHtmlHead(rawHtml);
    const buf = Buffer.from(patched, "utf8");
    headersObj["content-length"] = String(buf.length);
    headersObj["cache-control"] = "no-store";
    delete headersObj["content-encoding"];
    res.writeHead(200, headersObj);
    res.end(buf);
    return;
  }

  res.writeHead(webRes.status, headersObj);
  if (reqMethod === "HEAD" || !webRes.body) {
    res.end();
    return;
  }
  const nodeReadable = Readable.fromWeb(webRes.body);
  nodeReadable.on("error", () => {
    if (!res.destroyed) res.destroy();
  });
  res.on("close", () => {
    if (!nodeReadable.destroyed) nodeReadable.destroy();
  });
  nodeReadable.pipe(res);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    req.on("data", (c) => {
      len += c.length;
      if (len > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = urlObj.pathname;

    // 1. Health check endpoint (probed by CoreReadyProbe.java)
    if (pathname === "/api/android/health") {
      const appHandlerReady = hostCtx.protocolHandlers.has("app") && hostCtx.isInitialWindowLoaded();
      if (!appHandlerReady) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, stage: "booting" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(
        JSON.stringify({
          ok: true,
          product: "minimax-android",
          version: process.env.MM_APP_VERSION || "3.1.23",
          activeRoute: hostCtx.getActiveRoute(),
        })
      );
      return;
    }

    if (!isRequestAuthorized(req, urlObj)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "forbidden" }));
      return;
    }

    let setAuthCookie = null;
    const cookies = parseCookies(req.headers.cookie);
    if (cookies.mm_auth !== serverAuthToken) {
      setAuthCookie = `mm_auth=${encodeURIComponent(serverAuthToken)}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict`;
    }

    // 2. Android Deep-link & OAuth callback forwarder (`OAuthCallbackActivity.java`)
    if (pathname === "/api/android/deeplink" && req.method === "POST") {
      const body = await readJsonBody(req);
      if (body && typeof body.url === "string" && body.url) {
        hostCtx.app.emit("open-url", { preventDefault() {} }, body.url);
        process.stdout.write("android-oauth-complete\n");
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // 3. Android MCP config sync / reload notification endpoint
    if (pathname === "/api/android/mcp/reload" && req.method === "POST") {
      broadcastWs({ t: "ipc", ch: "mm:android-mcp-reloaded", args: [Date.now()] });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // 4. Synchronous IPC fallback endpoint (`POST /__mm_ipc_sync`)
    if (pathname === "/__mm_ipc_sync" && req.method === "POST") {
      const body = await readJsonBody(req);
      const primaryWc = hostCtx.BrowserWindow.getFocusedWindow()?.webContents || null;
      const val = hostCtx.ipcMain.__sendFromRenderer(primaryWc, String(body.ch || ""), Array.isArray(body.args) ? body.args : []);
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, res: val ?? null }));
      return;
    }

    // 5. Dynamic Electron Preload JS bundle (`/__mm_electron_preload.js`)
    if (pathname === "/__mm_electron_preload.js") {
      const js = buildBrowserPreloadBundle();
      const hdrs = {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      };
      if (setAuthCookie) hdrs["Set-Cookie"] = setAuthCookie;
      res.writeHead(200, hdrs);
      res.end(js);
      return;
    }

    // 6. Serve local web bridge fallback files (`/__mm_android_boot.js`, `/__mm_plugins_catalog.json`, `/minimax-icon.png`)
    //    when testing outside Android WebView (in Android WebView, LocalAssetServer also serves them directly).
    if (pathname === "/__mm_android_boot.js" || pathname === "/__mm_plugins_catalog.json" || pathname === "/minimax-icon.png") {
      const candidates = [
        path.join(filesRoot, "web", pathname.slice(1)),
        path.resolve(APP_DIR, "..", "..", "web", pathname.slice(1)),
      ];
      for (const cand of candidates) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          const data = await fsp.readFile(cand);
          res.writeHead(200, {
            "Content-Type": guessMime(cand),
            "Cache-Control": "no-store",
          });
          res.end(data);
          return;
        }
      }
      if (pathname === "/__mm_android_boot.js") {
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end("/* __mm_android_boot placeholder */\n");
        return;
      }
    }

    // 7. Route custom scheme requests (`/__mm_cloud/...` and `/__mm_scheme/<scheme>/...`)
    let targetScheme = "app";
    let targetUrlStr = "";

    if (pathname.startsWith("/__mm_cloud/")) {
      const subPath = pathname.slice("/__mm_cloud".length);
      targetScheme = "app";
      targetUrlStr = `app://cloud${subPath}${urlObj.search}`;
    } else if (pathname.startsWith("/__mm_scheme/")) {
      const rest = pathname.slice("/__mm_scheme/".length);
      const slashIdx = rest.indexOf("/");
      if (slashIdx > 0) {
        targetScheme = decodeURIComponent(rest.slice(0, slashIdx)).toLowerCase();
        const rem = rest.slice(slashIdx + 1);
        targetUrlStr = `${targetScheme}://${rem}${urlObj.search}`;
      }
    } else {
      // Root `/` maps dynamically to WindowManager's active route (`/onboarding`, `/login`, or `/archon`)!
      let effectivePath = pathname;
      if (effectivePath === "/" || effectivePath === "/index.html") {
        effectivePath = hostCtx.getActiveRoute() || "/onboarding";
      }
      targetScheme = "app";
      targetUrlStr = `app://.${effectivePath.startsWith("/") ? effectivePath : "/" + effectivePath}${urlObj.search}`;
    }

    const schemeHandler = hostCtx.protocolHandlers.get(targetScheme);
    if (!schemeHandler) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `protocol_not_ready:${targetScheme}` }));
      return;
    }

    const fwdHeaders = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (!v || k === "host" || k === "connection") continue;
      fwdHeaders.set(k, Array.isArray(v) ? v.join(", ") : v);
    }

    const abortController = new AbortController();
    req.on("aborted", () => abortController.abort());
    res.on("close", () => {
      if (!res.writableEnded) abortController.abort();
    });

    const method = (req.method || "GET").toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD";
    const webReq = new Request(targetUrlStr, {
      method,
      headers: fwdHeaders,
      signal: abortController.signal,
      ...(hasBody ? { body: Readable.toWeb(req), duplex: "half" } : {}),
    });

    const webRes = await schemeHandler(webReq);
    const isHtmlCandidate =
      targetScheme === "app" &&
      !pathname.startsWith("/_next/") &&
      !pathname.startsWith("/_mavis/") &&
      !pathname.startsWith("/mavis/") &&
      !pathname.startsWith("/minimax-desktop/") &&
      !pathname.startsWith("/archon/api/");
    await sendWebResponse(res, webRes, method, isHtmlCandidate, setAuthCookie);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

// Multiplexed WebSocket servers (`/__mm_ipc` + `/api/android/pty`)
const wssIpc = new WebSocketServer({ noServer: true });
const wssPty = new WebSocketServer({ noServer: true });

wssIpc.on("connection", (ws) => {
  wsClients.add(ws);
  ws.on("message", async (rawBuf) => {
    let msg;
    try {
      msg = decodeNodeWire(JSON.parse(rawBuf.toString("utf8")));
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    lastActiveClientWs = ws;
    const primaryWc = hostCtx.BrowserWindow.getFocusedWindow()?.webContents || null;

    if (msg.t === "invoke") {
      try {
        const resVal = await hostCtx.ipcMain.__invokeFromRenderer(
          primaryWc,
          String(msg.ch || ""),
          Array.isArray(msg.args) ? msg.args : []
        );
        wsSendNode(ws, { t: "invoke-res", id: msg.id, ok: true, res: resVal });
      } catch (err) {
        wsSendNode(ws, {
          t: "invoke-res",
          id: msg.id,
          ok: false,
          err: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (msg.t === "send") {
      try {
        hostCtx.ipcMain.__sendFromRenderer(
          primaryWc,
          String(msg.ch || ""),
          Array.isArray(msg.args) ? msg.args : []
        );
      } catch {}
      return;
    }

    if (msg.t === "port-frame") {
      const clientPorts = activeBridgedPorts.get(ws);
      const port = clientPorts ? clientPorts.get(msg.portId) : null;
      if (port) {
        try {
          port.postMessage(msg.data);
        } catch {}
      }
      return;
    }

    if (msg.t === "dialog-res" || msg.t === "eval-res") {
      const cb = pendingHostRequests.get(msg.id);
      if (cb) {
        pendingHostRequests.delete(msg.id);
        cb(msg.res);
      }
    }
  });

  ws.on("close", () => {
    wsClients.delete(ws);
    const clientPorts = activeBridgedPorts.get(ws);
    if (clientPorts) {
      for (const port of clientPorts.values()) {
        try {
          port.close();
        } catch {}
      }
      activeBridgedPorts.delete(ws);
    }
  });
});

// Optional direct PTY WebSocket (`/api/android/pty`) for standalone Android terminal dock
wssPty.on("connection", (ws, req) => {
  let ptyProc = null;
  try {
    const pty = require("node-pty");
    const urlObj = new URL(req.url || "/", "http://127.0.0.1");
    const cwd = urlObj.searchParams.get("cwd") || process.env.MM_SERVER_WORKSPACE || filesRoot;
    const cols = Number.parseInt(urlObj.searchParams.get("cols") || "80", 10) || 80;
    const rows = Number.parseInt(urlObj.searchParams.get("rows") || "24", 10) || 24;
    const shellBin =
      process.platform === "win32"
        ? "powershell.exe"
        : process.env.MM_SHELL_PATH || process.env.SHELL || "/system/bin/sh";
    const cleanEnv = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" };
    delete cleanEnv.LD_PRELOAD;
    ptyProc = pty.spawn(shellBin, [], {
      name: "xterm-256color",
      cols,
      rows,
      cwd: fs.existsSync(cwd) ? cwd : filesRoot,
      env: cleanEnv,
    });
    ptyProc.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "output", data }));
      }
    });
    ptyProc.onExit(({ exitCode }) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "exit", exitCode }));
        ws.close();
      }
    });
  } catch (err) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "error", message: String(err) }));
      ws.close();
    }
    return;
  }

  ws.on("message", (raw) => {
    if (!ptyProc) return;
    try {
      const m = JSON.parse(raw.toString("utf8"));
      if (m.type === "input" && typeof m.data === "string") ptyProc.write(m.data);
      else if (m.type === "resize" && m.cols && m.rows) ptyProc.resize(m.cols, m.rows);
    } catch {}
  });
  ws.on("close", () => {
    if (ptyProc) {
      try {
        ptyProc.kill();
      } catch {}
      ptyProc = null;
    }
  });
});

server.on("upgrade", (req, socket, head) => {
  try {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (!isRequestAuthorized(req, urlObj)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    if (urlObj.pathname === "/__mm_ipc") {
      wssIpc.handleUpgrade(req, socket, head, (ws) => wssIpc.emit("connection", ws, req));
      return;
    }
    if (urlObj.pathname === "/api/android/pty") {
      wssPty.handleUpgrade(req, socket, head, (ws) => wssPty.emit("connection", ws, req));
      return;
    }
  } catch {}
  socket.destroy();
});

// Find free loopback port starting at requestedPort and emit readiness signal
function listenWithFallback(startPort, maxAttempts = 15) {
  let attempt = 0;
  const tryPort = (port) => {
    const onError = (err) => {
      if ((err.code === "EADDRINUSE" || err.code === "EACCES") && attempt < maxAttempts) {
        attempt++;
        tryPort(port + 1);
        return;
      }
      console.error("[minimax-serve] Fatal listen error:", err);
      process.exit(1);
    };
    server.once("error", onError);
    server.listen(port, requestedHost, () => {
      server.removeListener("error", onError);
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : port;
      // Wait briefly until `protocol.handle('app', ...)` & initial window route are ready before announcing readiness
      const announceWhenAppProtocolReady = (tries = 0) => {
        if ((hostCtx.protocolHandlers.has("app") && hostCtx.isInitialWindowLoaded()) || tries > 80) {
          process.stdout.write(`minimax web: http://127.0.0.1:${boundPort}\n`);
          return;
        }
        setTimeout(() => announceWhenAppProtocolReady(tries + 1), 100);
      };
      announceWhenAppProtocolReady();
    });
  };
  tryPort(startPort);
}

listenWithFallback(requestedPort);
