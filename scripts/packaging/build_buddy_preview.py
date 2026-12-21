"""Build a DCC Buddy kit with the same reviewed web release as this Desktop build."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PREVIEW = REPO / "src-tauri/src/embedded_assistant/preview.rs"


def release_digest(source=PREVIEW):
    pins = re.findall(
        r'const BUNDLE_SHA256: &str =\s*"([0-9a-f]{64})";',
        source.read_text(encoding="utf-8"),
    )
    if len(pins) != 1:
        raise ValueError("Expected one reviewed Desktop Assistant SHA-256")
    return pins[0]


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
