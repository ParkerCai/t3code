"""POSIX half of bun fork/mac.ts. Stage in a native filesystem so framework symlinks survive."""

import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import zipfile

ROOT, CACHE, OUTPUT = map(Path, sys.argv[1:4])
ARCHIVE, CPU = sys.argv[4:6]
if CPU not in ("arm64", "x64"):
    raise ValueError(CPU)
STAGE = CACHE / CPU
PKG = json.loads((STAGE / "package.json").read_text())
ID = "local.p3.desktop"
CHIP = "Apple-Silicon" if CPU == "arm64" else "Intel"
SIGNER = "apple-codesign-0.29.0-x86_64-unknown-linux-musl"
SIGNER_HASH = "dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002"
REPORTING = re.compile(rb"ingest\.t3\.codes|phc_[a-z0-9]{20,}|api\.axiom\.co|expo-observe|/v1/mobile/observe|t3code.analytics.device-id", re.I)


def require(value, reason):
    if not value:
        raise RuntimeError(str(reason))


def rename_executable(bundle, identifier):
    info = bundle / "Contents/Info.plist"
    plist = plistlib.loads(info.read_bytes())
    # Electron helper bundles can inherit the executable name from the .app directory.
    old = plist.get("CFBundleExecutable", bundle.stem)
    new = old.replace("Electron", "P3", 1)
    target = bundle.with_name(new + ".app")
    binary = bundle / "Contents/MacOS" / old
    binary.rename(binary.with_name(new))
    plist.update(CFBundleExecutable=new, CFBundleIdentifier=identifier, CFBundleName=new,
                 CFBundleDisplayName=new, CFBundleShortVersionString=PKG["version"],
                 CFBundleVersion=PKG["version"])
    if identifier == ID:
        # The stock default app is replaced by a signed, unpacked Resources/app tree.
        resources = bundle / "Contents/Resources"
        (resources / "default_app.asar").unlink()
        (resources / "electron.icns").unlink()
        shutil.copyfile(CACHE / "P3.icns", resources / "P3.icns")
        plist.pop("ElectronAsarIntegrity", None)
        plist.update(
            CFBundleIconFile="P3.icns",
            LSApplicationCategoryType="public.app-category.developer-tools",
            NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac=True,
            NSLocalNetworkUsageDescription="P3 connects to local development servers and remote environments you select.",
            NSScreenCaptureUsageDescription="P3 captures the active window when you use the capture shortcut.",
            NSCameraUsageDescription="Pages and commands you run in P3 can request camera access.",
            NSMicrophoneUsageDescription="P3 uses the microphone for voice input when you request it.",
            NSAppleEventsUsageDescription="Commands you run in P3 can request permission to control other apps.",
        )
        print("Electron minimum macOS:", plist["LSMinimumSystemVersion"], flush=True)
    info.write_bytes(plistlib.dumps(plist))
    bundle.rename(target)
    return target


def include(relative):
    parts = relative.parts
    if any(p.startswith(".") for p in parts) or relative.suffix.lower() in {".map", ".dll", ".exe", ".so", ".pdb"}:
        return False
    if parts[0] == "typescript" or parts[:2] == ("node-pty", "third_party"):
        return False
    if parts[:3] == ("@cursor", "sdk", "dist") and len(parts) >= 4 and parts[3] in ("bundled", "esm"):
        return False
    if "prebuilds" in parts:
        i = parts.index("prebuilds") + 1
        if i < len(parts) and parts[i] != "darwin-" + CPU:
            return False
    if parts[:3] == ("onnxruntime-node", "bin", "napi-v6"):
        if len(parts) >= 4 and parts[3] != "darwin":
            return False
        if len(parts) >= 5 and parts[4] != CPU:
            return False
        if re.fullmatch(r"libonnxruntime\.1\.\d+\.\d+\.dylib", relative.name):
            return False
    return True


def copy_payload(source, dest, modules=False):
    for base, dirs, files in os.walk(source):
        rel = Path(base).relative_to(source)
        here = dest / rel
        here.mkdir(parents=True, exist_ok=True)
        dirs[:] = [d for d in dirs if include(rel / d) and not (Path(base) / d).is_symlink()]
        for f in files:
            if not include(rel / f):
                continue
            target = here / f
            origin = Path(base) / f
            if origin.is_symlink():
                require(origin.resolve().is_relative_to(source.resolve()), origin)
            shutil.copyfile(origin, target)
            if not modules and target.suffix in (".js", ".cjs", ".mjs"):
                require(not REPORTING.search(target.read_bytes()), "Reporting endpoint in " + str(rel / f))
            if f in ("rg", "cursorsandbox", "spawn-helper") or target.suffix in (".node", ".dylib"):
                target.chmod(0o755)


def stage(tmp):
    # Only the pinned Electron release is unpacked here. unzip preserves symbolic links and Unix modes.
    runtime = CACHE / ARCHIVE
    hashes = json.loads((ROOT / "node_modules/electron/checksums.json").read_text())
    require(hashlib.sha256(runtime.read_bytes()).hexdigest() == hashes[ARCHIVE], "Electron checksum mismatch")
    subprocess.run(["unzip", "-q", str(runtime), "-d", str(tmp)], check=True)
    app = rename_executable(tmp / "Electron.app", ID)
    contents = app / "Contents"
    helpers = list((contents / "Frameworks").glob("Electron Helper*.app"))
    require(len(helpers) == 4, "Unexpected helper layout")
    for helper in helpers:
        role = helper.stem.removeprefix("Electron Helper").strip(" ()").lower()
        rename_executable(helper, ID + ".helper" + ("." + role if role else ""))
    resources = contents / "Resources"
    code = resources / "app"
    code.mkdir()
    pkg = {k: v for k, v in PKG.items() if k != "patchedDependencies"}
    (code / "package.json").write_text(json.dumps(pkg, indent=2) + "\n")
    shutil.copyfile(ROOT / "fork/mac-entry.cjs", code / "p3.cjs")
    licenses = resources / "Licenses"
    licenses.mkdir()
    for path, name in [(tmp / "LICENSE", "Electron.txt"), (tmp / "LICENSES.chromium.html", "Chromium.html"),
                       (ROOT / "LICENSE", "T3-Code.txt"), (ROOT / "packages/shared/src/highlighter/LICENSE", "Highlighter.txt")]:
        shutil.copyfile(path, licenses / name)
    for directory in ["apps/desktop/dist-electron", "apps/server/dist"]:
        copy_payload(ROOT / directory, code / directory)
    copy_payload(STAGE / "node_modules", code / "node_modules", modules=True)
    client = code / "apps/server/dist/client/index.html"
    require("<title>P3</title>" in client.read_text(), "Missing P3 web build")
    require("T3CODE_DESKTOP_USER_DATA_DIR" in (code / "apps/desktop/dist-electron/main.cjs").read_text(), "Missing profile support")
    for name in [pkg["main"], "apps/desktop/dist-electron/boot.cjs", "apps/desktop/dist-electron/preload.cjs",
                 "apps/server/dist/bin.mjs", "node_modules/playwright-core/index.js",
                 f"node_modules/node-pty/prebuilds/darwin-{CPU}/pty.node",
                 f"node_modules/node-pty/prebuilds/darwin-{CPU}/spawn-helper",
                 f"node_modules/@napi-rs/keyring-darwin-{CPU}/keyring.darwin-{CPU}.node",
                 f"node_modules/@yuuang/ffi-rs-darwin-{CPU}/ffi-rs.darwin-{CPU}.node",
                 f"node_modules/@ff-labs/fff-bin-darwin-{CPU}/libfff_c.dylib",
                 f"node_modules/@koromix/koffi-darwin-{CPU}/darwin_{CPU}/koffi.node"]:
        require((code / name).is_file(), "Missing runtime component: " + name)
    for name in pkg["dependencies"]:
        require((code / "node_modules" / name / "package.json").is_file(), "Missing " + name)
    return app


def is_macho(path):
    if path.is_symlink() or not path.is_file():
        return False
    with path.open("rb") as handle:
        return handle.read(4) in (b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf", b"\xcf\xfa\xed\xfe")


def sign(tmp, app):
    if sys.platform == "darwin":
        loose = [str(path) for path in (app / "Contents/Resources").rglob("*") if is_macho(path)]
        subprocess.run(["codesign", "--force", "--sign", "-", *loose], check=True)
        subprocess.run(["codesign", "--force", "--deep", "--sign", "-", str(app)], check=True)
        subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
        return
    signer = tmp / "rcodesign"
    archive = CACHE / (SIGNER + ".tar.gz")
    require(hashlib.sha256(archive.read_bytes()).hexdigest() == SIGNER_HASH, "Unexpected signer")
    with tarfile.open(archive) as tar:
        signer.write_bytes(tar.extractfile(SIGNER + "/rcodesign").read())
    signer.chmod(0o700)
    subprocess.run([str(signer), "sign", str(app)], cwd=tmp, check=True)


def verify_native(path, start, length):
    # Verify the CodeDirectory slots rather than ask rcodesign's CMS verifier
    # for an identity. An ad hoc signature has no signing certificate.
    with path.open("rb") as handle:
        handle.seek(start)
        data = memoryview(handle.read(length))
    require(data[:4] == b"\xcf\xfa\xed\xfe", path)
    offset = 32
    for _ in range(struct.unpack_from("<I", data, 16)[0]):
        cmd, size = struct.unpack_from("<II", data, offset)
        if cmd == 0x1D:  # LC_CODE_SIGNATURE
            pos, n = struct.unpack_from("<II", data, offset + 8)
            break
        offset += size
    else:
        raise ValueError(f"Missing code signature in {path.name}")
    sig = data[pos:pos+n]
    magic, total, count = struct.unpack_from(">III", sig)
    require(magic == 0xFADE0CC0 and total <= len(sig), path)
    slots = dict(struct.unpack_from(">II", sig, 12 + 8*i) for i in range(count))
    directory = sig[slots[0]:]
    magic, _, _, flags, hashes, _, specials, pages, limit, width, algorithm, _, exponent = struct.unpack_from(">9I4B", directory)
    require(magic == 0xFADE0C02 and flags & 2 and limit == pos, "Missing ad hoc seal: " + str(path))
    digest = {1: hashlib.sha1, 2: hashlib.sha256, 3: hashlib.sha256, 4: hashlib.sha384}[algorithm]
    block = (1 << exponent) if exponent else limit
    require((limit + block - 1) // block == pages, "Invalid page count")

    def matches(index, value):
        at = hashes + width * index
        return digest(value).digest()[:width] == directory[at:at+width]

    for page in range(pages):
        require(matches(page, data[page*block:min(limit, (page+1)*block)]), f"Code page mismatch: {path.name} {page}")
    if path.parent.name == "MacOS":
        bundle = path.parent.parent
        require(specials >= 3 and matches(-1, (bundle / "Info.plist").read_bytes()), "Info.plist seal mismatch")
        require(matches(-3, (bundle / "_CodeSignature/CodeResources").read_bytes()), "Resource seal mismatch")


def verify_resources(app):
    root = app / "Contents"
    files = plistlib.loads((root / "_CodeSignature/CodeResources").read_bytes())["files2"]
    count = 0
    for name, seal in files.items():
        path = root / name
        if "hash2" in seal:
            require(path.resolve().is_relative_to(app), path)
            require(hashlib.sha256(path.read_bytes()).digest() == seal["hash2"], "Resource mismatch: " + name)
            count += 1
    for file in ["Resources/P3.icns", "Resources/app/p3.cjs", "Resources/app/apps/desktop/dist-electron/main.cjs",
                 "Resources/app/apps/server/dist/bin.mjs", "Resources/app/apps/server/dist/client/index.html"]:
        require("hash2" in files.get(file, {}), "Unsealed resource: " + file)
    print("Checked", count, "signed resource hashes", flush=True)


def inspect_macho(path):
    with path.open("rb") as f:
        header = f.read(32)
        if header[:4] in (b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf"):
            size = 20 if header[3] == 190 else 32
            count = struct.unpack_from(">I", header, 4)[0]
            require(0 < count < 16, path)
            f.seek(8)
            entries = [struct.unpack_from(">IIQQ" if size == 32 else ">IIII", f.read(size)) for _ in range(count)]
            arches = [entry[0] for entry in entries]
            for _, _, start, length in entries:
                verify_native(path, start, length)
        elif header[:4] == b"\xcf\xfa\xed\xfe":
            arches = [struct.unpack_from("<I", header, 4)[0]]
            verify_native(path, 0, path.stat().st_size)
        else:
            require(path.suffix not in (".node", ".dylib"), "Invalid native library: " + str(path))
            return False
        require((0x0100000C if CPU == "arm64" else 0x01000007) in arches, "Wrong CPU: " + str(path))
        return True


def archive(app):
    filename = f"P3-macOS-{CHIP}.zip"
    dst = OUTPUT / filename
    require(not dst.exists(), "Output already exists: " + str(dst))
    natives = 0
    files = 0
    paths = sorted(app.rglob("*"))
    for path in paths:
        if path.is_symlink():
            require(path.resolve(strict=True).is_relative_to(app), "Invalid symlink: " + str(path))
        elif path.is_file():
            files += 1
            if inspect_macho(path):
                natives += 1
                require(os.access(path, os.X_OK), "Not executable: " + str(path))
    require(natives >= 20, "Incomplete Mac payload")
    require((app / "Contents/_CodeSignature/CodeResources").is_file(), "Missing bundle seal")
    verify_resources(app)
    tmp = app.parent / filename
    subprocess.run(["zip", "-q", "-y", "-r", "-5", str(tmp), app.name], cwd=app.parent, check=True)
    with zipfile.ZipFile(tmp) as z:
        require(z.testzip() is None, "Bad zip file")
        require(z.getinfo("P3.app/Contents/MacOS/P3").external_attr >> 16 & 0o111, "Missing executable bit")
        current = "P3.app/Contents/Frameworks/Electron Framework.framework/Versions/Current"
        require(stat.S_ISLNK(z.getinfo(current).external_attr >> 16), "Missing framework symlink")
    with tmp.open("rb") as src, dst.open("xb") as dest:
        shutil.copyfileobj(src, dest)
    print(filename, "verified:", natives, "native binaries,", files, "files,", dst.stat().st_size, "bytes", flush=True)


with tempfile.TemporaryDirectory(prefix="p3-mac-") as temp:
    scratch = Path(temp).resolve()
    print("Staging", CHIP, flush=True)
    bundle = stage(scratch)
    print("Signing", CHIP, flush=True)
    sign(scratch, bundle)
    archive(bundle)
