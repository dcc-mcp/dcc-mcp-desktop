# Windows virtual workspace backends

DCC Buddy keeps display transport and input isolation as separate capabilities.
The workbench can monitor a signed display frame without receiving permission
to inject input. A new task must obtain both a route plan and a live DCC-CUA
binding before it can act.

## Why a Windows virtual desktop is insufficient

Windows virtual desktops group windows into user workspaces. They hide the
windows on an inactive desktop and expose the selected desktop to the user.
This is useful for window organization. It does not create an independent
input device or an isolated application session. A task must never switch the
user's active desktop to obtain input.

An IDD virtual monitor is a different primitive. It creates a monitor that
isn't connected to a traditional GPU output and can carry rendered frames.
It solves display placement and frame transport. Input isolation still belongs
to the execution session.

## Recommended backends

| Backend | Display | Input boundary | Unreal suitability | Status |
| --- | --- | --- | --- | --- |
| private-x11 | Xvfb private display | Container display and task | Blender verified | Implemented and recorded |
| windows-sandbox | Sandbox desktop or monitor window | Disposable Windows environment | Useful for small or clean-room checks | Planned |
| windows-rdp-session | RDP session window or session capture | Independent Windows session | Candidate for Windows DCC tests | Planned |
| windows-idd-session | IDD virtual monitor | Requires a separate session | Candidate for same-host GPU workflows | Design only |

Windows Sandbox is disposable and uses hardware virtualization. It requires
the application and its dependencies to exist inside the sandbox. This makes
it convenient for clean-room tests and less convenient for a large Unreal
installation with plugins and caches.

For a large Windows DCC, the preferred path is a dedicated Windows session.
An RDP session can provide a separate session ID and interactive window
station. A persistent Hyper-V guest with an appropriate GPU strategy is the
stronger option when Unreal requires a stable plugin, shader and project
environment. Both paths need a host-specific readiness check and a real
Unreal acceptance run.

## Task lifecycle

1. Plan target=new with a provider that is explicitly available.
2. Allocate a fresh task instance and a task-owned display or session.
3. Launch the DCC inside that boundary and discover its exact PID, HWND and
   session identity.
4. Obtain the DCC-CUA task grant and publish a signed private-display grant.
5. Send frames to the DCC Buddy sidebar and to StageCut by exact window ID.
6. Permit pause, takeover, review and handback only through the signed epoch
   protocol. The publisher verifies every result before acknowledging it.
7. Revoke the grant, stop the recorder, close the DCC and tear down the task
   session. Confirm there is no remaining process or grant.

The Windows implementation must refuse a missing session, an unverified
virtual monitor, a changed window identity or a failed background action. It
must not fall back to the user's active desktop.

## Current host result

The current workstation is Windows 11 Pro. The verified delivery uses the
private-x11 backend inside a local isolated Linux runtime. The DCC Buddy
monitor window and StageCut recording are Windows-native and keep the host
pointer free. Windows Sandbox and Hyper-V are not part of the verified
delivery, and no system feature was enabled during this task.

## References

- Windows virtual workspace API
  https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nn-shobjidl_core-ivirtualdesktopmanager
- Window station and desktop creation
  https://learn.microsoft.com/en-us/windows/win32/winstation/window-station-and-desktop-creation
- Remote Desktop sessions
  https://learn.microsoft.com/en-us/windows/desktop/TermServ/terminal-services-sessions
- Windows Sandbox
  https://learn.microsoft.com/en-us/windows/security/threat-protection/windows-sandbox/windows-sandbox-overview
- Indirect display driver model
  https://learn.microsoft.com/en-us/windows-hardware/drivers/display/indirect-display-driver-model-overview
- Desktop duplication
  https://learn.microsoft.com/en-us/windows/win32/direct3ddxgi/desktop-dup-api