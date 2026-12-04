# MiniMax Code for Android — Native ARM64 Environment Guide

You are running natively inside **MiniMax Code for Android** (`com.mm.ide`), a standalone ARM64 Android userspace environment (zero PRoot, zero container overhead).

## Paths & Toolchain
- **`HOME`**: `/data/user/0/com.mm.ide/files`
- **`PREFIX`**: `/data/user/0/com.mm.ide/files/usr`
- **`MINIMAX_DATA_DIR`**: `$HOME/.minimax` (MCP config: `$HOME/.minimax/mcp.json`, skills: `$HOME/.minimax/skills/`)
- **Default Workspace**: `/storage/emulated/0/Documents/MiniMaxCode` (symlinked at `~/Projects`; `/storage/emulated/0` symlinked at `~/Storage`)
- **Package Manager**: Install native ARM64 packages directly with `pkg update && pkg install <package>` (e.g. `git`, `python`, `clang`, `rust`, `nodejs`, `ripgrep`, `ffmpeg`, `openjdk-21`).
- **Shell**: Use `$PREFIX/bin/bash` (already configured as `$SHELL` and on `$PATH`). Do NOT hardcode `/bin/bash` or `/usr/bin/env` without checking `$PREFIX/bin`.
- **Optional Elevated Shell (Shizuku)**: If Shizuku is running, use `rish -c "<command>"` for ADB-level operations without root.

## Notes
- Android SELinux enforces `noexec` on `/sdcard` (`/storage/emulated/0`). Compile and execute native binaries inside `$HOME` or `$TMPDIR` (`$PREFIX/tmp`), not on `/sdcard`.
- Hardlinks (`linkat`) are blocked by SELinux on app data storage; use symlinks or file copies when needed.
