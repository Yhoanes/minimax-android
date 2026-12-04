#!/usr/bin/env python3
"""Cross-compile Rust ARM64 native JNI bootstrap engine for MiniMax Code for Android:
  tools/rust-bootstrap/prebuilt/arm64-v8a/libmm_bootstrap.so (16 KB page-aligned, ARMv8.0 -lse safe)
"""
from __future__ import annotations

import os
import pathlib
import subprocess
import tempfile

PROJECT = pathlib.Path(__file__).resolve().parent.parent


def find_ndk() -> pathlib.Path:
    for env_key in ("ANDROID_NDK_HOME", "ANDROID_NDK_ROOT", "NDK_HOME"):
        val = os.environ.get(env_key)
        if val and pathlib.Path(val).is_dir():
            return pathlib.Path(val)
    local_app = os.environ.get("LOCALAPPDATA")
    candidates = []
    if local_app:
        candidates.append(pathlib.Path(local_app) / "Android/Sdk/ndk")
    android_home = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if android_home:
        candidates.append(pathlib.Path(android_home) / "ndk")
    candidates.append(pathlib.Path.home() / "Android/Sdk/ndk")
    for ndk_root in candidates:
        if not ndk_root.is_dir():
            continue
        for d in sorted(ndk_root.iterdir(), reverse=True):
            if (d / "toolchains/llvm/prebuilt").is_dir():
                return d
    raise RuntimeError("Android NDK not found. Set ANDROID_NDK_HOME or install NDK via Android SDK.")


def find_ndk_bin(ndk: pathlib.Path) -> pathlib.Path:
    prebuilt = ndk / "toolchains/llvm/prebuilt"
    host_tag = "windows-x86_64" if os.name == "nt" else "linux-x86_64"
    cand = prebuilt / host_tag / "bin"
    if cand.is_dir():
        return cand
    for d in prebuilt.iterdir():
        if (d / "bin").is_dir():
            return d / "bin"
    raise RuntimeError(f"NDK LLVM prebuilt bin not found under {prebuilt}")


def main() -> int:
    ndk = find_ndk()
    ndk_bin = find_ndk_bin(ndk)
    ext = ".cmd" if os.name == "nt" else ""
    exe_ext = ".exe" if os.name == "nt" else ""
    clang_cmd = ndk_bin / f"aarch64-linux-android28-clang{ext}"
    llvm_strip = ndk_bin / f"llvm-strip{exe_ext}"
    cargo_bin = pathlib.Path.home() / ".cargo/bin"
    rustc = cargo_bin / f"rustc{exe_ext}"

    env = os.environ.copy()
    env["PATH"] = os.pathsep.join([str(cargo_bin), str(ndk_bin)]) + os.pathsep + env.get("PATH", "")

    print("[1/1] Compiling Rust JNI libmm_bootstrap.so (aarch64-linux-android, -lse, 16KB page-aligned)")
    boot_dir = PROJECT / "tools/rust-bootstrap"
    libzstd = boot_dir / "prebuilt/arm64-v8a/libzstd.so"
    out_so = boot_dir / "prebuilt/arm64-v8a/libmm_bootstrap.so"

    with tempfile.TemporaryDirectory(prefix="mm-rust-boot-") as tmp:
        work = pathlib.Path(tmp)
        rlib_obj = work / "libmm_bootstrap.a"
        jni_obj = work / "jni_shim.o"

        subprocess.run([
            str(rustc), "--edition=2021", "--crate-type=staticlib", "--crate-name=mm_bootstrap",
            "--target=aarch64-linux-android", "-C", "opt-level=3", "-C", "lto=fat",
            "-C", "codegen-units=1", "-C", "panic=abort", "-C", "target-feature=-lse",
            f"--remap-path-prefix={pathlib.Path.home()}=/builder",
            f"--remap-path-prefix={PROJECT}=/src",
            "-o", str(rlib_obj), str(boot_dir / "src/lib.rs"),
        ], check=True, env=env)

        subprocess.run([
            str(clang_cmd), "-O3", "-fPIC", "-Wall", "-Wextra", "-Werror", "-c",
            str(boot_dir / "src/jni_shim.c"), "-o", str(jni_obj),
        ], check=True, env=env)

        subprocess.run([
            str(clang_cmd), "-shared", "-Wl,--gc-sections", "-Wl,-z,max-page-size=16384",
            "-Wl,-soname,libmm_bootstrap.so",
            str(jni_obj), "-Wl,--whole-archive", str(rlib_obj), "-Wl,--no-whole-archive",
            str(libzstd), "-Wl,-rpath,$ORIGIN", "-llog", "-ldl", "-lm", "-lc",
            "-o", str(out_so),
        ], check=True, env=env)

        if llvm_strip.is_file():
            subprocess.run([str(llvm_strip), "--strip-unneeded", str(out_so)], check=True, env=env)

    print(f"      -> {out_so} ({out_so.stat().st_size // 1024} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
