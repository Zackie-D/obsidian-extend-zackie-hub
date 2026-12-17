"""Package only installable files. Never include data.json from a test vault."""
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

dist = Path(__file__).resolve().parents[1] / "dist"
folder = dist / "zackie-workbench"
manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
version = manifest["version"]
if manifest["id"] != folder.name or not all(p.isdigit() for p in version.split(".")):
    raise ValueError("Invalid plugin ID or version")

archive = dist / f"{folder.name}-{version}.zip"
assets = {f"{folder.name}/{name}": (folder / name).read_bytes()
          for name in ("main.js", "manifest.json")}
with ZipFile(archive, "w") as package:
    for path, data in assets.items():
        data.decode("utf-8")
        info = ZipInfo(path)
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        package.writestr(info, data, compress_type=ZIP_DEFLATED)

with ZipFile(archive) as package:
    if package.namelist() != list(assets) or any(package.read(k) != v for k, v in assets.items()):
        raise ValueError("Archive verification failed")
print(hashlib.sha256(archive.read_bytes()).hexdigest(), archive.name)
