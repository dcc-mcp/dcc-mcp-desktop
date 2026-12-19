//! Shared, user-initiated project chooser for Desktop and the local broker.
//! No caller-supplied path or command is accepted by the picker.
use std::process::Command;

pub fn strip_windows_verbatim_prefix(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn hidden_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[cfg(windows)]
fn windows_folder_dialog() -> Result<Option<String>, String> {
    use windows::{
        core::w,
        Win32::{
            Foundation::ERROR_CANCELLED,
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            UI::Shell::{
                FileOpenDialog, IFileOpenDialog, FOS_DONTADDTORECENT, FOS_FORCEFILESYSTEM,
                FOS_NOCHANGEDIR, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
            },
        },
    };

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: created only after successful initialization on this thread.
            unsafe { CoUninitialize() };
        }
    }

    fn choose() -> windows::core::Result<Option<String>> {
        // SAFETY: this dedicated STA owns all shell objects. Release the dialog
        // before uninitializing COM and free the shell-allocated name exactly once.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            let _apartment = Apartment;
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(
                dialog.GetOptions()?
                    | FOS_PICKFOLDERS
                    | FOS_FORCEFILESYSTEM
                    | FOS_PATHMUSTEXIST
                    | FOS_NOCHANGEDIR
                    | FOS_DONTADDTORECENT,
            )?;
            dialog.SetTitle(w!("DCC Buddy · 选择工作区"))?;
            if let Err(error) = dialog.Show(None) {
                if error.code() == ERROR_CANCELLED.to_hresult() {
                    return Ok(None);
                }
                return Err(error);
            }
            let raw = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = raw.to_string();
            CoTaskMemFree(Some(raw.0.cast()));
            Ok(Some(strip_windows_verbatim_prefix(&path?)))
        }
    }
    choose().map_err(|error| format!("Workspace picker failed ({:?})", error.code()))
}

/// Run the picker outside the editor, WebView and asynchronous request workers.
#[cfg(windows)]
pub async fn pick_project_folder() -> Result<Option<String>, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("project-folder-picker".into())
        .spawn(move || {
            let _ = send.send(windows_folder_dialog());
        })
        .map_err(|_| "Could not start the workspace picker".to_owned())?;
    receive
        .await
        .map_err(|_| "Workspace picker stopped".to_owned())?
}

#[cfg(not(windows))]
pub async fn pick_project_folder() -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let out = hidden_command("osascript")
                .args([
                    "-e",
                    "POSIX path of (choose folder with prompt \"Select Project Workspace Folder\")",
                ])
                .output()
                .map_err(|e| format!("Failed to open folder dialog: {e}"))?;
            let path = String::from_utf8(out.stdout)
                .map_err(|_| "The selected path is not valid UTF-8".to_owned())?;
            let path = path.trim_end_matches(['\r', '\n']).to_string();
            if path.is_empty() {
                Ok(None)
            } else {
                Ok(Some(path))
            }
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let out = hidden_command("zenity")
                .args([
                    "--file-selection",
                    "--directory",
                    "--title=Select Project Workspace",
                ])
                .output()
                .map_err(|e| format!("Failed to open folder dialog: {e}"))?;
            let path = String::from_utf8(out.stdout)
                .map_err(|_| "The selected path is not valid UTF-8".to_owned())?;
            let path = path.trim_end_matches(['\r', '\n']).to_string();
            if path.is_empty() {
                Ok(None)
            } else {
                Ok(Some(path))
            }
        }
    })
    .await
    .map_err(|e| format!("Folder picker join error: {e}"))?
}
