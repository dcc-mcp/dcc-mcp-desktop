"""Stage one verified DCC Assistant release into a new, build-owned web root."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PureWindowsPath
import re
import shutil
import stat
import tempfile
import zipfile


# This is a static frontend, not a general-purpose archive importer.
MAX_ARCHIVE = 64 * 1024 * 1024
MAX_EXPANDED = 192 * 1024 * 1024
MAX_ENTRIES = 8192
SEGMENT = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._-]*")


def preview_inventory(bundle: zipfile.ZipFile, size: int, digest: str) -> dict:
    """Mirror the native preview's public subset of an authenticated static ZIP."""
    if len(bundle.infolist()) > 512 or size > 32 * 1024 * 1024:
        raise ValueError("Preview ZIP exceeds native limits")
    assets = {}
    total = 0
    for item in bundle.infolist():
        name = item.filename
        if name != "host.js" and not name.startswith("assets/"):
            continue
        if name != "host.js" and (
            ".." in name or not re.fullmatch(r"assets/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(js|css|webp|png|svg)", name)
        ):
            raise ValueError("Unsupported preview asset")
        total += item.file_size
        if not item.file_size or item.file_size > 4 * 1024 * 1024 or total > 32 * 1024 * 1024:
            raise ValueError("Preview asset exceeds native limits or is empty")
        assets[name] = hashlib.sha256(bundle.read(item)).hexdigest()
    sheets = [name for name in assets if name.endswith(".css")]
    if len(sheets) != 1 or "host.js" not in assets:
        raise ValueError("Expected host.js and one preview stylesheet")
    return {"assets": assets, "bytes": size, "entries": len(bundle.infolist()),
            "css": sheets[0], "sha256": digest}


def stage(archive: Path, sha256: str, destination: Path, *, preview=False) -> dict | None:
    if not re.fullmatch(r"[0-9a-fA-F]{64}", sha256):
        raise ValueError("A 64-digit SHA-256 pin from a trusted source is required")
    if os.path.lexists(destination):
        raise ValueError("Refusing to replace an existing web root")
    # Hash and extract the same bounded snapshot, even if the source changes.
    with archive.open("rb") as source:
        snapshot = source.read(MAX_ARCHIVE + 1)
    if len(snapshot) > MAX_ARCHIVE:
        raise ValueError("Archive exceeds the compressed size limit")
    if hashlib.sha256(snapshot).hexdigest() != sha256.lower():
        raise ValueError("Assistant release SHA-256 mismatch")

    with zipfile.ZipFile(io.BytesIO(snapshot)) as bundle:
        members = bundle.infolist()
        if len(members) > MAX_ENTRIES or sum(m.file_size for m in members) > MAX_EXPANDED:
            raise ValueError("Archive exceeds the entry count or expanded size limit")
        # Only publish the completed directory. Its parent is a trusted build
        # directory, never an extraction target supplied by the bundle.
        with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
            root = Path(tmp) / "web"
            root.mkdir()
            paths = {}
            has_entry = False
            for member in members:
                # orig_filename preserves NULs/backslashes that ZipInfo.filename
                # can truncate/normalize. Apply the same policy on every OS.
                original = member.orig_filename
                directory = original.endswith("/")
                parts = original.removesuffix("/").split("/")
                if len(original) > 240 or any(
                    not SEGMENT.fullmatch(p) or p.endswith(".") or PureWindowsPath(p).is_reserved()
                    for p in parts
                ):
                    raise ValueError("Unsafe or non-portable archive path")
                mode = stat.S_IFMT(member.external_attr >> 16)
                if member.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                    raise ValueError("Only stored or DEFLATE-compressed ZIP entries are supported")
                if (member.flag_bits & 1 or member.external_attr & 0x400
                        or mode not in (0, stat.S_IFDIR if directory else stat.S_IFREG)
                        or (directory and member.file_size)):
                    raise ValueError("Expected only plain files and directories")
                # Detect aliasing even on case-sensitive build machines. An
                # explicit directory after an implicit one is normal ZIP layout.
                for pos in range(1, len(parts) + 1):
                    spelling = "/".join(parts[:pos])
                    key = spelling.lower()
                    is_dir = pos < len(parts) or directory
                    if key in paths and (paths[key] != (spelling, is_dir) or not is_dir):
                        raise ValueError("Conflicting archive paths")
                    paths[key] = (spelling, is_dir)
                output = root.joinpath(*parts)
                if directory:
                    output.mkdir(parents=True, exist_ok=True)
                    continue
                output.parent.mkdir(parents=True, exist_ok=True)
                with bundle.open(member) as source, output.open("xb") as sink:
                    shutil.copyfileobj(source, sink, 64 * 1024)
                if original == "index.html" and member.file_size:
                    has_entry = True
            if not has_entry:
                raise ValueError("Missing non-empty root index.html")
            pin = preview_inventory(bundle, len(snapshot), sha256.lower()) if preview else None
            root.rename(destination)
            return pin


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("sha256")
    parser.add_argument("destination", type=Path, help="New directory under an existing build directory")
    parser.add_argument("--preview-pin", type=Path, help="Write the native preview inventory")
    args = parser.parse_args()
    try:
        pin = stage(args.archive, args.sha256, args.destination, preview=args.preview_pin is not None)
        if args.preview_pin:
            with args.preview_pin.open("x", encoding="utf-8", newline="\n") as output:
                output.write(json.dumps(pin, indent=2, sort_keys=True) + "\n")
    except (ValueError, OSError, zipfile.BadZipFile, NotImplementedError) as error:
        parser.exit(1, f"Cannot stage Assistant web bundle: {error}\n")
