import childProcess from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { enableCompileCache, flushCompileCache, syncBuiltinESMExports } from "node:module";

// 1. Enable & periodically flush V8 bytecode compile cache (survives Android SIGKILL / force-stop)
try {
  const cacheDir = process.env.NODE_COMPILE_CACHE;
  if (cacheDir && typeof enableCompileCache === "function") {
    enableCompileCache(cacheDir);
  }
  if (typeof flushCompileCache === "function") {
    setTimeout(() => { try { flushCompileCache(); } catch {} }, 2500).unref();
    setTimeout(() => { try { flushCompileCache(); } catch {} }, 12000).unref();
    for (const sig of ["SIGTERM", "SIGINT"]) {
      process.once(sig, () => {
        try { flushCompileCache(); } catch {}
        process.exit(0);
      });
    }
  }
} catch {}

// 2. Android SELinux app_data_file hardlink fallback (linkat -> copyFile COPYFILE_EXCL)
// Required by proper-lockfile and atomic config writes on Android 10-16+
const origPromisesLink = fsp.link.bind(fsp);
const origLink = fs.link.bind(fs);
const origLinkSync = fs.linkSync.bind(fs);
const LINK_FALLBACK_CODES = new Set(["EACCES", "EPERM", "EXDEV", "ENOSYS", "ENOTSUP"]);

fsp.link = async function androidSafeLink(existingPath, newPath) {
  try {
    return await origPromisesLink(existingPath, newPath);
  } catch (err) {
    if (err && LINK_FALLBACK_CODES.has(err.code)) {
      await fsp.copyFile(existingPath, newPath, fs.constants.COPYFILE_EXCL);
      return;
    }
    throw err;
  }
};

fs.link = function androidSafeLinkCb(existingPath, newPath, callback) {
  origLink(existingPath, newPath, (err) => {
    if (err && LINK_FALLBACK_CODES.has(err.code)) {
      fs.copyFile(existingPath, newPath, fs.constants.COPYFILE_EXCL, callback);
      return;
    }
    if (typeof callback === "function") callback(err);
  });
};

fs.linkSync = function androidSafeLinkSync(existingPath, newPath) {
  try {
    return origLinkSync(existingPath, newPath);
  } catch (err) {
    if (err && LINK_FALLBACK_CODES.has(err.code)) {
      fs.copyFileSync(existingPath, newPath, fs.constants.COPYFILE_EXCL);
      return;
    }
    throw err;
  }
};

// 3. Isolate glibc LD_PRELOAD (liblse_compat.so) when spawning Bionic userspace tools
// and remap /bin/sh & /bin/bash to Android Bionic $SHELL ($RT/bin/bash)
if (process.platform !== "win32") {
  const sanitizeCmd = (cmd) => {
    if (typeof cmd !== "string") return cmd;
    const fallbackShell = process.env.SHELL || "/system/bin/sh";
    if (cmd === "/bin/sh" || cmd === "/usr/bin/sh") return fallbackShell;
    if (cmd === "/bin/bash" || cmd === "/usr/bin/bash") return fallbackShell;
    if (cmd === "/usr/bin/env" && process.env.PREFIX) {
      const pEnv = path.join(process.env.PREFIX, "bin/env");
      if (fs.existsSync(pEnv)) return pEnv;
    }
    return cmd;
  };

  const sanitizeSpawnOpts = (cmd, opts) => {
    if (!opts || typeof opts !== "object") {
      if (process.env.LD_PRELOAD && typeof cmd === "string" && !cmd.endsWith("node.elf")) {
        const cleanEnv = { ...process.env };
        delete cleanEnv.LD_PRELOAD;
        return { env: cleanEnv };
      }
      return opts;
    }
    const next = { ...opts };
    if (typeof next.shell === "string") {
      next.shell = sanitizeCmd(next.shell);
    } else if (next.shell === true && process.env.SHELL) {
      next.shell = process.env.SHELL;
    }
    const baseEnv = next.env || process.env;
    if (baseEnv && baseEnv.LD_PRELOAD && typeof cmd === "string" && !cmd.endsWith("node.elf")) {
      const cleanEnv = { ...baseEnv };
      delete cleanEnv.LD_PRELOAD;
      next.env = cleanEnv;
    }
    return next;
  };

  const origSpawn = childProcess.spawn;
  childProcess.spawn = function androidSafeSpawn(command, args, options) {
    const c = sanitizeCmd(command);
    if (Array.isArray(args)) {
      return origSpawn.call(this, c, args, sanitizeSpawnOpts(c, options));
    }
    return origSpawn.call(this, c, sanitizeSpawnOpts(c, args));
  };

  const origExecFile = childProcess.execFile;
  childProcess.execFile = function androidSafeExecFile(file, args, options, callback) {
    const f = sanitizeCmd(file);
    if (Array.isArray(args)) {
      if (typeof options === "function") {
        return origExecFile.call(this, f, args, sanitizeSpawnOpts(f, undefined), options);
      }
      return origExecFile.call(this, f, args, sanitizeSpawnOpts(f, options), callback);
    }
    if (typeof args === "function") {
      return origExecFile.call(this, f, [], sanitizeSpawnOpts(f, undefined), args);
    }
    return origExecFile.call(this, f, sanitizeSpawnOpts(f, args), options);
  };
}

try {
  syncBuiltinESMExports();
} catch {}
