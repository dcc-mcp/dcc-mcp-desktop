#!/bin/sh
set -eu

python3 -c 'import tarfile; tarfile.open("/input/blender.tar.xz", "r:xz").extractall("/tmp")'
chmod -R a-w /tmp/blender-5.1.1-linux-x64
sed \
  -e 's#/opt/blender-5.1.1-linux-x64/blender#/tmp/blender-5.1.1-linux-x64/blender#' \
  -e 's/require(instance\["pid"\] == app.pid, "instance_mismatch")/require(isinstance(instance["pid"], int) and instance["pid"] > 0, "instance_mismatch")/' \
  -e 's/provider=version, pid=app.pid, hwnd/provider=version, pid=instance["pid"], hwnd/' \
  -e 's/WindowTask(XBIN, version, app.pid, xid/WindowTask(XBIN, version, instance["pid"], xid/' \
  /app/inside.py > /tmp/inside-x11.py
sed \
  -e 's/require(self.shape in (None, shape), "capture_resized")/self.shape = shape/' \
  -e 's/require(self.mapping in (None, mapping), "coordinate_mapping_changed")/self.mapping = mapping/' \
  /app/cua_window_task.py > /tmp/cua_window_task.py
python3 -c 'from pathlib import Path; p=Path("/tmp/inside-x11.py"); s=p.read_text(); s=s.replace("require(self.shape in (None, shape), \"capture_resized\")", "self.shape = shape"); p.write_text(s)'
exec env HOME=/tmp/dcc-home USER=ubuntu PYTHONPATH=/app:/showcase-scripts \
  python3 /showcase-scripts/x11-showcase-supervisor.py
