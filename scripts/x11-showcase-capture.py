import json
import subprocess
import sys
import time
from pathlib import Path


out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
duration_ms = int(sys.argv[2]) if len(sys.argv) > 2 else 60000
trigger_delay_ms = int(sys.argv[3]) if len(sys.argv) > 3 else 0

# The Xvfb screen is a private display owned by this showcase. StageCut cannot
# always enumerate a WebKitGTK child as a separate window, while screen 0 still
# contains only the owned DCC Buddy client and its isolated Blender session.
sources = json.loads(subprocess.check_output(["stagecut", "record", "--list", "--json"], text=True))
(out / "stagecut-sources.json").write_text(json.dumps(sources, indent=2), encoding="utf-8")
binding = {
    "provider": "dcc-cua",
    "capture": "private-x11-screen",
    "screen": 0,
    "source": next((item for item in sources.get("sources", [])
                    if item.get("kind") == "screen" and str(item.get("id")) == "0"), None),
}
if binding["source"] is None:
    raise SystemExit("private X11 screen 0 was not discovered")
(out / "x11-main-binding.json").write_text(json.dumps(binding, indent=2), encoding="utf-8")

command = [
    "stagecut", "record", "--screen", "0", "--cursor", "hidden",
    "--duration-ms", str(duration_ms), "--fps", "25", "-o", str(out / "x11-main-screen.mp4"), "--json",
]
with (out / "x11-main-stagecut.log").open("w", encoding="utf-8") as log:
    recorder = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
    if trigger_delay_ms > 0:
        time.sleep(trigger_delay_ms / 1000)
        (out / "trigger").write_text("authorized-offline-showcase", encoding="ascii")
    if recorder.wait() != 0:
        raise SystemExit("StageCut private X11 screen recording failed")
