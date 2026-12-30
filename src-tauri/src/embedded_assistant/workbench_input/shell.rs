//! Explorer receives a single absolute item ID, never an executable or a command line.
use super::{
    files::{BoundFile, LocalPath},
    Failure,
};
use std::{
    ffi::c_void,
    ptr,
    time::{Duration, Instant},
};
use windows::{
    core::Interface,
    Win32::{
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED,
            },
            Variant::VARIANT,
        },
        UI::Shell::{IShellFolderViewDual, IShellWindows, IWebBrowserApp, ShellWindows},
    },
};
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

// The existing Shell bindings do not enable Shell_Common. Keep the PIDL opaque.
#[link(name = "shell32")]
extern "system" {
    fn SHParseDisplayName(
        name: *const u16,
        context: *mut c_void,
        pidl: *mut *mut c_void,
        flags: u32,
        attributes: *mut u32,
    ) -> i32;
    fn SHOpenFolderAndSelectItems(
        item: *const c_void,
        count: u32,
        children: *const *const c_void,
        flags: u32,
    ) -> i32;
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: created only after successful initialization on this worker.
        unsafe { CoUninitialize() };
    }
}

fn foreground_selection(windows: &IShellWindows) -> Option<LocalPath> {
    // SAFETY: these COM objects never cross apartments. Only inspect the current view.
    unsafe {
        let foreground = GetForegroundWindow() as isize;
        if foreground == 0 {
            return None;
        }
        for index in 0..windows.Count().ok()? {
            let Ok(browser) = windows
                .Item(&VARIANT::from(index))
                .and_then(|item| item.cast::<IWebBrowserApp>())
            else {
                continue;
            };
            if browser.HWND().ok().map(|hwnd| hwnd.0) != Some(foreground) {
                continue;
            }
            let view = browser
                .Document()
                .ok()?
                .cast::<IShellFolderViewDual>()
                .ok()?;
            let selected = view.SelectedItems().ok()?;
            if selected.Count().ok()? != 1 {
                return None;
            }
            let name = selected.Item(&VARIANT::from(0i32)).ok()?.Path().ok()?;
            if GetForegroundWindow() as isize == foreground {
                return LocalPath::parse(&String::from_utf16(&name).ok()?).ok();
            }
        }
    }
    None
}

pub(super) fn reveal(file: &BoundFile, current: &dyn Fn() -> bool) -> Result<LocalPath, Failure> {
    if !current() {
        return Err(Failure::Conflict);
    }
    let wide: Vec<u16> = file.path.text().encode_utf16().chain([0]).collect();
    // SAFETY: the apartment guard outlives every COM interface on this worker.
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
        .ok()
        .map_err(|_| Failure::Unavailable)?;
    let _apartment = Apartment;
    // SAFETY: ShellWindows is queried using its registered IShellWindows interface.
    let windows: IShellWindows =
        unsafe { CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER) }
            .map_err(|_| Failure::Unavailable)?;
    file.confirm(&file.path)?;
    let mut item = ptr::null_mut();
    // SAFETY: wide is NUL terminated, and the one PIDL is freed on every exit.
    let status = unsafe {
        let parsed = SHParseDisplayName(
            wide.as_ptr(),
            ptr::null_mut(),
            &mut item,
            0,
            ptr::null_mut(),
        );
        let result = if parsed == 0 && !item.is_null() && current() {
            // With zero children the Shell opens the parent and selects the item.
            SHOpenFolderAndSelectItems(item, 0, ptr::null(), 0)
        } else {
            -1
        };
        CoTaskMemFree(Some(item));
        result
    };
    if status != 0 {
        return Err(Failure::Unavailable);
    }
    // Explorer publishes the view asynchronously. Observe only, never reissue the action.
    let deadline = Instant::now() + Duration::from_millis(1500);
    while current() && Instant::now() < deadline {
        if let Some(selected) =
            foreground_selection(&windows).filter(|path| file.path.matches(path))
        {
            return Ok(selected);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err(Failure::Unavailable)
}
