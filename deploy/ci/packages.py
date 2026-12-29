"""Inspect exactly the files consumed by Amber's updater. No network access."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import subprocess
import sys
import tarfile
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
PACKAGES = {
    "darwin-arm64": "amber-web-darwin-arm64.zip",
    "linux-amd64": "amber-web-linux-amd64.tar.gz",
    "linux-arm64": "amber-web-linux-arm64.tar.gz",
    "windows-amd64": "amber-web-windows-amd64.zip",
}
SUMS = "SHA256SUMS"
LICENSES = {"LICENSE-" + name for name in (
    "amber", "ghostty", "ghostty-web", "go", "klauspost-compress", "preview", "qrcode", "toml",
    "websocket.txt", "x-sys", "zstd",
)}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inventory(directory, seal=False):
    expected = set(PACKAGES.values())
    if not seal:
        expected.add(SUMS)
    files = list(directory.iterdir())
    if {p.name for p in files} != expected or any(
            p.is_symlink() or not p.is_file() or not 0 < p.stat().st_size <= 64 << 20
            for p in files):
        raise ValueError("expected only the four supported packages and applicable manifest")
    body = "".join(f"{sha(directory / n)}  {n}\n" for n in sorted(PACKAGES.values()))
    manifest = directory / SUMS
    if seal:
        with manifest.open("xb") as f:
            f.write(body.encode("ascii"))
    if manifest.read_bytes() != body.encode("ascii"):
        raise ValueError("SHA256SUMS mismatch")
    return body


def assets():
    # Same byte stream as desktop.loadAssets, independently read from this checkout.
    h = hashlib.sha256()
    desktop = ROOT / "tunnel/internal/desktop"
    paths = [file for line in (desktop / "assets.go").read_text(encoding="utf-8").splitlines()
             if line.startswith("//go:embed ") for file in line.split()[1:]]
    for file in sorted(paths):
        body = (desktop / file).read_bytes()
        h.update(f"{Path(file).name}:{len(body)}:".encode())
        h.update(body)
    return h.hexdigest()[:32]


def smoke(directory, target):
    system, arch = target.split("-")
    native = {"Darwin": "darwin", "Linux": "linux", "Windows": "windows"}[platform.system()]
    machine = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "amd64",
               "amd64": "amd64"}[platform.machine().lower()]
    if (native, machine) != (system, arch):
        raise ValueError(f"expected {target}, got {native}-{machine}")
    binary = {"linux": "amber-web", "darwin": "MacOS/AmberWeb", "windows": "amber-web.exe"}[system]
    path = directory / PACKAGES[target]
    prefix = "Amber Web.app/Contents/" if system == "darwin" else f"amber-web-{target}/"
    resources = "Resources/" if system == "darwin" else ""
    license_dir = resources or "licenses/"
    notices = {
        prefix + license_dir + "LICENSE-amber": ROOT / "LICENSE",
        prefix + license_dir + "LICENSE-qrcode": ROOT / "tunnel/internal/desktop/ui/LICENSE-qrcode",
        prefix + license_dir + "LICENSE-preview": ROOT / "tunnel/internal/desktop/ui/LICENSE-preview",
    }
    template = resources + "amber-web.example.toml"
    files = {binary, template} | {license_dir + s for s in LICENSES}
    files |= {"linux": {"amber-web.service", "amber-web.busybox"},
              "windows": {"README.md", "windows.ps1"},
              "darwin": {"Info.plist", "_CodeSignature/CodeResources", "Resources/Amber.icns"}}[system]
    with tempfile.TemporaryDirectory() as name:
        base = Path(name)
        if system == "linux":
            with tarfile.open(path, "r:gz") as tar:
                members = [m for m in tar if not m.isdir()]
                if any(not m.isfile() or not m.size for m in members):
                    raise ValueError("invalid tar entry")
                names = [m.name for m in members]
                entry = tar.getmember(prefix + binary)
                if not entry.mode & 0o111:
                    raise ValueError("lost executable mode")
                exe = base / binary
                exe.write_bytes(tar.extractfile(entry).read())
                exe.chmod(0o700)
                example = tar.extractfile(prefix + template).read()
                packaged = {key: tar.extractfile(key).read() for key in notices}
        else:
            with ZipFile(path) as z:
                names = z.namelist()
                if any(not m.file_size or m.external_attr >> 16 & 0o170000 != 0o100000
                       for m in z.infolist()):
                    raise ValueError("invalid zip entry")
                example = z.read(prefix + template)
                packaged = {key: z.read(key) for key in notices}
                if system == "windows":
                    exe = base / binary
                    exe.write_bytes(z.read(prefix + binary))
                    if z.read(prefix + "windows.ps1") != (ROOT / "deploy/windows.ps1").read_bytes():
                        raise ValueError("unexpected installer")
        for key, source in notices.items():
            if packaged[key] != source.read_bytes():
                raise ValueError(f"packaged license differs from source: {key}")
        if sorted(names) != sorted(prefix + f for f in files):
            raise ValueError(f"unexpected {target} release tree: {names}")
        if system == "darwin":
            subprocess.run(["ditto", "-x", "-k", path, base], check=True)
            subprocess.run(["codesign", "--verify", "--strict", base / "Amber Web.app"], check=True)
            exe = base / prefix / binary
            info = plistlib.loads((base / prefix / "Info.plist").read_bytes())
            if (info["CFBundleShortVersionString"], info["CFBundleVersion"]) != (
                    os.environ["AMBER_VERSION"], os.environ["AMBER_BUILD"]):
                raise ValueError("Info.plist version mismatch")
        if example != (ROOT / "tunnel/cmd/amber-web/amber-web.example.toml").read_bytes():
            raise ValueError("packaged TOML differs from the public template")
        # Windows creates a dedicated HC session on first use. The example
        # in the archive is still the shared and unmodified public template.
        if system == "windows":
            example = example.replace(b"[hc]", b'[hc]\nsession = "amber-web"', 1)
        if subprocess.check_output([exe, "--print-config"], timeout=15) != example:
            raise ValueError("incorrect platform-specific default configuration")
        actual = json.loads(subprocess.check_output([exe, "--version-json"], timeout=15))
        expected = dict(os=system, arch=arch, version=os.environ["AMBER_VERSION"],
                        build=os.environ["AMBER_BUILD"], commit=os.environ["AMBER_COMMIT"][:12],
                        assets=assets())
        if actual != expected:
            raise ValueError(f"expected {expected}, got {actual}")
        print(json.dumps(actual, sort_keys=True))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=["seal", "verify", *PACKAGES])
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    if args.operation in ("seal", "verify"):
        sys.stdout.write(inventory(args.directory, seal=args.operation == "seal"))
    else:
        smoke(args.directory, args.operation)
