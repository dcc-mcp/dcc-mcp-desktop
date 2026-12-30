"""Stage the exact panel ZIP for Windows installers, without rebuilding it."""

import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_buddy_preview import BUILD_PIN, NATIVE_PIN, REPO, release_digest  # noqa: E402
from stage_assistant_web import preview_inventory  # noqa: E402


RESOURCE = REPO / "src-tauri/binaries/dcc-assistant-web.zip"
MAX_BYTES = 32 * 1024 * 1024


def download(pin, directory):
    repo = pin["upstream_repository"]
    run_id = str(pin.get("upstream_ci_run", ""))
    commit = pin.get("upstream_commit", "")
    event = pin.get("upstream_event", "push")
    # verify.yml names artifacts with github.sha, the merge commit for PRs.
    revision = pin.get("upstream_merge_commit") if event == "pull_request" else commit
    if not re.fullmatch(r"[1-9][0-9]*", run_id) or not all(
        isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{40}", sha)
        for sha in (commit, revision)
    ):
        raise ValueError("Missing or invalid pinned CI run, commit or PR merge commit")
    run = json.loads(
        subprocess.check_output(["gh", "api", f"repos/{repo}/actions/runs/{run_id}"], timeout=60)
    )
    if (
        str(run.get("id")) != run_id
        or run.get("path") != ".github/workflows/verify.yml"
        or (run.get("repository") or {}).get("full_name") != repo
        or (run.get("head_repository") or {}).get("full_name") != repo
        or run.get("head_sha") != commit
        or run.get("event") != event
        or run.get("status") != "completed"
        or run.get("conclusion") != "success"
    ):
        raise ValueError(f"Expected a successful {repo} verify.yml run {run_id} for {commit}")
    subprocess.run(
        ["gh", "run", "download", run_id, "--repo", repo,
         "--name", f"dcc-assistant-web-{revision}", "--dir", str(directory)],
        check=True, timeout=240,
    )
    return directory / pin["archive"]


def verified_bytes(archive, pin, inventory):
    if archive.is_symlink() or not archive.is_file():
        raise ValueError(f"Missing regular {pin['archive']} at {archive}. Use --archive or --from-ci")
    with archive.open("rb") as source:
        data = source.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError(f"{pin['archive']} exceeds the native 32 MiB limit")
    digest = hashlib.sha256(data).hexdigest()
    if digest != pin["sha256"]:
        raise ValueError(f"{archive.name} SHA-256 mismatch: expected {pin['archive']} "
                         f"({pin['sha256']}), got {digest}")
    with zipfile.ZipFile(io.BytesIO(data)) as bundle:
        if preview_inventory(bundle, len(data), digest) != inventory:
            raise ValueError(f"{pin['archive']} differs from preview-current.json")
    return data


def stage(archive=None, *, from_ci=False):
    pin = json.loads(BUILD_PIN.read_text(encoding="utf-8"))
    if release_digest(BUILD_PIN, NATIVE_PIN) != pin["sha256"]:
        raise ValueError("Assistant build pin changed while staging")
    inventory = json.loads(NATIVE_PIN.read_text(encoding="utf-8"))
    if archive is None and not from_ci:
        verified_bytes(RESOURCE, pin, inventory)
    else:
        RESOURCE.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=RESOURCE.parent) as work:
            if from_ci:
                try:
                    archive = download(pin, Path(work) / "artifact")
                except (OSError, subprocess.SubprocessError) as error:
                    raise ValueError(
                        f"gh could not fetch {pin['archive']} from run {pin['upstream_ci_run']}. "
                        f"Check artifact access and expiry or use --archive. {error}"
                    ) from error
            data = verified_bytes(archive, pin, inventory)
            staged = Path(work) / RESOURCE.name
            staged.write_bytes(data)
            staged.replace(RESOURCE)
    print(f"Verified {pin['archive']} -> {RESOURCE.name} SHA-256 {pin['sha256']}")


def msi_member(package):
    # The cabinet uses file IDs. Read the MSI file table without running the installer.
    try:
        import msilib
    except ImportError as error:
        raise ValueError("MSI verification requires Windows and the vx Python 3.12 toolchain") from error

    db = msilib.OpenDatabase(str(package), msilib.MSIDBOPEN_READONLY)
    try:
        view = db.OpenView(
            "SELECT `File`.`File`, `File`.`FileName`, `Component`.`Directory_` "
            "FROM `File`, `Component` WHERE `File`.`Component_` = `Component`.`Component`"
        )
        view.Execute(None)
        files = {}
        while row := view.Fetch():
            if row.GetString(3) == "INSTALLDIR":
                files[row.GetString(2).split("|")[-1]] = row.GetString(1)
        view.Close()
        if "dcc-mcp-desktop.exe" not in files or RESOURCE.name not in files:
            raise ValueError(f"{package}: expected {RESOURCE.name} next to the Desktop executable")
        return files[RESOURCE.name]
    finally:
        db.Close()


def verify_bundles(directory):
    expected = release_digest(BUILD_PIN, NATIVE_PIN)
    for pattern in ("nsis/*-setup.exe", "msi/*.msi"):
        packages = list(directory.glob(pattern))
        if not packages:
            raise ValueError(f"No installer matching {directory / pattern}")
        for package in packages:
            member = msi_member(package) if package.suffix.lower() == ".msi" else RESOURCE.name
            data = subprocess.check_output(["7z", "x", "-so", "-spd", str(package), member], timeout=600)
            if hashlib.sha256(data).hexdigest() != expected:
                raise ValueError(f"{package}: missing {RESOURCE.name} or SHA-256 mismatch (expected {expected})")
            print(f"Verified {package.name} contains {RESOURCE.name} SHA-256 {expected}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--archive", type=Path, help="Import an existing reviewed ZIP")
    source.add_argument("--from-ci", action="store_true", help="Download the pinned GitHub artifact via gh")
    source.add_argument("--check", action="store_true", help="Verify the staged ZIP offline")
    source.add_argument("--verify-bundles", type=Path, help="Check both built Windows installers with 7-Zip")
    args = parser.parse_args()
    try:
        if args.verify_bundles:
            verify_bundles(args.verify_bundles)
        else:
            stage(args.archive, from_ci=args.from_ci)
    except (OSError, ValueError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
        parser.exit(1, f"Cannot package the Windows Assistant ZIP: {error}\n")
