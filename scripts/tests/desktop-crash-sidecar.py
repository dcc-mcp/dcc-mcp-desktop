"""Check that a test-owned Desktop crash releases its owned gateway on Windows."""

import ctypes
from ctypes import wintypes
import os
import pathlib
import queue
import subprocess
import sys
import threading
import time

if sys.platform != "win32" or len(sys.argv) != 4:
    raise SystemExit("Usage: desktop-crash-sidecar.py <desktop.exe> <cuemesh.exe> <isolated-id>")

desktop = pathlib.Path(sys.argv[1]).resolve(strict=True)
cuemesh = pathlib.Path(sys.argv[2]).resolve(strict=True)
identifier = sys.argv[3]
runner = pathlib.Path(__file__).with_name("desktop-isolated-qa.ps1").resolve(strict=True)
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel.OpenProcess.restype = wintypes.HANDLE
kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
kernel.WaitForSingleObject.restype = wintypes.DWORD
kernel.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
kernel.TerminateProcess.restype = wintypes.BOOL
kernel.CloseHandle.argtypes = [wintypes.HANDLE]
kernel.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
kernel.QueryFullProcessImageNameW.restype = wintypes.BOOL


def open_owned(pid, expected):
    handle = kernel.OpenProcess(0x00100000 | 0x0001 | 0x1000, False, pid)
    if not handle:
        raise OSError(ctypes.get_last_error(), "Cannot open isolated process")
    path = ctypes.create_unicode_buffer(32768)
    size = wintypes.DWORD(len(path))
    if not kernel.QueryFullProcessImageNameW(handle, 0, path, ctypes.byref(size)):
        kernel.CloseHandle(handle)
        raise OSError(ctypes.get_last_error(), "Cannot verify isolated process path")
    if os.path.normcase(os.path.realpath(path.value)) != os.path.normcase(os.path.realpath(expected)):
        kernel.CloseHandle(handle)
        raise RuntimeError("Isolated process path does not match the expected test executable")
    return handle


def wait_exit(handle, ms):
    return kernel.WaitForSingleObject(handle, ms) == 0


sentinel = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(600)"],
                            creationflags=subprocess.CREATE_NO_WINDOW)
try:
    process = subprocess.Popen(
        ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
         "-File", str(runner), "-DesktopExecutable", str(desktop), "-CueMeshExecutable", str(cuemesh),
         "-IsolatedIdentifier", identifier],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
except BaseException:
    sentinel.terminate()
    sentinel.wait(timeout=5)
    raise
output = queue.Queue()
threading.Thread(target=lambda: [output.put(line) for line in process.stdout], daemon=True).start()
desktop_handle = gateway_handle = None
try:
    deadline = time.monotonic() + 120
    desktop_pid = gateway_pid = None
    while time.monotonic() < deadline and not (desktop_pid and gateway_pid):
        try:
            line = output.get(timeout=0.5).strip()
        except queue.Empty:
            if process.poll() is not None:
                raise RuntimeError("Isolated QA launcher exited before proving gateway ownership")
            continue
        if line.startswith("QA_PID="):
            desktop_pid = int(line.split()[0].split("=")[1])
        elif line.startswith("QA_GATEWAY_PORT=") and "QA_GATEWAY_OWNED=true" in line:
            gateway_pid = int(next(part.split("=")[1] for part in line.split() if part.startswith("QA_GATEWAY_PID=")))
    if not desktop_pid or not gateway_pid:
        raise TimeoutError("Isolated Desktop or owned gateway did not become ready")
    desktop_handle = open_owned(desktop_pid, desktop)
    gateway_handle = open_owned(gateway_pid, desktop.parent / "dcc-mcp-server.exe")
    if not kernel.TerminateProcess(desktop_handle, 99):
        raise OSError(ctypes.get_last_error(), "Could not terminate the test Desktop")
    if not wait_exit(desktop_handle, 10_000):
        raise AssertionError("Test Desktop did not exit")
    if not wait_exit(gateway_handle, 10_000):
        raise AssertionError("Owned gateway remained alive after forced Desktop termination")
    if sentinel.poll() is not None:
        raise AssertionError("Unrelated test process did not survive")
    print("PASS forced Desktop termination released its exact owned gateway; unrelated test process remained alive")
finally:
    # Handles identify the original process objects even if Windows reuses a PID.
    # Do not kill only the parent if the child could not be verified: doing so
    # would defeat the launcher's cleanup and could strand an unknown process.
    both_verified = bool(desktop_handle and gateway_handle)
    for handle in (desktop_handle, gateway_handle):
        if handle:
            if both_verified and not wait_exit(handle, 0):
                kernel.TerminateProcess(handle, 99)
                wait_exit(handle, 5000)
            kernel.CloseHandle(handle)
    if process.poll() is None:
        try:
            # Let the QA launcher finish its own scoped cleanup. Killing it
            # before it observes Desktop exit can strand an unverified child.
            process.wait(timeout=150)
        except subprocess.TimeoutExpired:
            print('Isolated QA launcher has not completed cleanup; it remains running.', file=sys.stderr)
    if sentinel.poll() is None:
        sentinel.terminate()
        sentinel.wait(timeout=5)
