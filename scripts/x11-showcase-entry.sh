#!/bin/sh
set -eu

# Container-only entry point for the private X11 showcase capture.
# Expects external runtime modules (`cua_private_display`,
# `private_display_channel`) under /app and mounted /input/blender.tar.xz,
# /app/web, /exchange, /monitor, and /showcase-scripts.

python3 -c 'import tarfile; tarfile.open("/input/blender.tar.xz", "r:xz").extractall("/tmp", filter="data")'
chmod -R a-w /tmp/blender-5.1.1-linux-x64
exec env HOME=/tmp/dcc-home USER=ubuntu PYTHONPATH=/app:/showcase-scripts \
  python3 /showcase-scripts/x11-showcase-supervisor.py
