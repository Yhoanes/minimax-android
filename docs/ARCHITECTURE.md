# MiniMax Code for Android — System Architecture (`v3.1.23-r1`)

## 1. Design Philosophy: Zero-PRoot, Zero-Electron Native Parity

MiniMax Code Desktop (`@mmx-agent/electron` v3.1.23) is architected around three coupled Electron processes:
1. **Electron Main Process (`dist/main/index.js`)**: Manages 23 lifecycle owners (`production-protocol-handler`, `document-preview-protocol-handler`, `auth-bootstrap`, `mcode-tools`, `ipc-updater`, `desktop-settings`, `terminal`, `observability`, etc.), registers custom schemes (`app://.`, `app://cloud`, `mavis-preview-artifact-v1://`, `mavis-plugin-appearance://`, `mavis-agent-avatar://`, `minimax-builtin://`), and supervises the local runtime.
2. **Electron Utility Process (`dist/main/modules/local-runtime/utility/entry.js`)**: Loads `@mavis/local-runtime-v2` and `better-sqlite3` (`WAL` mode) inside an isolated child context, serving agent turns, tool execution, MCP servers, and SSE event streams directly to renderers via transferred `MessagePortMain` channels (`runtime:transport-port`).
3. **Next.js Static Renderer (`out/`)**: Multi-route static export (`/onboarding`, `/login`, `/archon`, `/archon-mini-chat`, `/log-viewer`) plus embedded Office/PDF/DOCX/PPTX previewers backed by HarfBuzz WASM (`resources/pptx-core`), communicating with Main via 28 `contextBridge.exposeInMainWorld` APIs defined in `dist/main/preload.js`.

**MiniMax Code for Android (`com.mm.ide`)** runs **100% of those authentic MiniMax Desktop modules unmodified** on Android ARM64 without shipping a 250 MB desktop Electron/Chromium binary and without `PRoot` containerization:

- **`minimax-serve.cjs` + `electron-shim.cjs`**: Hooks `Module._load` on `Node.js v24.22.3 LTS` (`arm64-v8a` glibc `2.44`), emulating Electron's `app` pre-ready/ready lifecycle, `protocol.handle`, hardware-backed `safeStorage` (`AES-256-GCM` keyed from Android Keystore `MM_CREDENTIAL_SECRET`), `BrowserWindow`/`WebContents`, `MessageChannelMain`, and `utilityProcess.fork`.
- **`utility-worker-boot.cjs`**: Executes MiniMax's `utility/entry.js` inside a `node:worker_threads` worker with an Electron-compatible `process.parentPort` wrapper (`{ data, ports }` event envelopes), sharing zero UI-thread blocking with the loopback HTTP/WebSocket host.
- **Dynamic `/__mm_electron_preload.js` + Lossless `Uint8Array` `MessagePort` Bridge**: Wraps MiniMax's real `dist/main/preload.js` in the Android System WebView, pre-populating all 5 `ipcRenderer.sendSync` boot snapshots (`storage:get-desktop-appearance-sync`, `storage:get-language-sync`, `hot-update:get-version-sync`, `system:get-app-version-sync`, `observability:get-app-instance-id`) and bridging browser `MessageChannel` ports across `WS /__mm_ipc` with lossless base64 `Uint8Array`/`ArrayBuffer` framing for streaming `stream-chunk` payloads.

---

## 2. Direct Kernel `execve()` & 10-Byte Package Prefix Invariant

Android 10+ enforces SELinux `W^X` (`app_data_file` execute restrictions) for apps targeting API 29+. By setting `minSdkVersion=28` and `targetSdkVersion=28` in [`config/app.env`](../config/app.env), Android's kernel grants direct `execve()` execution of binaries inside `/data/user/0/com.mm.ide/files/` on Android 9 through Android 16+.

Because `com.mm.ide` (release) and `com.mm.dev` (dev) are both **exactly 10 ASCII bytes** — matching `com.termux` — all ELF `PT_INTERP` headers, `DT_RUNPATH` entries, shebangs, and symlinks inside `bootstrap.tar.zst` and `minimax-core.tar.zst` maintain exact byte-offset alignment:

- **Glibc Engine Plane (`files/runtime/`)**: `bin/node.elf` (`PT_INTERP = /data/data/com.mm.ide/files/runtime/lib/ld-linux-aarch64.so.1`) + `glibc 2.44` + `liblse_compat.so` (runtime ARMv8.0 LSE atomics trap/fallback) + `better_sqlite3.node` (`ABI 137`) + `pty.node` + `@ubjs/node-linux-arm64-gnu` + `@esbuild/linux-arm64`.
- **Bionic Tool Plane (`files/usr/`)**: `bash`, `git`, `rg` (`ripgrep`), `curl`, `ssh`, `mm-box` (`pkg`, `mm-daemon`, `mm-notify`), `libmm-go-dns.so` (Android DNS resolver shim for Go binaries), and `libtermux-exec.so`. `android-preload.mjs` automatically strips glibc `LD_PRELOAD` when spawning Bionic child processes and translates `fs.link` -> `COPYFILE_EXCL` where Android SELinux blocks hardlinks on `app_data_file`.

---

## 3. Native Rust `ZIP_STORED` Bootstrap (`libmm_bootstrap.so`)

All 4 critical binary payloads in the APK are stored uncompressed (`ZIP_STORED`) and 16 KB page-aligned (`zipalign -P 16 4`):
- `lib/arm64-v8a/libzstd.so`
- `lib/arm64-v8a/libmm_bootstrap.so`
- `assets/core-archive/minimax-core.tar.zst`
- `assets/bootstrap/bootstrap.tar.zst`

On first launch (or version upgrade), `libmm_bootstrap.so` memory-maps (`mmap` + `MADV_SEQUENTIAL`) the APK archive directly from flash storage without copying into the Java heap, verifies the SHA-256 digest in Rust, streams Zstandard decompression straight to disk, and performs atomic 31-byte prefix fixups. Subsequent launches verify `.installed` against `manifest.json` + `VERSION_CODE` in `< 1 ms`.

---

## 4. Security Architecture

1. **Hardware Keystore Secret Sealing**: `CredentialVault.java` generates a 256-bit AES key inside Android's hardware-backed Keystore (`AES/GCM/NoPadding`), sealing `MM_CREDENTIAL_SECRET` and passing it strictly via child process environment variables to `electron-shim.cjs`'s `safeStorage` engine.
2. **Randomized Capability-Gated WebView Bridge**: `AndroidBridge.java` binds under a per-boot random identifier (`__mm_nb_<hex>`), swapped by `LocalAssetServer.java` into a frozen `window.Android` facade while injecting a 256-bit `bridgeAuthToken` (`__MM_BRIDGE_TOKEN__`) that `__mm_android_boot.js` captures in a private closure and deletes from `window` before any third-party script runs. Every privileged method (`installMarketplacePluginAsync`, `pickProjectDirectoryAuth`, `createProjectDirectoryAuth`, `applyAppUpdateAuth`, `openUrlAuth`) verifies `MessageDigest.isEqual` in constant time plus `coreOriginActive`.
3. **Loopback Token Isolation**: `minimax-serve.cjs` binds strictly to `127.0.0.1:45247`, validates `Host` loopback headers and `MM_SERVER_AUTH_TOKEN` (`X-MM-Token` / `HttpOnly; SameSite=Strict` cookie), and isolates user data inside `~/.minimax` (`0700`).
4. **Production RSA-4096 APK Signing & Verified OTA**: Release builds are signed with a dedicated 4096-bit RSA key (`v1` + `v2` + `v3` APK Signature Schemes). `AppUpdateManager.java` verifies that any downloaded OTA APK's signing certificate SHA-256 matches the currently installed APK before invoking `PackageInstaller` or `rish`.
