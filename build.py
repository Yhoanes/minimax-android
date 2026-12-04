#!/usr/bin/env python3
"""
build.py - MiniMax Code for Android (com.mm.ide) deterministic zero-Gradle APK builder.
Works natively on Windows, Linux, and Android/Termux with RSA-4096 production signing.

Usage:
    python build.py            # Production release build (com.mm.ide, signed with production key)
    python build.py --dev      # Side-by-side dev build (com.mm.dev, port 45248)
"""
import argparse
import compression.zstd as zstd
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import time
import zipfile
from pathlib import Path

PROJECT = Path(__file__).resolve().parent


def log(msg: str) -> None:
    print(f"[build] {msg}", flush=True)


def die(msg: str) -> None:
    sys.stderr.write(f"\n[FATAL] {msg}\n")
    sys.exit(1)


def parse_env_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.is_file():
        return out
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"):
            v = v[1:-1]
        out[k] = v
    return out


def find_sdk_tool(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    sdk_candidates = [
        os.environ.get("ANDROID_HOME"),
        os.environ.get("ANDROID_SDK_ROOT"),
        str(Path.home() / "AppData/Local/Android/Sdk"),
        str(Path.home() / "Android/Sdk"),
        "/opt/android-sdk",
    ]
    exts = [".exe", ".bat", ""] if os.name == "nt" else [""]
    for sdk in sdk_candidates:
        if not sdk:
            continue
        bt = Path(sdk) / "build-tools"
        if not bt.is_dir():
            continue
        # Prefer 34.x for aapt, then highest available
        versions = sorted(bt.iterdir(), key=lambda p: p.name, reverse=True)
        for v in versions:
            for ext in exts:
                cand = v / f"{name}{ext}"
                if cand.is_file():
                    return str(cand)
    die(f"Required Android SDK tool not found: {name}")
    return ""


def run_cmd(cmd: list[str], cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    res = subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=env)
    if res.returncode != 0:
        die(f"Command failed (exit {res.returncode}): {' '.join(cmd)}")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ensure_core_archive(core_src: Path) -> None:
    """Reassemble core/minimax-core.tar.zst from GitHub-safe .part-* chunks if absent, and verify SHA-256."""
    sha_file = core_src.with_name(core_src.name + ".sha256")
    if not core_src.is_file():
        parts = sorted(core_src.parent.glob(core_src.name + ".part-*"))
        if not parts:
            die(f"Required core archive missing: {core_src} (and no .part-* chunks found)")
        log(f"  reassembling {core_src.name} from {len(parts)} repository chunks...")
        tmp = core_src.with_name(core_src.name + ".tmp")
        with open(tmp, "wb") as out:
            for part in parts:
                with open(part, "rb") as pf:
                    shutil.copyfileobj(pf, out, 4 * 1024 * 1024)
        os.replace(tmp, core_src)
    if sha_file.is_file():
        expected = sha_file.read_text(encoding="utf-8").strip().split()[0].lower()
        actual = sha256_file(core_src).lower()
        if expected != actual:
            die(f"{core_src.name} SHA-256 mismatch: expected {expected}, got {actual}")


def verify_zstd_archive(path: Path, required_members: list[str] | None = None) -> None:
    if not path.is_file():
        die(f"Archive missing: {path}")
    seen: set[str] = set()
    try:
        with open(path, "rb") as fin:
            with zstd.open(fin, "rb") as zin:
                with tarfile.open(fileobj=zin, mode="r|") as tf:
                    for m in tf:
                        name = m.name.lstrip("./")
                        seen.add(name)
    except Exception as e:
        die(f"Zstandard/tar verification failed for {path}: {e}")
    if required_members:
        missing = [r for r in required_members if r not in seen]
        if missing:
            die(f"Archive {path.name} missing required entries: {missing}")


def rewrite_tar_zst_prefix(src: Path, dst: Path, old_pkg: str, new_pkg: str) -> None:
    old_b = old_pkg.encode("ascii")
    new_b = new_pkg.encode("ascii")
    assert len(old_b) == len(new_b)
    import io
    with open(src, "rb") as fin, open(dst, "wb") as fout:
        with zstd.open(fin, "rb") as zin, zstd.open(fout, "wb", level=12) as zout:
            with tarfile.open(fileobj=zin, mode="r|") as tin, tarfile.open(
                fileobj=zout, mode="w", format=tarfile.PAX_FORMAT
            ) as tout:
                for m in tin:
                    ti = tarfile.TarInfo(name=m.name)
                    ti.type = m.type
                    ti.mode = m.mode
                    ti.mtime = m.mtime
                    ti.uid = 0
                    ti.gid = 0
                    if m.issym() or m.islnk():
                        ti.linkname = m.linkname.replace(old_pkg, new_pkg)
                        tout.addfile(ti)
                    elif m.isdir():
                        tout.addfile(ti)
                    elif m.isfile():
                        raw = tin.extractfile(m).read()
                        if old_b in raw:
                            raw = raw.replace(old_b, new_b)
                        ti.size = len(raw)
                        tout.addfile(ti, io.BytesIO(raw))
                    else:
                        tout.addfile(ti)


def resolve_signing_config(dev_mode: bool) -> tuple[Path, str, str, str, bool]:
    if not dev_mode:
        env_candidates = []
        for var in ("MM_RELEASE_KEYSTORE_ENV", "SIGNING_ENV"):
            v = os.environ.get(var)
            if v:
                env_candidates.append(Path(v))
        env_candidates.extend([
            Path.home() / ".keys" / "minimax-signing.env",
            PROJECT.parent / ".minimax-keystore" / "keystore.env",
            Path.home() / ".config" / "minimax-keystore" / "keystore.env",
        ])
        for cand in env_candidates:
            if cand.is_file():
                cfg = parse_env_file(cand)
                ks = Path(cfg.get("MM_RELEASE_KEYSTORE", cfg.get("KEYSTORE", "")))
                if ks.is_file():
                    alias = cfg.get("MM_RELEASE_KEY_ALIAS", cfg.get("KEY_ALIAS", "minimax-release"))
                    sp = cfg.get("MM_RELEASE_STORE_PASS", cfg.get("STORE_PASS", ""))
                    kp = cfg.get("MM_RELEASE_KEY_PASS", cfg.get("KEY_PASS", sp))
                    return (ks, alias, sp, kp, True)
        die(
            "Production release keystore not found! Expected ~/.keys/minimax-signing.env "
            "or MM_RELEASE_KEYSTORE_ENV. Refusing to sign release build with debug key."
        )

    debug_ks = Path.home() / ".android" / "debug.keystore"
    if not debug_ks.is_file():
        debug_ks.parent.mkdir(parents=True, exist_ok=True)
        run_cmd([
            "keytool", "-genkeypair",
            "-keystore", str(debug_ks),
            "-storetype", "PKCS12",
            "-alias", "androiddebugkey",
            "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
            "-storepass", "android", "-keypass", "android",
            "-dname", "CN=Local Dev Build, O=MiniMaxCodeAndroid",
        ])
    return (debug_ks, "androiddebugkey", "android", "android", False)


def main() -> None:
    parser = argparse.ArgumentParser(description="Build MiniMax Code for Android APK")
    parser.add_argument("--dev", action="store_true", help="Build side-by-side dev edition (com.mm.dev)")
    args = parser.parse_args()
    dev_mode = args.dev

    app_env = parse_env_file(PROJECT / "config/app.env")
    pkg = app_env["PKG"]
    pkg_dev = app_env["PKG_DEV"]
    target_pkg = pkg_dev if dev_mode else pkg
    app_name = app_env["APP_NAME_DEV"] if dev_mode else app_env["APP_NAME"]
    version_name = app_env["VERSION_NAME"]
    version_code = app_env["VERSION_CODE"]
    port = app_env["PORT_DEV"] if dev_mode else app_env["PORT"]
    min_api = app_env.get("MIN_API", "28")
    target_sdk = app_env.get("TARGET_SDK", "28")

    aapt = find_sdk_tool("aapt")
    zipalign = find_sdk_tool("zipalign")
    apksigner = find_sdk_tool("apksigner")
    android_jar = PROJECT / "tools/android.jar"
    r8_jar = PROJECT / "tools/r8.jar"
    for req in (android_jar, r8_jar):
        if not req.is_file():
            die(f"Missing build jar: {req}")

    build_dir = PROJECT / "build"
    stage_apk = build_dir / "apk"
    stage_assets = stage_apk / "assets"
    rt_dir = stage_assets / "runtime"
    staging_dir = build_dir / "staging"
    gen_dir = build_dir / "gen"
    obj_dir = build_dir / "obj"
    dex_dir = build_dir / "dex"
    dist_dir = PROJECT / "dist"

    for d in (stage_apk, staging_dir, gen_dir, obj_dir, dex_dir):
        if d.exists():
            shutil.rmtree(d)
        d.mkdir(parents=True, exist_ok=True)
    for f in (build_dir / "unaligned.apk", build_dir / "aligned.apk"):
        if f.exists():
            f.unlink()
    dist_dir.mkdir(parents=True, exist_ok=True)

    # [1/12] Stage & verify minimax-core.tar.zst
    log("[1/12] stage & verify MiniMax Code ARM64 core archive (minimax-core.tar.zst)")
    core_src = PROJECT / "core/minimax-core.tar.zst"
    staged_core = staging_dir / "minimax-core.tar.zst"
    ensure_core_archive(core_src)
    verify_zstd_archive(
        core_src,
        required_members=[
            "bin/node.elf",
            "lib/ld-linux-aarch64.so.1",
            "lib/libc.so.6",
            "minimax-app/minimax-serve.cjs",
            "minimax-app/electron-shim.cjs",
            "minimax-app/dist/main/index.js",
            "minimax-app/out/index.html",
            "minimax-app/android-preload.mjs",
        ],
    )
    if dev_mode:
        log(f"  --dev: rewriting 10-byte prefix {pkg} -> {pkg_dev} inside minimax-core.tar.zst")
        rewrite_tar_zst_prefix(core_src, staged_core, pkg, pkg_dev)
    else:
        shutil.copy2(core_src, staged_core)

    # [2/12] Stage Rust ARM64 JNI bootstrap (libzstd.so + libmm_bootstrap.so)
    log("[2/12] stage native Rust ARM64 JNI bootstrap (libzstd.so + libmm_bootstrap.so)")
    prebuilt_dir = PROJECT / "tools/rust-bootstrap/prebuilt/arm64-v8a"
    lib_zstd = prebuilt_dir / "libzstd.so"
    lib_boot = prebuilt_dir / "libmm_bootstrap.so"
    if not lib_zstd.is_file() or not lib_boot.is_file():
        die(f"Missing prebuilt ARM64 native libs under {prebuilt_dir}")
    stage_jni = stage_apk / "lib/arm64-v8a"
    stage_jni.mkdir(parents=True, exist_ok=True)
    shutil.copy2(lib_zstd, stage_jni / "libzstd.so")
    shutil.copy2(lib_boot, stage_jni / "libmm_bootstrap.so")

    # [3/12] Assemble assets/runtime
    log("[3/12] assemble assets/runtime + assets/core-archive")
    for sub in ("bin", "certs", "seed", "bundled-skills"):
        (rt_dir / sub).mkdir(parents=True, exist_ok=True)
    for item in (PROJECT / "core/tools").iterdir():
        if item.is_file():
            shutil.copy2(item, rt_dir / "bin" / item.name)
    for item in (PROJECT / "core/certs").iterdir():
        if item.is_file():
            shutil.copy2(item, rt_dir / "certs" / item.name)
    for item in (PROJECT / "core/seed").iterdir():
        if item.is_file():
            shutil.copy2(item, rt_dir / "seed" / item.name)
    skills_src = PROJECT / "core/bundled-skills"
    if skills_src.is_dir():
        shutil.copytree(skills_src, rt_dir / "bundled-skills", dirs_exist_ok=True)

    # [4/12] Generate assets/runtime/manifest.json
    log("[4/12] generate assets/runtime/manifest.json")
    manifest_files: dict[str, str] = {}
    for dp, _, fns in os.walk(rt_dir):
        for fn in sorted(fns):
            full = Path(dp) / fn
            rel = full.relative_to(rt_dir).as_posix()
            if rel == "manifest.json":
                continue
            manifest_files[rel] = sha256_file(full)
    core_sha = sha256_file(staged_core)
    manifest_path = rt_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "schema": 1,
                "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "core_archive_sha256": core_sha,
                "files": manifest_files,
            },
            indent=2,
            sort_keys=True,
        )
        + "\n",
        encoding="utf-8",
    )
    log(f"  manifest entries={len(manifest_files)}, core_archive_sha256={core_sha[:16]}...")

    # [5/12] Stage assets/web
    log("[5/12] stage assets/web")
    web_dst = stage_assets / "web"
    shutil.copytree(PROJECT / "web", web_dst)
    for req in ("__mm_android_boot.js", "__mm_plugins_catalog.json", "minimax-icon.png"):
        if not (web_dst / req).is_file():
            die(f"Missing web asset: web/{req}")

    # [6/12] Stage assets/env (excluding bootstrap.tar.zst from aapt so it goes in ZIP_STORED)
    log("[6/12] stage assets/env (Bionic toolchain + mm-box + rg + bootstrap.tar.zst)")
    env_dst = stage_assets / "env"
    shutil.copytree(PROJECT / "env/pkg", env_dst / "pkg")
    shutil.copytree(PROJECT / "env/overlay", env_dst / "overlay")
    bootstrap_src = PROJECT / "env/bootstrap/bootstrap.tar.zst"
    verify_zstd_archive(bootstrap_src)
    staged_bootstrap = staging_dir / "bootstrap.tar.zst"
    if dev_mode:
        log(f"  --dev: rewriting 10-byte prefix {pkg} -> {pkg_dev} in env overlay & bootstrap.tar.zst")
        old_b, new_b = pkg.encode("ascii"), pkg_dev.encode("ascii")
        for p in (env_dst / "overlay").rglob("*"):
            if p.is_file():
                d = p.read_bytes()
                if old_b in d:
                    p.write_bytes(d.replace(old_b, new_b))
        rewrite_tar_zst_prefix(bootstrap_src, staged_bootstrap, pkg, pkg_dev)
    else:
        shutil.copy2(bootstrap_src, staged_bootstrap)

    # [7/12] Generate BuildConfig.java + gen.xml + R.java
    log("[7/12] gen_android_config + aapt R.java")
    gen_env = os.environ.copy()
    gen_env["DEV_MODE"] = "1" if dev_mode else "0"
    run_cmd(
        [sys.executable, str(PROJECT / "build/tools/gen_android_config.py"), str(PROJECT / "config/app.env"), str(gen_dir)],
        env=gen_env,
    )
    # Sync generated gen.xml into app res only on release builds
    res_dir = PROJECT / "app/src/main/res"
    manifest_xml = PROJECT / "app/src/main/AndroidManifest.xml"
    if not dev_mode:
        shutil.copy2(gen_dir / "res/values/gen.xml", res_dir / "values/gen.xml")
        target_manifest = manifest_xml
        target_res = res_dir
    else:
        dev_res = build_dir / "dev_res"
        if dev_res.exists():
            shutil.rmtree(dev_res)
        shutil.copytree(res_dir, dev_res)
        shutil.copy2(gen_dir / "res/values/gen.xml", dev_res / "values/gen.xml")
        dev_gen = (dev_res / "values/gen.xml").read_text(encoding="utf-8")
        dev_gen = dev_gen.replace(f">{app_env['APP_NAME']}<", f">{app_name}<").replace(
            f">{app_env['PORT']}<", f">{port}<"
        )
        (dev_res / "values/gen.xml").write_text(dev_gen, encoding="utf-8")
        dev_manifest = build_dir / "dev_manifest" / "AndroidManifest.xml"
        dev_manifest.parent.mkdir(parents=True, exist_ok=True)
        mtxt = manifest_xml.read_text(encoding="utf-8").replace(pkg, pkg_dev)
        dev_manifest.write_text(mtxt, encoding="utf-8")
        target_manifest = dev_manifest
        target_res = dev_res

    run_cmd([
        aapt, "package", "-f", "-m",
        "--min-sdk-version", min_api,
        "--target-sdk-version", target_sdk,
        "--version-code", version_code,
        "--version-name", version_name,
        "-J", str(gen_dir),
        "-M", str(target_manifest),
        "-S", str(target_res),
        "-I", str(android_jar),
    ])

    # [8/12] Compile Java sources (javac --release 17)
    java_sources = sorted(p.as_posix() for p in (PROJECT / "app/src/main/java").rglob("*.java"))
    gen_sources = sorted(p.as_posix() for p in gen_dir.rglob("*.java"))
    log(f"[8/12] javac (--release 17): {len(java_sources)} app + {len(gen_sources)} generated sources")
    argfile = staging_dir / "javac_sources.txt"
    argfile.write_text("\n".join(f'"{s}"' for s in (gen_sources + java_sources)), encoding="utf-8")
    run_cmd([
        "javac", "--release", "17", "-encoding", "UTF-8",
        "-J-Dfile.encoding=UTF-8", "-J-Dsun.jnu.encoding=UTF-8",
        "-d", str(obj_dir),
        "-cp", str(android_jar),
        f"@{argfile}",
    ])

    # [9/12] Compile bytecode to DEX via R8/D8
    class_files = sorted(obj_dir.rglob("*.class"))
    log(f"[9/12] d8 (min-api {min_api}): {len(class_files)} class files")
    classes_jar = staging_dir / "classes.jar"
    with zipfile.ZipFile(classes_jar, "w", compresslevel=0) as jf:
        for cf in class_files:
            jf.write(cf, cf.relative_to(obj_dir).as_posix())
    run_cmd([
        "java", "-cp", str(r8_jar), "com.android.tools.r8.D8",
        "--output", str(dex_dir),
        "--lib", str(android_jar),
        "--min-api", min_api,
        str(classes_jar),
    ])
    dex_files = sorted(dex_dir.glob("classes*.dex"))
    if not dex_files:
        die("d8 produced no classes.dex")

    # [10/12] Package unaligned.apk with aapt + inject classes.dex + ZIP_STORED .so & .tar.zst
    log("[10/12] aapt package + inject classes.dex + ZIP_STORED native .so & .tar.zst archives")
    unaligned_apk = build_dir / "unaligned.apk"
    run_cmd([
        aapt, "package", "-f",
        "--min-sdk-version", min_api,
        "--target-sdk-version", target_sdk,
        "--version-code", version_code,
        "--version-name", version_name,
        "-M", str(target_manifest),
        "-S", str(target_res),
        "-I", str(android_jar),
        "-A", str(stage_assets),
        "-F", str(unaligned_apk),
    ])

    with zipfile.ZipFile(unaligned_apk, "a") as zf:
        for dex in dex_files:
            zf.write(dex, dex.name, compress_type=zipfile.ZIP_DEFLATED)
        for so in sorted(stage_jni.glob("*.so")):
            zf.write(so, f"lib/arm64-v8a/{so.name}", compress_type=zipfile.ZIP_STORED)
        zf.write(
            staged_bootstrap,
            "assets/env/bootstrap/bootstrap.tar.zst",
            compress_type=zipfile.ZIP_STORED,
        )
        zf.write(
            staged_core,
            "assets/core-archive/minimax-core.tar.zst",
            compress_type=zipfile.ZIP_STORED,
        )

    # [11/12] zipalign -p 4 + apksigner sign (v1+v2+v3 production RSA-4096)
    aligned_apk = build_dir / "aligned.apk"
    out_apk = dist_dir / (f"MiniMaxCode-dev-v{version_name}.apk" if dev_mode else f"MiniMaxCode-v{version_name}.apk")
    ks_path, ks_alias, store_pass, key_pass, is_prod = resolve_signing_config(dev_mode)
    log(f"[11/12] zipalign (-P 16 4) + apksigner sign ({'PRODUCTION RSA-4096' if is_prod else 'DEV DEBUG'}: {ks_alias})")
    za_res = subprocess.run([zipalign, "-f", "-P", "16", "4", str(unaligned_apk), str(aligned_apk)])
    if za_res.returncode != 0:
        run_cmd([zipalign, "-f", "-p", "4", str(unaligned_apk), str(aligned_apk)])
    apksigner_jar = Path(apksigner).parent / "lib" / "apksigner.jar"
    sign_env = os.environ.copy()
    sign_env["MM_KS_PASS"] = store_pass
    sign_env["MM_KEY_PASS"] = key_pass
    sign_base = ["java", "-jar", str(apksigner_jar)] if apksigner_jar.is_file() else [apksigner]
    run_cmd(
        sign_base + [
            "sign",
            "--min-sdk-version", "21",
            "--v1-signing-enabled", "true",
            "--v2-signing-enabled", "true",
            "--v3-signing-enabled", "true",
            "--ks", str(ks_path),
            "--ks-key-alias", ks_alias,
            "--ks-pass", "env:MM_KS_PASS",
            "--key-pass", "env:MM_KEY_PASS",
            "--out", str(out_apk),
            str(aligned_apk),
        ],
        env=sign_env,
    )

    # [12/12] Verify APK signature, alignment, and ZIP_STORED invariants
    log("[12/12] apksigner verify + ZIP_STORED invariant check")
    run_cmd(sign_base + ["verify", "--verbose", "--print-certs", str(out_apk)])
    with zipfile.ZipFile(out_apk, "r") as zf:
        for stored_name in (
            "lib/arm64-v8a/libzstd.so",
            "lib/arm64-v8a/libmm_bootstrap.so",
            "assets/env/bootstrap/bootstrap.tar.zst",
            "assets/core-archive/minimax-core.tar.zst",
        ):
            info = zf.getinfo(stored_name)
            if info.compress_type != zipfile.ZIP_STORED:
                die(f"Invariant failed: {stored_name} is compressed (must be ZIP_STORED for Rust mmap)")

    apk_sha = sha256_file(out_apk)
    size_mb = out_apk.stat().st_size / (1024 * 1024)
    log(f"SUCCESS: {out_apk} ({size_mb:.2f} MiB)")
    log(f"APK SHA-256: {apk_sha}")


if __name__ == "__main__":
    main()
