"use strict";
/**
 * Worker-thread bootstrap emulating Electron's `utilityProcess` environment
 * (`process.parentPort` + `MessagePortMain` `{ data, ports }` event framing)
 * for `@mmx-agent/electron` `dist/main/modules/local-runtime/utility/entry.js`.
 */
const { EventEmitter } = require("node:events");
const Module = require("node:module");
const path = require("node:path");
const { parentPort, workerData, MessagePort } = require("node:worker_threads");

if (workerData && workerData.env && typeof workerData.env === "object") {
  for (const [k, v] of Object.entries(workerData.env)) {
    if (v === undefined || v === null) {
      delete process.env[k];
    } else {
      process.env[k] = String(v);
    }
  }
}

// Worker threads forbid process.chdir(); emulate cwd safely if called
let virtualCwd = process.cwd();
process.chdir = function safeWorkerChdir(dir) {
  if (typeof dir === "string" && dir) {
    virtualCwd = path.resolve(virtualCwd, dir);
  }
};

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
    if (emitter.listenerCount("message") === 0) {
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

  function drainBufferedIfListening() {
    if (emitter.listenerCount("message") === 0) return;
    while (buffered.length > 0 && emitter.listenerCount("message") > 0) {
      emitter.emit("message", buffered.shift());
    }
  }

  const wrapper = {
    __isElectronMessagePortShim: true,
    __rawPort: rawPort,
    on(event, listener) {
      emitter.on(event, listener);
      if (event === "message") setImmediate(drainBufferedIfListening);
      return wrapper;
    },
    once(event, listener) {
      emitter.once(event, listener);
      if (event === "message") setImmediate(drainBufferedIfListening);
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

if (parentPort) {
  const parentWrapper = wrapElectronMessagePort(parentPort);
  parentWrapper.start();
  process.parentPort = parentWrapper;
}

// Lightweight electron stub inside utility worker (for device_online / net.fetch checks)
const workerElectronStub = {
  app: {
    isPackaged: true,
    getVersion: () => process.env.MM_APP_VERSION || "3.1.23",
    getAppPath: () => workerData.appDir || process.cwd(),
  },
  net: {
    isOnline: () => true,
    online: true,
    fetch: (input, init) => globalThis.fetch(input, init),
  },
};

const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const origLoad = Module._load;
Module._load = function patchedWorkerLoad(request, parent, isMain) {
  if (request === "electron" || request === "electron/main" || request === "electron/common") {
    return workerElectronStub;
  }
  if (request === "original-fs") {
    return fs;
  }
  return origLoad.call(this, request, parent, isMain);
};

// Register native Android ARM64 Plugin Marketplace on PluginDesktopFacade before booting utility entry
const marketplaceBridgeUrl = pathToFileURL(
  path.join(__dirname, "android-arm64-marketplace.mjs")
).href;
import(marketplaceBridgeUrl)
  .catch((err) => {
    console.warn("[utility-worker-boot] android-arm64-marketplace warning:", err?.message || err);
  })
  .finally(() => {
    require(workerData.entryPath);
  });
