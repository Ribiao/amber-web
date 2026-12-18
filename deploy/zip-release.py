"""Zip an explicit release tree without host metadata or symlinks."""
import hashlib
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(sys.argv[1]).resolve(strict=True)
archive = Path(sys.argv[2])
with ZipFile(archive, "x", ZIP_DEFLATED) as z:
    for p in sorted(root.rglob("*")):
        if p.is_symlink() or p.name.startswith("."):
            raise ValueError("unexpected release entry: " + p.name)
        if p.is_dir():
            continue
        info = ZipInfo(p.relative_to(root.parent).as_posix())
        info.create_system = 3
        info.external_attr = (0o100755 if p.stat().st_mode & 0o111 else 0o100644) << 16
        z.writestr(info, p.read_bytes(), compress_type=ZIP_DEFLATED)
print(hashlib.sha256(archive.read_bytes()).hexdigest(), " " + archive.name)
