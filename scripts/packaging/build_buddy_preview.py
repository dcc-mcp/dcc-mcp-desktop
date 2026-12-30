"""Build a DCC Buddy kit with the same reviewed web release as this Desktop build."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
BUILD_PIN = REPO / "docs/assistant-build-pin.json"
NATIVE_PIN = REPO / "src-tauri/src/embedded_assistant/preview-current.json"


def release_digest(build_pin=BUILD_PIN, native_pin=NATIVE_PIN):
    """Require the exact release compiled into the native preview."""
    pin = json.loads(build_pin.read_text(encoding="utf-8"))
    native = json.loads(native_pin.read_text(encoding="utf-8"))
    if not isinstance(pin, dict) or pin.get("schema") != "dcc-mcp/assistant-build-pin/v1":
        raise ValueError("Unsupported Assistant build pin schema")
    if pin.get("upstream_repository") != "dcc-mcp/dcc-assistant":
        raise ValueError("Unexpected Assistant release repository")
    version = pin.get("version")
    if (
        not isinstance(version, str)
        or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
        or pin.get("archive") != f"dcc-assistant-web-{version}.zip"
    ):
        raise ValueError("Inconsistent Assistant release version or archive")
    digest = pin.get("sha256")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("Assistant build pin has no valid SHA-256")
    if not isinstance(native, dict) or native.get("sha256") != digest:
        raise ValueError("Assistant build pin differs from the native preview")
    return digest


def build(host_sdk, wheels, archive, output, service=None, service_sha256=None):
    """Use an explicit trusted SDK checkout for staging. Never patch the host source."""
    builder = host_sdk / "tools" / "build_kit.py"
    if not builder.is_file() or builder.is_symlink():
        raise ValueError("Expected the DCC Assistant Host kit builder")
    if (
        not wheels
        or archive.is_symlink()
        or not archive.is_file()
        or archive.stat().st_size > 64 * 1024 * 1024
    ):
        raise ValueError(
            "Provide the SDK and selected host wheels plus the reviewed ZIP"
        )
    pin = release_digest()
    if hashlib.sha256(archive.read_bytes()).hexdigest() != pin:
        raise ValueError("Web archive differs from the Desktop pin")
    if (service is None) != (service_sha256 is None):
        raise ValueError("Supply both the service executable and its trusted digest")
    command = [
        sys.executable,
        "-I",
        "-B",
        str(builder),
        "--archive",
        str(archive),
        "--web-sha256",
        pin,
        "--output",
        str(output),
    ]
    for wheel in wheels:
        command.extend(["--wheel", str(wheel)])
    if service is not None:
        command.extend(
            [
                "--service",
                str(service),
                "--service-sha256",
                service_sha256,
                "--service-licenses",
                str(REPO),
            ]
        )
    result = subprocess.run(
        command, check=True, stdout=subprocess.PIPE, text=True, timeout=180
    )
    receipt = json.loads(result.stdout)
    if receipt["web"]["sha256"] != pin:
        raise ValueError("SDK and Desktop release pins disagree")
    return receipt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host-sdk", type=Path, required=True)
    parser.add_argument(
        "--wheel", type=Path, required=True, action="append", dest="wheels"
    )
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--service", type=Path)
    parser.add_argument("--service-sha256")
    print(json.dumps(build(**vars(parser.parse_args())), indent=2))
