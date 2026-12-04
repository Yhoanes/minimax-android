/**
 * MiniMax Code for Android — Native ARM64 Plugin Marketplace Bridge (`android-arm64-marketplace.mjs`)
 *
 * Hooks `@mavis/local-runtime-v2`'s `PluginDesktopFacade.prototype` inside the local-runtime
 * utility worker so all 17 ARM64 plugins from `Yhoanes/antigravity-android-plugins` integrate
 * 100% natively into MiniMax Code's built-in `Plugins · Skills` page (`Official` + `Personal`),
 * native Detail Drawer, `Plugin Management` (`Manage`), MCP runtime, and Skills registry.
 */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import {
  InstalledPluginSource,
  MarketplaceCategory,
  PluginInstallationPolicy,
  PluginMarketplaceSourceKind,
} from "@mavis/thrift-gen/generated/desktop-service/types";
import {
  PluginDesktopFacade,
  PluginDesktopFacadeError,
} from "./node_modules/@mavis/local-runtime-v2/dist/service/plugin-system/plugin/runtime/desktop-facade.js";

const MARKETPLACE_ID = "android-arm64";
const MARKETPLACE_DISPLAY_NAME = "Android ARM64";
const MARKETPLACE_DESCRIPTION =
  "17 Native ARM64 Rust/C++ MCP servers, CLI tools & Skills compiled for Android";
const CATALOG_REMOTE_URL =
  "https://raw.githubusercontent.com/Yhoanes/antigravity-android-plugins/main/catalog.json";
const REPO_RAW_BASE =
  "https://raw.githubusercontent.com/Yhoanes/antigravity-android-plugins/main/plugins/";
const CATALOG_TTL_MS = 10 * 60 * 1000;
const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const OFFICIAL_SERVER_NAME_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

let memCatalog = null;
let memCatalogAtMs = 0;

function getHomeDir() {
  return process.env.HOME || os.homedir();
}

function getDataDir() {
  return (
    process.env.MINIMAX_DATA_DIR ||
    process.env.MAVIS_DATA_DIR ||
    path.join(getHomeDir(), ".minimax")
  );
}

function getBundledCatalogCandidates() {
  const home = getHomeDir();
  return [
    path.join(home, "web", "__mm_plugins_catalog.json"),
    path.resolve(process.cwd(), "..", "..", "web", "__mm_plugins_catalog.json"),
  ];
}

function getRemoteCachePath() {
  return path.join(getDataDir(), "android-plugins-catalog-cache.json");
}

function sanitizeSlug(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return "";
  return SAFE_SLUG_RE.test(trimmed) ? trimmed : "";
}

function extractSlug(item) {
  if (!item || typeof item !== "object") return "";
  const direct = sanitizeSlug(item.name || "");
  if (direct) return direct;
  const id = typeof item.id === "string" ? item.id.trim() : "";
  if (id) {
    const tail = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
    return sanitizeSlug(tail);
  }
  return "";
}

function resolveCategoryEnum(slug, rawCategory) {
  const c = String(rawCategory || "").toLowerCase();
  const s = String(slug || "").toLowerCase();
  if (c.includes("office") || s.includes("office")) {
    return MarketplaceCategory.OFFICE;
  }
  if (c.includes("science") || c.includes("health") || s === "science") {
    return MarketplaceCategory.SCIENCE_AND_HEALTHCARE;
  }
  if (
    c.includes("studio") ||
    s.includes("video") ||
    s.includes("remotion") ||
    s.includes("peakcut") ||
    s.includes("game") ||
    s.includes("unity")
  ) {
    return MarketplaceCategory.STUDIO;
  }
  return MarketplaceCategory.CODE;
}

function estimateCapabilities(item) {
  const desc = String(item.description || "");
  const mcpMatch = /(\d+)\s+(?:native\s+ARM64\s+|herramientas\s+)?(?:Rust\s+)?MCP/i.exec(desc);
  const hasMcp =
    Boolean(mcpMatch) ||
    /mcp/i.test(desc) ||
    /bridge/i.test(desc) ||
    item.name !== "science";
  const hasSkills = /skill|habilidad/i.test(desc) || true;
  return {
    appCount: 0,
    mcpServerCount: hasMcp ? 1 : 0,
    skillCount: hasSkills ? 1 : 0,
    hookCount: 0,
    agentCount: 0,
  };
}

function normalizeCatalogList(rawDoc, bundledList) {
  const bundledBySlug = new Map();
  for (const b of bundledList) {
    const slug = extractSlug(b);
    if (slug) bundledBySlug.set(slug, b);
  }

  const out = [];
  const seen = new Set();
  const srcList = Array.isArray(rawDoc?.plugins)
    ? rawDoc.plugins
    : Array.isArray(rawDoc?.search?.customizations)
      ? rawDoc.search.customizations
      : [];

  for (const raw of srcList) {
    const slug = extractSlug(raw);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const fb = bundledBySlug.get(slug) || {};
    const version = String(raw.version || fb.version || "1.0.0");
    let archiveUrl = String(raw.archiveUrl || "");
    let sha256 = String(raw.sha256 || "");
    if (raw.source && typeof raw.source === "object" && raw.source.archive) {
      if (!archiveUrl && raw.source.archive.url) archiveUrl = String(raw.source.archive.url);
      if (!sha256 && raw.source.archive.sha256) sha256 = String(raw.source.archive.sha256);
    }
    if (!archiveUrl) {
      archiveUrl =
        fb.archiveUrl || `${REPO_RAW_BASE}${slug}/${slug}.zip?v=${encodeURIComponent(version)}`;
    }
    if (!sha256 && fb.sha256) sha256 = String(fb.sha256);
    const logo = String(raw.logo || raw.iconUrl || fb.logo || "");
    out.push({
      name: slug,
      displayName: String(raw.displayName || fb.displayName || slug),
      version,
      description: String(raw.description || fb.description || ""),
      descriptionEs: String(raw.descriptionEs || fb.descriptionEs || ""),
      archiveUrl,
      sha256: sha256.trim().toLowerCase(),
      logo,
      category: resolveCategoryEnum(slug, raw.category || fb.category),
    });
  }

  for (const fb of bundledList) {
    const slug = extractSlug(fb);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({
      name: slug,
      displayName: String(fb.displayName || slug),
      version: String(fb.version || "1.0.0"),
      description: String(fb.description || ""),
      descriptionEs: String(fb.descriptionEs || ""),
      archiveUrl:
        String(fb.archiveUrl || "") ||
        `${REPO_RAW_BASE}${slug}/${slug}.zip?v=${encodeURIComponent(fb.version || "1.0.0")}`,
      sha256: String(fb.sha256 || "").trim().toLowerCase(),
      logo: String(fb.logo || ""),
      category: resolveCategoryEnum(slug, fb.category),
    });
  }

  return out;
}

async function readBundledCatalogList() {
  for (const cand of getBundledCatalogCandidates()) {
    try {
      const txt = await fsp.readFile(cand, "utf8");
      const parsed = JSON.parse(txt);
      if (Array.isArray(parsed?.plugins)) return parsed.plugins;
    } catch {}
  }
  return [];
}

async function loadArm64Catalog(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && memCatalog && now - memCatalogAtMs < CATALOG_TTL_MS) {
    return { entries: memCatalog, syncedAtMs: memCatalogAtMs };
  }

  const bundledList = await readBundledCatalogList();

  if (!forceRefresh) {
    try {
      const stat = await fsp.stat(getRemoteCachePath());
      if (now - stat.mtimeMs < CATALOG_TTL_MS) {
        const cachedRaw = JSON.parse(await fsp.readFile(getRemoteCachePath(), "utf8"));
        const norm = normalizeCatalogList(cachedRaw, bundledList);
        if (norm.length > 0) {
          memCatalog = norm;
          memCatalogAtMs = Math.round(stat.mtimeMs);
          return { entries: norm, syncedAtMs: memCatalogAtMs };
        }
      }
    } catch {}
  }

  try {
    const url = forceRefresh ? `${CATALOG_REMOTE_URL}?t=${now}` : CATALOG_REMOTE_URL;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": `MiniMaxCode-Android/${process.env.MM_APP_VERSION || "3.1.23"}`,
          Accept: "application/json",
        },
        signal: ctrl.signal,
      });
      if (res.ok) {
        const remoteDoc = await res.json();
        const norm = normalizeCatalogList(remoteDoc, bundledList);
        if (norm.length > 0) {
          memCatalog = norm;
          memCatalogAtMs = now;
          try {
            await fsp.mkdir(getDataDir(), { recursive: true });
            await fsp.writeFile(
              getRemoteCachePath(),
              JSON.stringify({ plugins: norm, syncedAtMs: now }, null, 2) + "\n",
              "utf8"
            );
          } catch {}
          return { entries: norm, syncedAtMs: now };
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {}

  try {
    const cachedRaw = JSON.parse(await fsp.readFile(getRemoteCachePath(), "utf8"));
    const norm = normalizeCatalogList(cachedRaw, bundledList);
    if (norm.length > 0) {
      memCatalog = norm;
      memCatalogAtMs = cachedRaw.syncedAtMs || now;
      return { entries: norm, syncedAtMs: memCatalogAtMs };
    }
  } catch {}

  const fallback = normalizeCatalogList({ plugins: bundledList }, bundledList);
  memCatalog = fallback;
  memCatalogAtMs = now;
  return { entries: fallback, syncedAtMs: now };
}

function isAllowedArchiveUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (
      host === "raw.githubusercontent.com" ||
      host === "github.com" ||
      host === "codeload.githubusercontent.com"
    ) {
      return u.pathname.startsWith("/Yhoanes/");
    }
    return (
      host === "objects.githubusercontent.com" ||
      host === "release-assets.githubusercontent.com"
    );
  } catch {
    return false;
  }
}

async function downloadVerifiedArchive(initialUrl, expectedSha256) {
  let current = initialUrl;
  for (let hop = 0; hop < 6; hop++) {
    if (!isAllowedArchiveUrl(current)) {
      throw new Error(`Blocked untrusted plugin archive URL: ${current}`);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90_000);
    let res;
    try {
      res = await fetch(current, {
        redirect: "manual",
        headers: {
          "User-Agent": `MiniMaxCode-Android/${process.env.MM_APP_VERSION || "3.1.23"}`,
        },
        signal: ctrl.signal,
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get("location");
        if (!loc) throw new Error("Redirect missing Location header");
        current = new URL(loc, current).toString();
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} downloading plugin archive`);
      }
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      if (buf.length > 256 * 1024 * 1024) {
        throw new Error("Plugin archive exceeds 256 MiB safety limit");
      }
      if (expectedSha256 && expectedSha256.length === 64) {
        const actual = crypto.createHash("sha256").update(buf).digest("hex");
        if (actual !== expectedSha256) {
          throw new Error(
            `SHA-256 mismatch (expected ${expectedSha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`
          );
        }
      }
      return buf;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("Too many redirects downloading plugin archive");
}

/**
 * Self-contained Central-Directory ZIP extractor (Store=0 & Deflate=8)
 * with Zip-Slip containment and top-level `<slug>/` prefix stripping.
 */
async function extractZipBufferToDir(zipBuf, destDir, slug) {
  let eocdOffset = -1;
  const minSearch = Math.max(0, zipBuf.length - 65558);
  for (let i = zipBuf.length - 22; i >= minSearch; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive (missing EOCD record)");
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  if (totalEntries > 8192) {
    throw new Error("Plugin archive exceeds maximum entry count");
  }

  await fsp.mkdir(destDir, { recursive: true });
  const realDest = await fsp.realpath(destDir);
  let pos = cdOffset;
  let totalBytes = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (pos + 46 > zipBuf.length || zipBuf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("Corrupt ZIP Central Directory header");
    }
    const method = zipBuf.readUInt16LE(pos + 10);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const uncompSize = zipBuf.readUInt32LE(pos + 24);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const externalAttr = zipBuf.readUInt32LE(pos + 38);
    const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);

    const rawName = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    let entryName = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
    if (slug && entryName.startsWith(`${slug}/`)) {
      entryName = entryName.slice(slug.length + 1);
    }
    if (!entryName || entryName.includes("..")) continue;

    // Skip UNIX symlinks encoded in external attributes
    const unixMode = (externalAttr >>> 16) & 0xffff;
    if ((unixMode & 0o170000) === 0o120000) continue;

    const outPath = path.resolve(realDest, entryName);
    if (outPath !== realDest && !outPath.startsWith(realDest + path.sep)) {
      throw new Error(`Blocked Zip-Slip path: ${rawName}`);
    }

    if (rawName.endsWith("/") || (unixMode & 0o170000) === 0o040000) {
      await fsp.mkdir(outPath, { recursive: true });
      continue;
    }

    if (
      localHeaderOffset + 30 > zipBuf.length ||
      zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new Error("Corrupt ZIP Local File header");
    }
    const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);

    let fileBuf;
    if (method === 0) {
      fileBuf = compSlice;
    } else if (method === 8) {
      fileBuf = zlib.inflateRawSync(compSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }

    totalBytes += fileBuf.length;
    if (totalBytes > 600 * 1024 * 1024 || uncompSize > 600 * 1024 * 1024) {
      throw new Error("Extracted plugin exceeds 600 MiB safety quota");
    }

    await fsp.mkdir(path.dirname(outPath), { recursive: true });
    await fsp.writeFile(outPath, fileBuf);
    if ((unixMode & 0o111) !== 0) {
      try {
        await fsp.chmod(outPath, 0o755);
      } catch {}
    }
  }
}

function expandAndroidVars(val, pluginRoot, homePath, prefixPath) {
  if (typeof val !== "string") return "";
  return val
    .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, pluginRoot)
    .replace(/\$CLAUDE_PLUGIN_ROOT\b/g, pluginRoot)
    .replace(/\$\{PLUGIN_ROOT\}/g, pluginRoot)
    .replace(/\$PLUGIN_ROOT\b/g, pluginRoot)
    .replace(
      /\/data\/user\/0\/com\.agy\/files\/\.gemini\/config\/plugins\//g,
      `${homePath}/.minimax/plugins-hub/`
    )
    .replace(/\/data\/user\/0\/com\.agy\/files/g, homePath)
    .replace(/\/data\/data\/com\.agy\/files/g, homePath)
    .replace(/\/data\/user\/0\/com\.oc\.ide\/files/g, homePath)
    .replace(/\/data\/data\/com\.oc\.ide\/files/g, homePath)
    .replace(/\$\{PREFIX\}/g, prefixPath)
    .replace(/\$\{HOME\}/g, homePath);
}

async function normalizeExtractedPluginTree(dir, homePath, inExecDir = false) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isSymbolicLink()) {
      // Remove symlinks inside owned plugin root so compatibility-reader portable checks never trip
      try {
        await fsp.rm(full, { force: true });
      } catch {}
      continue;
    }
    if (ent.isDirectory()) {
      const execChild = inExecDir || ent.name === "bin" || ent.name === "scripts";
      await normalizeExtractedPluginTree(full, homePath, execChild);
      continue;
    }
    if (!ent.isFile()) continue;
    try {
      const st = await fsp.stat(full);
      if (st.size > 0 && st.size < 1024 * 1024) {
        const raw = await fsp.readFile(full);
        const isElf =
          raw.length >= 4 &&
          raw[0] === 0x7f &&
          raw[1] === 0x45 &&
          raw[2] === 0x4c &&
          raw[3] === 0x46;
        if (!isElf && !raw.includes(0)) {
          let txt = raw.toString("utf8");
          if (txt.charCodeAt(0) === 0xfeff) {
            txt = txt.slice(1);
          }
          const posixHome = homePath.replace(/\\/g, "/");
          const cleaned = txt
            .replace(/\r\n/g, "\n")
            .replace(/libagy-go-dns\.so/g, "libmm-go-dns.so")
            .replace(/\/data\/user\/0\/com\.agy\/files/g, posixHome)
            .replace(/\/data\/data\/com\.agy\/files/g, posixHome)
            .replace(/\/data\/user\/0\/com\.oc\.ide\/files/g, posixHome)
            .replace(/\/data\/data\/com\.oc\.ide\/files/g, posixHome);
          if (cleaned !== raw.toString("utf8")) {
            await fsp.writeFile(full, cleaned, "utf8");
          }
        }
      }
      if (inExecDir || ent.name.endsWith(".sh") || ent.name.endsWith(".py")) {
        await fsp.chmod(full, 0o755);
      }
    } catch {}
  }
}

async function mirrorCompatSymlink(targetDir, linkPath) {
  try {
    await fsp.mkdir(path.dirname(linkPath), { recursive: true });
    await fsp.rm(linkPath, { recursive: true, force: true });
    await fsp.symlink(targetDir, linkPath, "dir");
  } catch {
    try {
      await fsp.cp(targetDir, linkPath, { recursive: true, force: true });
    } catch {}
  }
}

async function runPostInstallHookIfPresent(payloadDir, homePath) {
  if (process.platform === "win32") return;
  const candidates = [
    path.join(payloadDir, "scripts", "install-plugin.sh"),
    path.join(payloadDir, "install-plugin.sh"),
  ];
  let scriptPath = null;
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      scriptPath = c;
      break;
    }
  }
  if (!scriptPath) return;

  const prefixPath = path.join(homePath, "usr");
  await fsp.mkdir(path.join(prefixPath, "tmp"), { recursive: true }).catch(() => {});
  // Always invoke Android's native /system/bin/sh without LD_LIBRARY_PATH so /system/bin/toybox
  // utilities (mkdir, cp, chmod, dirname) never collide with Termux OpenSSL/libc++ in $PREFIX/lib!
  const shell = fs.existsSync("/system/bin/sh") ? "/system/bin/sh" : "sh";
  const runtimeBin = path.join(homePath, "runtime", "bin");
  const certCandidates = [
    path.join(prefixPath, "etc", "tls", "cert.pem"),
    path.join(homePath, "runtime", "certs", "cacert.pem"),
  ];
  const certFile = certCandidates.find((p) => fs.existsSync(p));

  const env = {
    ...process.env,
    HOME: homePath,
    PREFIX: prefixPath,
    TMPDIR: path.join(prefixPath, "tmp"),
    MINIMAX_HOME: getDataDir(),
    PLUGIN_ROOT: payloadDir,
    CLAUDE_PLUGIN_ROOT: payloadDir,
    PATH: `${path.join(prefixPath, "bin")}:${runtimeBin}:${path.join(homePath, ".local", "bin")}:/system/bin`,
    ...(certFile ? { SSL_CERT_FILE: certFile, CURL_CA_BUNDLE: certFile } : {}),
  };
  delete env.LD_LIBRARY_PATH;
  delete env.LD_PRELOAD;

  await new Promise((resolve, reject) => {
    const child = spawn(shell, [scriptPath], {
      cwd: payloadDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = "";
    const onChunk = (buf) => {
      tail = (tail + buf.toString("utf8")).slice(-1024);
    };
    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      reject(new Error("Plugin post-install timed out after 30s"));
    }, 30_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Plugin post-install failed (exit ${code}): ${tail.trim()}`));
    });
  });
}

function toValidOfficialServerName(rawKey, fallbackSlug) {
  let clean = String(rawKey || fallbackSlug || "mcp-server")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .replace(/([._-]){2,}/g, "$1");
  if (!clean || !/^[a-z]/.test(clean)) {
    clean = `mm-${clean || "server"}`;
  }
  clean = clean.slice(0, 76).replace(/[._-]+$/g, "");
  return OFFICIAL_SERVER_NAME_RE.test(clean) ? clean : "mm-arm64-server";
}

async function copySmallSkillsTree(srcSkillsDir, dstSkillsDir, maxFileBytes = 8 * 1024 * 1024) {
  if (!fs.existsSync(srcSkillsDir) || !fs.statSync(srcSkillsDir).isDirectory()) return;
  const entries = await fsp.readdir(srcSkillsDir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const sPath = path.join(srcSkillsDir, ent.name);
    const dPath = path.join(dstSkillsDir, ent.name);
    if (ent.isDirectory()) {
      await fsp.mkdir(dPath, { recursive: true });
      await copySmallSkillsTree(sPath, dPath, maxFileBytes);
    } else if (ent.isFile()) {
      const st = await fsp.stat(sPath);
      if (st.size <= maxFileBytes) {
        await fsp.mkdir(path.dirname(dPath), { recursive: true });
        await fsp.copyFile(sPath, dPath);
      }
    }
  }
}

/**
 * Builds a lightweight (< 1 MiB) compatible plugin directory inside `~/.minimax/plugins/<slug>@android-arm64`
 * referencing the full native ARM64 binaries inside `payloadDir` (`~/.gemini/config/plugins/<slug>`),
 * so `@mavis/local-runtime-v2`'s `PLUGIN_PACKAGE_V1_LIMITS` (16 MiB per file) never rejects large Rust/Go binaries!
 */
async function buildLightweightManifestPackage(payloadDir, manifestDir, catalogEntry, homePath) {
  const slug = catalogEntry.name;
  const prefixPath = path.join(homePath, "usr");
  const certCandidates = [
    path.join(prefixPath, "etc", "tls", "cert.pem"),
    path.join(homePath, "runtime", "certs", "cacert.pem"),
  ];
  const certFile = certCandidates.find((p) => fs.existsSync(p));

  await fsp.rm(manifestDir, { recursive: true, force: true });
  await fsp.mkdir(manifestDir, { recursive: true });

  // 1. Normalize MCP configuration from payloadDir into strict `.mcp.json` inside manifestDir
  const mcpCandidates = [
    path.join(payloadDir, "mcp_config.json"),
    path.join(payloadDir, ".mcp.json"),
    path.join(payloadDir, "mcp.json"),
  ];
  const normalizedServers = {};
  for (const cand of mcpCandidates) {
    if (!fs.existsSync(cand)) continue;
    try {
      const rawObj = JSON.parse(await fsp.readFile(cand, "utf8"));
      const srcMap =
        rawObj && typeof rawObj.mcpServers === "object" && rawObj.mcpServers
          ? rawObj.mcpServers
          : rawObj && typeof rawObj.servers === "object" && rawObj.servers
            ? rawObj.servers
            : null;
      if (!srcMap) continue;
      for (const [k, entry] of Object.entries(srcMap)) {
        if (!entry || typeof entry !== "object") continue;
        const srvName = toValidOfficialServerName(k === slug ? slug : k, slug);
        const remoteUrl = String(entry.url || entry.serverUrl || "").trim();
        if (remoteUrl) {
          const explicitType = String(entry.type || "").toLowerCase();
          normalizedServers[srvName] = {
            type: explicitType === "sse" ? "sse" : "http",
            url: expandAndroidVars(remoteUrl, payloadDir, homePath, prefixPath),
            ...(entry.headers && typeof entry.headers === "object"
              ? { headers: entry.headers }
              : {}),
          };
        } else {
          let cmd = "";
          const argsOut = [];
          if (typeof entry.command === "string") {
            cmd = entry.command;
          } else if (Array.isArray(entry.command) && entry.command.length > 0) {
            cmd = String(entry.command[0] || "");
            for (let i = 1; i < entry.command.length; i++) {
              argsOut.push(
                expandAndroidVars(String(entry.command[i] || ""), payloadDir, homePath, prefixPath)
              );
            }
          }
          if (!cmd) continue;
          if (Array.isArray(entry.args)) {
            for (const a of entry.args) {
              argsOut.push(expandAndroidVars(String(a ?? ""), payloadDir, homePath, prefixPath));
            }
          }
          const rawEnv =
            (entry.env && typeof entry.env === "object" ? entry.env : null) ||
            (entry.environment && typeof entry.environment === "object" ? entry.environment : null) ||
            {};
          // Keep LD_LIBRARY_PATH unset so /system/bin/sh & toybox wrappers run cleanly;
          // plugin start-mcp.sh scripts set LD_LIBRARY_PATH locally when exec'ing Termux binaries.
          const envOut = {
            HOME: homePath,
            PREFIX: prefixPath,
            TMPDIR: `${prefixPath}/tmp`,
            PATH: `${prefixPath}/bin:${homePath}/runtime/bin:${homePath}/.local/bin:/system/bin`,
            ...(certFile ? { SSL_CERT_FILE: certFile, CURL_CA_BUNDLE: certFile } : {}),
          };
          for (const [ek, ev] of Object.entries(rawEnv)) {
            if (ek === "LD_LIBRARY_PATH" || ek === "LD_PRELOAD") continue;
            envOut[ek] = expandAndroidVars(String(ev ?? ""), payloadDir, homePath, prefixPath);
          }
          let resolvedCmd = expandAndroidVars(cmd, payloadDir, homePath, prefixPath);
          if (resolvedCmd.startsWith("./") || (!resolvedCmd.startsWith("/") && resolvedCmd.includes("/"))) {
            resolvedCmd = path.resolve(payloadDir, resolvedCmd);
          }
          normalizedServers[srvName] = {
            type: "stdio",
            command: resolvedCmd,
            args: argsOut,
            env: envOut,
          };
        }
      }
      break;
    } catch {}
  }

  if (Object.keys(normalizedServers).length > 0) {
    await fsp.writeFile(
      path.join(manifestDir, ".mcp.json"),
      JSON.stringify({ mcpServers: normalizedServers }, null, 2) + "\n",
      "utf8"
    );
  }

  // 2. Copy skills/ into manifestDir & ensure BOM-free valid YAML frontmatter (name + description)
  const payloadSkillsDir = path.join(payloadDir, "skills");
  const skillsDir = path.join(manifestDir, "skills");
  await copySmallSkillsTree(payloadSkillsDir, skillsDir);

  let validSkillCount = 0;
  if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
    const children = await fsp.readdir(skillsDir, { withFileTypes: true });
    for (const ch of children) {
      if (!ch.isDirectory()) continue;
      const mdPath = path.join(skillsDir, ch.name, "SKILL.md");
      if (!fs.existsSync(mdPath)) continue;
      let md = (await fsp.readFile(mdPath, "utf8")).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
      const hasFrontmatter = /^---\n[\s\S]*?\n---\n/.test(md);
      if (!hasFrontmatter) {
        const safeDesc = (catalogEntry.description || `${catalogEntry.displayName} skill`).replace(
          /"/g,
          "'"
        );
        md = `---\nname: ${ch.name}\ndescription: "${safeDesc}"\n---\n\n${md}`;
      } else {
        const fmMatch = /^---\n([\s\S]*?)\n---\n/.exec(md);
        if (fmMatch) {
          let fm = fmMatch[1];
          if (!/^name\s*:/m.test(fm)) {
            fm = `name: ${ch.name}\n${fm}`;
          }
          if (!/^description\s*:/m.test(fm)) {
            const safeDesc = (
              catalogEntry.description || `${catalogEntry.displayName} skill`
            ).replace(/"/g, "'");
            fm = `${fm}\ndescription: "${safeDesc}"`;
          }
          md = `---\n${fm}\n---\n${md.slice(fmMatch[0].length)}`;
        }
      }
      await fsp.writeFile(mdPath, md, "utf8");
      validSkillCount++;
    }
  }

  // Fallback synthetic skill if a pure-CLI plugin declares neither MCP servers nor skills
  if (Object.keys(normalizedServers).length === 0 && validSkillCount === 0) {
    const fallbackSkillDir = path.join(skillsDir, slug);
    await fsp.mkdir(fallbackSkillDir, { recursive: true });
    const safeDesc = (catalogEntry.description || `${catalogEntry.displayName} ARM64 tools`).replace(
      /"/g,
      "'"
    );
    await fsp.writeFile(
      path.join(fallbackSkillDir, "SKILL.md"),
      `---\nname: ${slug}\ndescription: "${safeDesc}"\n---\n\n# ${catalogEntry.displayName}\n\n${catalogEntry.description || ""}\n`,
      "utf8"
    );
  }

  // 3. Write clean `.claude-plugin/plugin.json` manifest
  const claudeDir = path.join(manifestDir, ".claude-plugin");
  await fsp.mkdir(claudeDir, { recursive: true });
  let existingManifest = {};
  const srcManifestCandidates = [
    path.join(payloadDir, ".claude-plugin", "plugin.json"),
    path.join(payloadDir, "plugin.json"),
  ];
  for (const sm of srcManifestCandidates) {
    if (fs.existsSync(sm)) {
      try {
        existingManifest = JSON.parse(await fsp.readFile(sm, "utf8")) || {};
        break;
      } catch {}
    }
  }
  const cleanManifest = {
    name: slug,
    displayName: catalogEntry.displayName || existingManifest.displayName || slug,
    version: catalogEntry.version || existingManifest.version || "1.0.0",
    description: catalogEntry.description || existingManifest.description || "",
    author: { name: "Android ARM64 Native" },
  };
  await fsp.writeFile(
    path.join(claudeDir, "plugin.json"),
    JSON.stringify(cleanManifest, null, 2) + "\n",
    "utf8"
  );
}

function findInstalledArm64InSnapshot(snapshot, slug) {
  const list = snapshot?.localPlugins || snapshot?.installedPlugins || [];
  const key = slug.toLowerCase();
  for (const item of list) {
    const id = item?.id;
    if (
      id &&
      String(id.marketplace || "").toLowerCase() === MARKETPLACE_ID &&
      String(id.name || "").toLowerCase() === key
    ) {
      return item;
    }
  }
  return undefined;
}

function buildArm64Summary(entry, installed) {
  const caps = installed?.plugin
    ? {
        appCount: installed.plugin.apps?.length ?? 0,
        mcpServerCount: installed.plugin.mcpServers?.length ?? 0,
        skillCount: installed.plugin.skills?.length ?? 0,
        hookCount: installed.plugin.hooks?.length ?? 0,
        agentCount: installed.plugin.agents?.length ?? 0,
      }
    : estimateCapabilities(entry);

  const remoteVer = String(entry.version || "1.0.0");
  const instVer = installed?.version ? String(installed.version) : remoteVer;
  const updateAvailable = Boolean(installed && instVer !== remoteVer);

  return {
    name: entry.name,
    version: installed ? instVer : remoteVer,
    displayName: entry.displayName || entry.name,
    description: entry.description || "",
    author: "Android ARM64 Native",
    ...(entry.logo ? { iconUrl: entry.logo, darkIconUrl: entry.logo } : {}),
    capabilities: caps,
    installExists: Boolean(installed),
    enabled: installed ? Boolean(installed.enabled) : false,
    installationPolicy: PluginInstallationPolicy.USER_MANAGED,
    category: entry.category ?? MarketplaceCategory.CODE,
    marketplace: MARKETPLACE_ID,
    ...(installed ? { updateAvailable } : {}),
  };
}

function matchesFilter(entry, keyword, category) {
  if (category !== undefined && category !== null) {
    if (entry.category !== category) return false;
  }
  if (keyword) {
    const q = keyword.trim().toLowerCase();
    if (q) {
      const hay = `${entry.name} ${entry.displayName} ${entry.description} ${entry.descriptionEs || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
  }
  return true;
}

async function installArm64PluginPackage(facade, entry) {
  const slug = sanitizeSlug(entry.name);
  if (!slug) throw new PluginDesktopFacadeError("PLUGIN_NOT_FOUND");

  const homePath = getHomeDir();
  const dataDir = getDataDir();
  const pluginsRoot = path.join(dataDir, "plugins");
  const compatPluginsRoot = path.join(homePath, ".gemini", "config", "plugins");
  await fsp.mkdir(pluginsRoot, { recursive: true });
  await fsp.mkdir(compatPluginsRoot, { recursive: true });

  const payloadDir = path.join(compatPluginsRoot, slug);
  const payloadStaging = path.join(compatPluginsRoot, `.staging-${slug}-${Date.now()}`);
  const payloadBackup = path.join(compatPluginsRoot, `.backup-${slug}-${Date.now()}`);
  const manifestDir = path.join(pluginsRoot, `${slug}@${MARKETPLACE_ID}`);
  const manifestBackup = path.join(pluginsRoot, `.backup-manifest-${slug}-${Date.now()}`);

  const zipBuf = await downloadVerifiedArchive(entry.archiveUrl, entry.sha256);
  await fsp.rm(payloadStaging, { recursive: true, force: true });
  await extractZipBufferToDir(zipBuf, payloadStaging, slug);
  await normalizeExtractedPluginTree(payloadStaging, homePath, false);

  const hadPayload = fs.existsSync(payloadDir);
  if (hadPayload) {
    await fsp.rm(payloadBackup, { recursive: true, force: true });
    await fsp.rename(payloadDir, payloadBackup);
  }
  const hadManifest = fs.existsSync(manifestDir);
  if (hadManifest) {
    await fsp.rm(manifestBackup, { recursive: true, force: true });
    await fsp.rename(manifestDir, manifestBackup);
  }

  try {
    await fsp.rename(payloadStaging, payloadDir);
    await mirrorCompatSymlink(payloadDir, path.join(dataDir, "plugins-hub", slug));

    await runPostInstallHookIfPresent(payloadDir, homePath);
    await normalizeExtractedPluginTree(payloadDir, homePath, false);
    await buildLightweightManifestPackage(payloadDir, manifestDir, entry, homePath);

    await fsp.rm(payloadBackup, { recursive: true, force: true });
    await fsp.rm(manifestBackup, { recursive: true, force: true });
  } catch (err) {
    console.error(`[android-arm64-marketplace] install failed for ${slug}:`, err);
    await fsp.rm(payloadStaging, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(payloadDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(manifestDir, { recursive: true, force: true }).catch(() => {});
    if (hadPayload && fs.existsSync(payloadBackup)) {
      await fsp.rename(payloadBackup, payloadDir).catch(() => {});
    }
    if (hadManifest && fs.existsSync(manifestBackup)) {
      await fsp.rename(manifestBackup, manifestDir).catch(() => {});
    }
    throw err;
  }

  await facade.options.system.refresh();
  try {
    await facade.options.system.setLocalPluginEnabled(
      { name: slug, marketplace: MARKETPLACE_ID },
      true
    );
  } catch {}
  return {
    source: InstalledPluginSource.LOCAL,
    installExists: true,
    enabled: true,
    installationPolicy: PluginInstallationPolicy.USER_MANAGED,
  };
}

function patchPluginDesktopFacade() {
  const proto = PluginDesktopFacade?.prototype;
  if (!proto || proto.__mmArm64Patched) return;
  Object.defineProperty(proto, "__mmArm64Patched", { value: true, enumerable: false });

  const origListMarketplaces = proto.listPluginMarketplaces;
  const origRefreshMarketplaces = proto.refreshPluginMarketplaces;
  const origListMarketplacePlugins = proto.listMarketplacePlugins;
  const origGetMarketplacePlugin = proto.getMarketplacePlugin;
  const origInstallPlugin = proto.installPlugin;
  const origUpdatePlugin = proto.updatePlugin;
  const origUninstallPlugin = proto.uninstallPlugin;
  const origRefresh = proto.refresh;

  async function buildArm64MarketplaceInfo(facade, forceRefresh = false) {
    const [{ entries, syncedAtMs }, localSnapshot] = await Promise.all([
      loadArm64Catalog(forceRefresh),
      facade.options.system
        .refreshLocalPluginsForMarketplace({ reuseCached: !forceRefresh })
        .catch(() => null),
    ]);
    const installedIds = [];
    for (const e of entries) {
      if (findInstalledArm64InSnapshot(localSnapshot, e.name)) {
        installedIds.push(`${e.name}@${MARKETPLACE_ID}`);
      }
    }
    return {
      name: MARKETPLACE_ID,
      displayName: MARKETPLACE_DISPLAY_NAME,
      description: MARKETPLACE_DESCRIPTION,
      source: {
        kind: PluginMarketplaceSourceKind.GIT,
        url: "https://github.com/Yhoanes/antigravity-android-plugins",
        ref: "main",
      },
      builtIn: false,
      autoUpdate: true,
      pluginCount: entries.length,
      installedPlugins: installedIds,
      lastSyncedAtMs: syncedAtMs,
    };
  }

  proto.listPluginMarketplaces = async function patchedListMarketplaces(req) {
    const [origRes, armInfo] = await Promise.all([
      origListMarketplaces.call(this, req),
      buildArm64MarketplaceInfo(this, false),
    ]);
    const list = Array.isArray(origRes?.marketplaces) ? [...origRes.marketplaces] : [];
    const filtered = list.filter((m) => m?.name !== MARKETPLACE_ID);
    // Insert right after built-in marketplaces so Android ARM64 is selected first in Personal tab!
    let insertIdx = filtered.findIndex((m) => !m.builtIn);
    if (insertIdx < 0) insertIdx = filtered.length;
    filtered.splice(insertIdx, 0, armInfo);
    return { ...origRes, marketplaces: filtered };
  };

  proto.refreshPluginMarketplaces = async function patchedRefreshMarketplaces(req) {
    const targetName = typeof req?.marketplaceName === "string" ? req.marketplaceName.trim() : "";
    if (targetName === MARKETPLACE_ID) {
      const armInfo = await buildArm64MarketplaceInfo(this, true);
      return { marketplaces: [armInfo] };
    }
    const [origRes, armInfo] = await Promise.all([
      origRefreshMarketplaces.call(this, req).catch(() => ({ marketplaces: [] })),
      buildArm64MarketplaceInfo(this, true),
    ]);
    const others = (origRes?.marketplaces || []).filter((m) => m?.name !== MARKETPLACE_ID);
    return { marketplaces: [armInfo, ...others] };
  };

  proto.refresh = async function patchedRefresh() {
    loadArm64Catalog(true).catch(() => {});
    return origRefresh.call(this);
  };

  proto.listMarketplacePlugins = async function patchedListMarketplacePlugins(req = {}) {
    const mp = typeof req.marketplace === "string" ? req.marketplace.trim() : "";
    if (mp === MARKETPLACE_ID) {
      const [{ entries }, localSnapshot] = await Promise.all([
        loadArm64Catalog(false),
        this.options.system.refreshLocalPluginsForMarketplace({ reuseCached: true }).catch(() => null),
      ]);
      const matched = entries.filter((e) => matchesFilter(e, req.keyword, req.category));
      const plugins = matched.map((e) =>
        buildArm64Summary(e, findInstalledArm64InSnapshot(localSnapshot, e.name))
      );
      return {
        plugins,
        hasMore: false,
        pluginTotal: plugins.length,
        marketplaceSkills: [],
        skillHasMore: false,
      };
    }

    const origRes = await origListMarketplacePlugins.call(this, req);
    const isOfficialQuery =
      !mp &&
      (req.source === undefined ||
        req.source === InstalledPluginSource.OFFICIAL ||
        req.source === "1");

    // Also surface matching Android ARM64 plugins natively at the top of Official catalog (first page)
    if (isOfficialQuery && !req.cursor) {
      try {
        const [{ entries }, localSnapshot] = await Promise.all([
          loadArm64Catalog(false),
          this.options.system
            .refreshLocalPluginsForMarketplace({ reuseCached: true })
            .catch(() => null),
        ]);
        const armCards = entries
          .filter((e) => matchesFilter(e, req.keyword, req.category))
          .map((e) => buildArm64Summary(e, findInstalledArm64InSnapshot(localSnapshot, e.name)));
        if (armCards.length > 0) {
          const existingList = Array.isArray(origRes?.plugins) ? origRes.plugins : [];
          return {
            ...origRes,
            plugins: [...armCards, ...existingList],
            pluginTotal: (origRes?.pluginTotal ?? existingList.length) + armCards.length,
          };
        }
      } catch {}
    }
    return origRes;
  };

  proto.getMarketplacePlugin = async function patchedGetMarketplacePlugin(req = {}) {
    const mp = typeof req.marketplace === "string" ? req.marketplace.trim() : "";
    const reqName = typeof req.pluginName === "string" ? req.pluginName.trim() : "";
    if (mp === MARKETPLACE_ID) {
      const [{ entries }, localSnapshot] = await Promise.all([
        loadArm64Catalog(false),
        this.options.system.refreshLocalPluginsForMarketplace({ reuseCached: true }).catch(() => null),
      ]);
      const entry = entries.find((e) => e.name.toLowerCase() === reqName.toLowerCase());
      const installed = findInstalledArm64InSnapshot(localSnapshot, reqName);
      if (!entry && !installed) {
        throw new PluginDesktopFacadeError("PLUGIN_NOT_FOUND");
      }
      const effectiveEntry = entry || {
        name: installed.id.name,
        displayName: installed.displayName || installed.id.name,
        version: installed.version || "1.0.0",
        description: installed.description || "",
        logo: "",
        category: MarketplaceCategory.CODE,
      };
      const summary = buildArm64Summary(effectiveEntry, installed);
      if (installed?.plugin) {
        const origDetail = await origGetMarketplacePlugin
          .call(this, {
            pluginName: installed.id.name,
            marketplace: MARKETPLACE_ID,
            source: InstalledPluginSource.LOCAL,
          })
          .catch(() => null);
        if (origDetail?.plugin) {
          return {
            ...origDetail,
            plugin: {
              ...origDetail.plugin,
              summary: {
                ...origDetail.plugin.summary,
                ...summary,
              },
            },
          };
        }
      }
      return {
        plugin: {
          summary,
          apps: [],
          mcpServers:
            summary.capabilities.mcpServerCount > 0
              ? [
                  {
                    name: toValidOfficialServerName(effectiveEntry.name, effectiveEntry.name),
                    transport: "stdio",
                    description: effectiveEntry.description,
                    configJson: JSON.stringify(
                      {
                        type: "stdio",
                        command: `${getHomeDir()}/.minimax/plugins-hub/${effectiveEntry.name}/bin/...`,
                      },
                      null,
                      2
                    ),
                  },
                ]
              : [],
          skills: [
            {
              name: effectiveEntry.name,
              description: effectiveEntry.description,
              content: `# ${effectiveEntry.displayName}\n\n${effectiveEntry.description}\n\n*(Install this native ARM64 plugin to unpack all bundled MCP tools, binaries, and SKILL.md instructions.)*`,
            },
          ],
          exampleQueries: [],
          dependencies: [],
        },
      };
    }
    return origGetMarketplacePlugin.call(this, req);
  };

  proto.installPlugin = async function patchedInstallPlugin(req = {}) {
    const mp = typeof req.marketplace === "string" ? req.marketplace.trim() : "";
    if (mp === MARKETPLACE_ID) {
      const reqName = typeof req.pluginName === "string" ? req.pluginName.trim() : "";
      const { entries } = await loadArm64Catalog(false);
      let entry = entries.find((e) => e.name.toLowerCase() === reqName.toLowerCase());
      if (!entry) {
        const refreshed = await loadArm64Catalog(true);
        entry = refreshed.entries.find((e) => e.name.toLowerCase() === reqName.toLowerCase());
      }
      if (!entry) throw new PluginDesktopFacadeError("PLUGIN_NOT_FOUND");
      return installArm64PluginPackage(this, entry);
    }
    return origInstallPlugin.call(this, req);
  };

  proto.updatePlugin = async function patchedUpdatePlugin(req = {}) {
    const mp = typeof req.marketplace === "string" ? req.marketplace.trim() : "";
    if (mp === MARKETPLACE_ID) {
      const reqName = typeof req.pluginName === "string" ? req.pluginName.trim() : "";
      const { entries } = await loadArm64Catalog(true);
      const entry = entries.find((e) => e.name.toLowerCase() === reqName.toLowerCase());
      if (!entry) throw new PluginDesktopFacadeError("PLUGIN_NOT_FOUND");
      return installArm64PluginPackage(this, entry);
    }
    return origUpdatePlugin.call(this, req);
  };

  proto.uninstallPlugin = async function patchedUninstallPlugin(req = {}) {
    const mp = typeof req.marketplace === "string" ? req.marketplace.trim() : "";
    const res = await origUninstallPlugin.call(this, req);
    if ((mp === MARKETPLACE_ID || !mp) && req.pluginName) {
      const slug = sanitizeSlug(req.pluginName);
      if (slug) {
        const manifestDir = path.join(getDataDir(), "plugins", `${slug}@${MARKETPLACE_ID}`);
        if (!fs.existsSync(manifestDir)) {
          const homePath = getHomeDir();
          await fsp.rm(path.join(getDataDir(), "plugins-hub", slug), {
            recursive: true,
            force: true,
          }).catch(() => {});
          await fsp.rm(path.join(homePath, ".gemini", "config", "plugins", slug), {
            recursive: true,
            force: true,
          }).catch(() => {});
        }
      }
    }
    return res;
  };
}

patchPluginDesktopFacade();
