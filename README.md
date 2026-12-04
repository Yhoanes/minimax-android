<div align="center">
  <img src="docs/assets/logo.png" alt="MiniMax Code for Android Logo" width="116" />

  <h1>MiniMax Code for Android</h1>

  <p>
    <strong>Full MiniMax Code Desktop Agentic IDE (<code>@mmx-agent/electron v3.1.23</code> + <code>@mavis/local-runtime-v2</code>) Engineered for Native ARM64 Android</strong><br />
    Created and engineered by <a href="https://github.com/Yhoanes"><strong>Yhoanes</strong></a>
  </p>

  <p>
    <code>v3.1.23-r4</code> &bull;
    <code>Android 9.0+ (API 28+)</code> &bull;
    <code>Direct Kernel execve() ARM64</code> &bull;
    <code>Electron Main + UtilityProcess Host + xterm.js PTY</code><br />
    <code>EN / ZH / ES / AR (Full RTL)</code> &bull;
    <code>Android Keystore AES-256-GCM</code> &bull;
    <code>Native Rust Zstd Bootstrap</code> &bull;
    <code>17 Native ARM64 MCP Plugins</code> &bull;
    <code>RSA-4096 GitHub Releases OTA</code>
  </p>

  <!-- arm64-suite-badges -->
  <p align="center">
    <a href="https://yhoanes.github.io/minimax-android/"><img src="https://img.shields.io/badge/Website-yhoanes.github.io-5e9eff?style=flat-square&amp;labelColor=0d1117" alt="Official Website" /></a>
    <a href="https://github.com/Yhoanes/minimax-android/releases/latest"><img src="https://img.shields.io/github/v/release/Yhoanes/minimax-android?label=APK%20Release&amp;color=34d399&amp;labelColor=0d1117&amp;style=flat-square" alt="Latest APK Release" /></a>
    <a href="https://discord.gg/BuMGkGCtBv"><img src="https://img.shields.io/badge/Discord-ARM64%20%26%20AI%20Lab-5865F2?style=flat-square&amp;logo=discord&amp;logoColor=white&amp;labelColor=0d1117" alt="Discord Community" /></a>
    <a href="https://yhoanes.github.io/#support"><img src="https://img.shields.io/badge/Sponsor-USDT%20%C2%B7%20Binance-4c8dff?style=flat-square&amp;logo=tether&amp;logoColor=white&amp;labelColor=0d1117" alt="Sponsor Project" /></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/hero.jpg" alt="MiniMax Code for Android — Native Agentic Workbench, Multi-Modal Skills &amp; 3D Studio" width="98%" />
</p>

---

## Architectural Overview

**MiniMax Code for Android** is a standalone, native `arm64-v8a` Android port of the official **MiniMax Code Desktop** agentic environment (`@mmx-agent/electron` `v3.1.23` + `@mavis/local-runtime-v2` + Next.js `/archon` workbench). Rather than wrapping a remote web shell or running inside `PRoot`, QEMU, or Termux, the entire MiniMax Desktop main process, `utilityProcess` worker runtime, SQLite WAL state engine, PTY multiplexer, and MCP plugin host execute **directly on the Android Linux kernel (`execve()`)** inside the application's private sandbox (`com.mm.ide`, loopback port `45247`).

By preserving exact 10-byte package-prefix parity (`len("com.mm.ide") == len("com.termux") == 10`), the first-run native Rust + Zstandard bootstrap engine (`libmm_bootstrap.so`, 16 KB page-aligned for Android 15/16) streams `ZIP_STORED` archives directly from the APK via zero-copy `mmap()`, provisioning an isolated ARM64 `glibc 2.44` + Node.js `v24.22.3` (`ABI 137`) runtime alongside a complete Bionic Linux CLI toolchain (`bash`, `rg`, `mm-box`, `pkg`/`apt`, and Shizuku `rish`).

```mermaid
flowchart TB
    subgraph UI["Android Host Shell (com.mm.ide — API 28+, 16 KB Page-Aligned)"]
        WV["Chromium WebView + __mm_android_boot.js<br/>Desktop /archon Workbench + Responsive Sidebar + OLED Pure Black"]
        KS["Hardware Keystore Vault<br/>AES-256-GCM Encrypted Credentials &amp; OAuth Bridge (minimax://)"]
        OTA["Native GitHub Releases OTA<br/>AppUpdateModal + RSA-4096 Cert SHA-256 Pinning"]
        JNI["libmm_bootstrap.so (Rust + libzstd)<br/>Zero-Copy APK mmap() Streaming Extractor"]
    end

    subgraph CORE["Loopback Electron &amp; Mavis Runtime (127.0.0.1:45247 — Direct Kernel execve)"]
        SHIM["minimax-serve.cjs + electron-shim.cjs<br/>BrowserWindow / ipcMain / safeStorage / shell / dialog Bridge"]
        UTIL["utility-worker-boot.cjs (@mavis/local-runtime-v2)<br/>Agentic Orchestrator, Skills, Subagents, Scheduled Tasks &amp; Space"]
        NATIVE["ARM64 Native Addons (Node v24.22.3 / glibc 2.44)<br/>better-sqlite3 WAL + node-pty + pptx-core WASM + esbuild"]
        MKT["android-arm64-marketplace.mjs<br/>PluginDesktopFacade Hook Merging Official + 17 ARM64 MCP Plugins"]
    end

    subgraph USR["Standalone Bionic &amp; Rust Userspace ($PREFIX = /data/data/com.mm.ide/files/usr)"]
        BOX["mm-box (Rust Multicall) + bash + ripgrep + pkg/apt"]
        PLUGS["17 Native ARM64 Rust MCP Servers<br/>Craft Anything + Ghidra, Blender 3D, PeakCut, Remotion, ARTEX, Godot, Unity"]
        RISH["Optional Shizuku rish Bridge (uid=2000 ADB Shell)"]
    end

    WV <-->|"HTTP / WebSocket / Electron IPC"| SHIM
    KS <-->|"Encrypted Token &amp; OAuth Handoff"| SHIM
    OTA <-->|"update:check / download / install"| SHIM
    JNI -->|"First-Boot Extraction"| CORE
    JNI -->|"First-Boot Extraction"| USR
    SHIM <-->|"MessageChannelMain"| UTIL
    UTIL <--> NATIVE
    UTIL <--> MKT
    MKT -->|"1-Tap SHA-256 Verified Install"| PLUGS
    UTIL -->|"Direct execve() PTY &amp; Tooling"| BOX
    BOX -.-> RISH
```

---

## Core Engineering Pillars

| Subsystem | Engineering Implementation |
| :--- | :--- |
| **Zero-PRoot Native Execution** | Direct Linux kernel `execve()` execution of `node.elf` (`v24.22.3` ARM64 + `glibc 2.44`) and Bionic utilities under `targetSdkVersion 28` (`com.mm.ide`). Zero `ptrace` syscall translation overhead and zero external Termux dependency. |
| **Full Desktop Main + Utility Host** | Custom `electron-shim.cjs`, `minimax-serve.cjs`, and `utility-worker-boot.cjs` run authentic `@mmx-agent/electron` `v3.1.23` and `@mavis/local-runtime-v2` with `MessageChannelMain` ports, `better-sqlite3` (`ABI 137`), `node-pty`, `pptx-core` WebAssembly, and ARM64 `esbuild`. |
| **Native 17-Plugin ARM64 Marketplace** | `android-arm64-marketplace.mjs` hooks directly into `PluginDesktopFacade.prototype` inside `@mavis/local-runtime-v2`, merging all **17 native Android ARM64 Rust MCP plugins** (`Yhoanes/antigravity-android-plugins`) seamlessly into MiniMax Code's native **Plugins &middot; Skills** UI with 1-tap install, SHA-256 verification, and `LD_LIBRARY_PATH` Bionic/glibc isolation. |
| **Rust Zero-Copy `mmap()` Bootstrap** | `libmm_bootstrap.so` (compiled with `-C target-feature=-lse` and `-Wl,-z,max-page-size=16384` for universal ARMv8.0+ and Android 15/16 16 KB page compatibility) streams `minimax-core.tar.zst` and `bootstrap.tar.zst` directly out of the APK without intermediate disk copies. |
| **Hardware Keystore &amp; OAuth Deep Links** | `KeystoreVault.java` seals session tokens and secrets via Android Keystore `AES-256-GCM`, while `OAuthRedirectActivity` intercepts `minimax://` OAuth callbacks from Chrome Custom Tabs directly back into the active Electron session. |
| **Adaptive Tablet/Phone Chrome &amp; OLED** | `__mm_android_boot.js` eliminates macOS traffic-light dead zones so sidebar controls (`[ ◧ ] [ 🔍 ]`) dock flush top-left when collapsed and slide smoothly with the `[ MiniMax ]` brand header when expanded, alongside a native **OLED Pure Black (`#000000`)** toggle inside **Settings &rarr; Appearance**. |
| **Native RSA-4096 GitHub Releases OTA** | Integrated directly into MiniMax Code's native **Settings &rarr; App version &rarr; Check for updates** (`AppUpdateModal`), verifying remote releases from `Yhoanes/minimax-android` against the installed APK's RSA-4096 signing certificate SHA-256 before in-place installation. |
| **Gradle-Free Deterministic Builder** | `build.py` orchestrates a reproducible 12-phase build (`aapt`, `javac --release 17`, `R8/D8`, `zipalign -P 16 4`, `apksigner` v1+v2+v3) and automatically reassembles GitHub-safe `<=70 MiB` `.part-*` archive chunks on Windows, Linux, and macOS. |

---

## Visual Walkthrough

### 1. Native OAuth Onboarding &amp; Flagship Model Support
Sign in directly with your MiniMax account via system browser / Chrome Custom Tabs handoff (`minimax://`), access flagship models (`M4`, `M3.1-Flash`, `MiniMax-M2.7`) with prompt caching, and switch seamlessly between **Local** on-device workspaces and **Cloud** tasks.

<p align="center">
  <img src="docs/assets/01-signin-welcome.jpg" alt="MiniMax Code for Android — Native Launch &amp; Account Sign-In" width="49%" />
  <img src="docs/assets/02-m4-flagship-modal.jpg" alt="MiniMax Code for Android — Flagship M4 Model &amp; Native Sidebar Header" width="49%" />
</p>

### 2. Multi-Panel Workbench, Split Dock &amp; Interactive 3D Studio
Open the right-hand **Side Panel** (`Browser`, `Files`, `Mini App`, and tab groups) side-by-side with the agent composer, explore interactive WebGL/3D scenes, build full-stack web apps, generate documents (`docx`, `pptx`, `xlsx`, `pdf`), and schedule autonomous background tasks.

<p align="center">
  <img src="docs/assets/06-split-workbench-panel.jpg" alt="MiniMax Code for Android — Split-Pane Browser, Files &amp; Mini App Workbench" width="49%" />
  <img src="docs/assets/08-interactive-3d-gallery.jpg" alt="MiniMax Code for Android — Interactive 3D Websites &amp; Mini Apps Showcase" width="49%" />
</p>

### 3. Native ARM64 Rust MCP Marketplace &amp; On-Device Reverse Engineering
Every plugin from [**`Yhoanes/antigravity-android-plugins`**](https://github.com/Yhoanes/antigravity-android-plugins) appears natively inside **Plugins &middot; Skills** alongside MiniMax's official cloud plugins — no terminal scripts or manual JSON wiring required. Tapping **Install** verifies the archive's SHA-256, extracts native `aarch64` Rust MCP binaries (`>16 MiB` binaries handled transparently outside runtime file-size limits), registers skills and MCP stdio servers with `@mavis/local-runtime-v2`, and switches immediately to **Try**.

<p align="center">
  <img src="docs/assets/03-native-arm64-plugins.jpg" alt="MiniMax Code for Android — 17 Native ARM64 Rust MCP Plugins Integrated Natively" width="32%" />
  <img src="docs/assets/04-plugin-inspector-modal.jpg" alt="MiniMax Code for Android — Native Plugin Inspector Modal (AGY Video Studio 3D)" width="65%" />
</p>

<p align="center">
  <img src="docs/assets/07-cloud-plugins-marketplace.jpg" alt="MiniMax Code for Android — Official Cloud Plugins &amp; Mini Apps Coexisting Natively" width="49%" />
  <img src="docs/assets/05-agent-craft-reversing.jpg" alt="MiniMax Code for Android — Live On-Device ELF/APK Reverse Engineering with Craft Anything v0.5.0 Plus" width="49%" />
</p>

| Plugin | Version | Native ARM64 Capabilities |
| :--- | :---: | :--- |
| **AGY Video Studio 3D (Rust)** | `3.0.2` | 18 Rust MCP tools + headless **Blender 5.0.0** (Cycles + OpenImageDenoise), procedural 3D scene director, 48 kHz audio synthesis, and GPU `h264_mediacodec`. |
| **PeakCut Pro: Live &amp; AI Clipper** | `1.0.0` | 12 Rust MCP tools for live stream (YouTube/Twitch/Kick) &amp; long-form clipping into 9:16 Shorts with active face tracking, karaoke captions, and offline `sherpa-onnx`. |
| **AGY Device Hub (Rescue Bridge)** | `1.0.0` | 14 Rust MCP tools + `agy-hub` CLI for cross-device PC/Android diagnostics over LAN, Tailscale, USB-C OTG, wireless ADB, and USB-Serial UART. |
| **Remotion Studio Android** | `1.0.1` | 10 Rust MCP tools + **Remotion 4.0.544** (Rust `musl` compositor + Headless Chromium + GPU `h264_mediacodec`) for programmatic 60 FPS React/TS video rendering. |
| **Craft Anything + Ghidra** | `0.5.0` | **335 Rust MCP tools** for static binary &amp; firmware reversing (ELF, PE, Mach-O, APK/DEX, .NET/NativeAOT, WASM, Unity IL2CPP, Godot `.pck`, ESP32) + on-demand **Ghidra 12.1.4**. |
| **CLI-Anything Studio &amp; Hub** | `1.0.0` | 10 Rust MCP tools + `cli-hub` (`HKUDS/CLI-Anything`) to browse, validate, and install 103+ agent-native CLI harnesses in under 3 seconds. |
| **ARTEX Audit Core &amp; Dual-Graph** | `1.0.0` | 12 Rust MCP tools + SQLite WAL dual-graph authorized security auditing engine (`Asset Graph` + `Exploration Graph`) and local dashboard (`127.0.0.1:8787`). |
| **ARTEX API &amp; Surface Recon** | `1.0.0` | 6 Rust MCP tools for non-destructive JS/Vite/Webpack bundle harvesting, SPA route &amp; RBAC mapping, and OpenAPI shadow-endpoint diffing. |
| **ARTEX Blue-Team Defense &amp; Triage** | `1.0.0` | 6 Rust MCP tools for Sigma rule correlation, Suricata IDS signatures, MISP IoC catalogs, MITRE ATT&amp;CK v16 matrices, and Shizuku `rish` host triage. |
| **Unity Studio Android** | `1.0.0` | 13 Rust MCP tools + official Unity CLI `v1.0.0` for Unity 6.3 LTS 2D/3D scene/GUID auditing, zero-cost cloud CI builds, and live `rish` debugging. |
| **Game Studio 2D/3D** | `2.0.0` | 16 Rust MCP tools + GDExtension &amp; local offline APK compiler for **Godot 4.7 Vulkan** (120–144 FPS), MultiMesh GPU instancing, sprite atlases, and WAV DSP. |
| **AGY ADB Bridge** | `1.0.0` | Self-contained wireless debugging pairing &amp; ADB daemon (`uid=2000`) directly on-device without a PC. |
| **GitHub** | `1.0.0` | Native ARM64 `github-mcp-server` for repositories, issues, pull requests, code search, and Actions workflows. |
| **Chrome DevTools** | `1.0.0` | Native ARM64 `chrome-devtools-mcp` + Chromium wrapper for live DOM, network, console, and performance inspection. |
| **AGY Office Studio** | `1.0.0` | Native ARM64 document engineering suite for Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), and PDF generation/inspection. |
| **Android CLI** | `0.4` | Official Android command-line &amp; documentation workflow skills adapted for on-device ARM64 builds. |
| **Science &amp; Bioinformatics** | `1.0.0` | Curated scientific computing, literature, genomics, structural biology, and cheminformatics agent skills. |

---

## System Requirements

| Component | Minimum | Recommended |
| :--- | :--- | :--- |
| **OS Version** | Android 9.0 Pie (`API 28`) | Android 12 – 16+ (16 KB page-size ready) |
| **CPU Architecture** | `arm64-v8a` (`aarch64`) | Snapdragon 8+ Gen 1 / 8 Gen 2+ / Tensor G3+ / Dimensity 9200+ |
| **Memory (RAM)** | `4 GB` | `8 GB – 16 GB` (recommended for Blender 5.0, Ghidra 12.1.4, or Chromium) |
| **Free Storage** | `1.2 GB` (`~218 MiB` APK + extracted runtime) | `4 GB+` (when installing `openjdk-21`, `clang`, `rust`, or Ghidra) |
| **Root Access** | **Not Required** | Optional **AGY ADB Bridge** or **Shizuku** (`rish`) for `uid=2000(shell)` |

---

## Installation &amp; Building From Source

### Option A — Install Official Signed Release APK (OTA-Enabled)
1. Download `MiniMaxCode-v3.1.23-r4.apk` from [**GitHub Releases**](https://github.com/Yhoanes/minimax-android/releases/latest).
2. Install on your Android tablet or phone (future updates install seamlessly in-place via **Settings &rarr; App version &rarr; Check for updates** while preserving all sessions, credentials, installed plugins, and workspaces):
   ```bash
   # Via ADB from PC:
   adb install -r MiniMaxCode-v3.1.23-r4.apk

   # Or on-device via Shizuku / AGY ADB Bridge:
   rish -c "pm install -r /sdcard/Download/MiniMaxCode-v3.1.23-r4.apk"
   ```

### Option B — Gradle-Free Deterministic Build Pipeline
**MiniMax Code for Android** builds deterministically from source **without Gradle or Android Studio** on Windows, Linux, or macOS using Python `3.14+` (`compression.zstd`), JDK `17+` (`javac`, `java`, `keytool`), and Android SDK Build-Tools (`aapt`, `zipalign`, `apksigner`).

> [!NOTE]
> To stay strictly below GitHub's 100 MB per-file limit without requiring Git LFS, `core/minimax-core.tar.zst` is stored in the repository as SHA-256 verified `<=70 MiB` chunks (`core/minimax-core.tar.zst.part-aa` .. `part-ac`). Running `python build.py` automatically reassembles and verifies `core/minimax-core.tar.zst` on the first run.

Place your production signing configuration at `~/.keys/minimax-signing.env` (or set `MM_RELEASE_KEYSTORE_ENV=/path/to/minimax-signing.env`), or pass `--dev` to build a debug-signed side-by-side edition:

```bash
git clone https://github.com/Yhoanes/minimax-android.git
cd minimax-android

# Production Release APK -> dist/MiniMaxCode-v3.1.23-r4.apk (package: com.mm.ide, port: 45247, RSA-4096 v1+v2+v3)
python build.py

# Side-by-Side Dev APK -> dist/MiniMaxCode-dev-v3.1.23-r4.apk (package: com.mm.dev, port: 45248)
python build.py --dev
```

*(Optional)* To recompile the native Rust JNI Zstandard bootstrap library (`libmm_bootstrap.so`) from source using Android NDK + `rustc` (`aarch64-linux-android`):

```bash
python scripts/build_rust.py
```

---

## Frequently Asked Questions

**Does MiniMax Code for Android require Root, Termux, or PRoot?**  
No. It runs **100% natively in Android userspace** inside its own standalone sandbox (`com.mm.ide`, port `45247`) via direct Linux kernel `execve()` calls — with zero `PRoot` overhead, zero Termux dependency, and full side-by-side coexistence alongside `Kimi Code`, `OpenClaw`, `Antigravity`, `Claude`, `Qwen Code`, and other native ARM64 IDEs.

**How do the 17 Native ARM64 Plugins integrate with MiniMax Code's official plugin manager?**  
`core/host/android-arm64-marketplace.mjs` extends `@mavis/local-runtime-v2`'s `PluginDesktopFacade` directly in memory. Official MiniMax Cloud plugins and native Android ARM64 Rust MCP plugins appear together in the native **Plugins &middot; Skills** UI, syncing live with [`Yhoanes/antigravity-android-plugins`](https://github.com/Yhoanes/antigravity-android-plugins) with offline fallback via `web/__mm_plugins_catalog.json`.

**How do I enable Deep Mode with Ghidra inside Craft Anything + Ghidra?**  
After installing **Craft Anything + Ghidra** with one tap in **Plugins &middot; Skills**, all **335 native ARM64 Rust MCP reverse-engineering tools** (`craft-plus-mcp` &amp; `craft-anything-cli`) work immediately with zero extra downloads. To enable full headless **Ghidra 12.1.4** decompilation, run `craft-ghidra-setup` in the integrated terminal (or ask the agent to run it) to provision `openjdk-21` and Ghidra on demand.

**How do OTA updates work?**  
Open **Settings &rarr; App version &rarr; Check for updates**. MiniMax Code queries `Yhoanes/minimax-android` GitHub Releases, displays release notes inside MiniMax Code's native update modal, verifies that the downloaded APK's RSA-4096 signing certificate SHA-256 matches the currently installed build, and upgrades in-place without touching `$HOME`, `~/.minimax`, or your workspaces.

---

## Repository Structure

```text
minimax-android/
├── app/src/main/           # Native Java Android Host (com.mm.ide), KeystoreVault, SAF, OAuth & OTA
├── build.py                # Deterministic 12-phase Gradle-free APK builder + chunk reassembler
├── build/tools/            # BuildConfig.java & res/values/gen.xml generator (gen_android_config.py)
├── config/                 # Single-source identity & SDK floor/ceiling configuration (app.env)
├── core/
│   ├── bundled-skills/     # Built-in Android environment & document engineering skills (docx/pptx/xlsx/pdf)
│   ├── certs/              # Mozilla CA bundle for standalone TLS verification
│   ├── host/               # Electron Main/Utility shims & native ARM64 PluginDesktopFacade integration
│   ├── seed/               # Default global AGENTS.md workspace instructions
│   ├── tools/              # Bionic/glibc wrappers (node, minimax, mcode, xdg-open, rish, bwrap shim)
│   └── minimax-core.tar.zst.part-*  # GitHub-safe <=70 MiB chunks of the ARM64 MiniMax core + .sha256
├── docs/assets/            # Official MiniMax Code logo & sanitized live Android tablet screenshots
├── env/                    # Standalone Bionic bootstrap.tar.zst, Rust mm-box, ripgrep, TLS & pkg/apt
├── scripts/                # Rust NDK cross-compiler (build_rust.py) for libmm_bootstrap.so
├── tools/                  # Self-contained android.jar, r8.jar & Rust JNI bootstrap source/prebuilt
└── web/                    # Adaptive Android WebView bridge (__mm_android_boot.js) & ARM64 plugin catalog
```

---

## License, Copyright &amp; Attribution Terms

**Copyright &copy; 2026 [Yhoanes](https://github.com/Yhoanes)** — Created and engineered by **Yhoanes**. All rights reserved over the standalone Android host architecture, hardware Android Keystore vault integration, native Rust `libmm_bootstrap.so` Zstandard bootstrap engine, `mm-box` multicall runtime, Electron Main/Utility process bridge, native 17-plugin ARM64 MCP Marketplace integration, RSA-4096 GitHub Releases OTA updater, Gradle-free build pipeline, documentation, visual assets, and compiled APK distributions.

See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) for full licensing terms and third-party software notices:

* **Mandatory Attribution (`BY`):** Any copy, fork, redistribution, modified version, derivative work, or binary/APK distribution **must** retain the [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) files intact, prominently credit **Yhoanes** as the original creator and author of **MiniMax Code for Android**, and include a visible link to [https://github.com/Yhoanes/minimax-android](https://github.com/Yhoanes/minimax-android).
* **Strict Non-Commercial Use Only (`NC`):** Selling, monetizing, charging any fee/subscription/paywall, commercial hardware/software bundling, or commercial distribution of this software, modified versions, or its compiled APK binaries is **strictly prohibited** without prior written authorization from **Yhoanes**.

<div align="center">
  <p><font color="#7d8590">Copyright &copy; 2026 <a href="https://github.com/Yhoanes">Yhoanes</a> &nbsp;&bull;&nbsp; <a href="LICENSE">Non-Commercial &amp; Mandatory Attribution License (BY-NC)</a></font></p>
</div>
