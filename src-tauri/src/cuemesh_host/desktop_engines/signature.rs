//! Offline Authenticode verification for an already pinned Windows executable.
//! The existing Windows bindings do not enable the WinTrust feature.
use std::ffi::c_void;
use std::fs::File;
use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
use std::path::Path;
use std::ptr::{null, null_mut};

type Handle = *mut c_void;

#[repr(C)]
struct Guid(u32, u16, u16, [u8; 8]);

#[repr(C)]
struct TrustFile {
    size: u32,
    path: *const u16,
    file: Handle,
    subject: *const Guid,
}

#[repr(C)]
struct TrustData {
    size: u32,
    policy: Handle,
    sip: Handle,
    ui: u32,
    revocation: u32,
    choice: u32,
    file: *mut TrustFile,
    action: u32,
    state: Handle,
    url: *const u16,
    flags: u32,
    context: u32,
    signature_settings: Handle,
}

// Only the first two fields of CRYPT_PROVIDER_CERT are inspected.
#[repr(C)]
struct ProviderCertificate {
    size: u32,
    certificate: Handle,
}

#[link(name = "wintrust")]
unsafe extern "system" {
    fn WinVerifyTrust(window: Handle, action: *const Guid, trust: *mut TrustData) -> i32;
    fn WTHelperProvDataFromStateData(state: Handle) -> Handle;
    fn WTHelperGetProvSignerFromChain(
        data: Handle,
        index: u32,
        counter: i32,
        counter_index: u32,
    ) -> Handle;
    fn WTHelperGetProvCertFromChain(signer: Handle, index: u32) -> *const ProviderCertificate;
}

#[link(name = "crypt32")]
unsafe extern "system" {
    fn CertGetNameStringW(
        cert: Handle,
        kind: u32,
        flags: u32,
        oid: *const u8,
        out: *mut u16,
        len: u32,
    ) -> u32;
}

#[link(name = "version")]
unsafe extern "system" {
    fn GetFileVersionInfoSizeExW(flags: u32, path: *const u16, handle: *mut u32) -> u32;
    fn GetFileVersionInfoExW(
        flags: u32,
        path: *const u16,
        handle: u32,
        size: u32,
        data: Handle,
    ) -> i32;
    fn VerQueryValueW(
        data: *const u32,
        query: *const u16,
        value: *mut Handle,
        len: *mut u32,
    ) -> i32;
}

fn terminated_text(units: &[u16]) -> Option<String> {
    let text = units.strip_suffix(&[0])?;
    if text.is_empty() || text.contains(&0) {
        return None;
    }
    String::from_utf16(text).ok()
}

fn organization(state: Handle) -> Option<String> {
    if state.is_null() {
        return None;
    }
    // SAFETY: the caller owns a successful verification state until the close action.
    // The leaf belongs to the verified primary signer, never the timestamp signer.
    unsafe {
        let provider = WTHelperProvDataFromStateData(state);
        if provider.is_null() {
            return None;
        }
        let signer = WTHelperGetProvSignerFromChain(provider, 0, 0, 0);
        if signer.is_null() {
            return None;
        }
        let leaf = WTHelperGetProvCertFromChain(signer, 0).as_ref()?;
        if (leaf.size as usize) < size_of::<ProviderCertificate>() || leaf.certificate.is_null() {
            return None;
        }
        let mut name = [0u16; 128];
        let length = CertGetNameStringW(
            leaf.certificate,
            3,
            0,
            c"2.5.4.10".as_ptr().cast(),
            name.as_mut_ptr(),
            name.len() as u32,
        );
        terminated_text(name.get(..length as usize)?)
    }
}

fn version_field<'a>(block: &'a [u32], key: &str, text: bool) -> Option<&'a [u16]> {
    let query = key.encode_utf16().chain([0]).collect::<Vec<_>>();
    let mut start = null_mut();
    let mut length = 0;
    // SAFETY: the input is the unchanged output of GetFileVersionInfoExW. Bound the
    // returned pointer and size to that allocation before creating a Rust slice.
    if unsafe { VerQueryValueW(block.as_ptr(), query.as_ptr(), &mut start, &mut length) } == 0 {
        return None;
    }
    let bytes = (length as usize).checked_mul(if text { 2 } else { 1 })?;
    let offset = (start as usize).checked_sub(block.as_ptr() as usize)?;
    if offset % 2 != 0 || bytes % 2 != 0 || offset.checked_add(bytes)? > size_of_val(block) {
        return None;
    }
    // SAFETY: verified alignment and bounds above. The slice borrows the caller's block.
    Some(unsafe { std::slice::from_raw_parts(start.cast::<u16>(), bytes / 2) })
}

fn original_name(path: &[u16]) -> Option<String> {
    // Read only the language-neutral PE resource, never an adjacent MUI file.
    const NEUTRAL: u32 = 2;
    // SAFETY: path is NUL-terminated and the aligned output buffer covers the requested size.
    let mut unused = 0;
    let length = unsafe { GetFileVersionInfoSizeExW(NEUTRAL, path.as_ptr(), &mut unused) };
    if !(1..=1024 * 1024).contains(&length) {
        return None;
    }
    let mut block = vec![0u32; (length as usize).div_ceil(4)];
    if unsafe {
        GetFileVersionInfoExW(NEUTRAL, path.as_ptr(), 0, length, block.as_mut_ptr().cast())
    } == 0
    {
        return None;
    }
    let translations = version_field(&block, r"\VarFileInfo\Translation", false)?;
    let [language, codepage, ..] = translations else {
        return None;
    };
    let key = format!(r"\StringFileInfo\{language:04x}{codepage:04x}\OriginalFilename");
    terminated_text(version_field(&block, &key, true)?)
}

pub(crate) fn identity(path: &Path, file: &File) -> Option<(String, String)> {
    let (publisher, original) = signed_file(path, file)?;
    Some((publisher, original?))
}

pub(super) fn signed_file(path: &Path, file: &File) -> Option<(String, Option<String>)> {
    let path = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let action = Guid(
        0x00aac56b,
        0xcd44,
        0x11d0,
        [0x8c, 0xc2, 0, 0xc0, 0x4f, 0xc2, 0x95, 0xee],
    );
    let mut input = TrustFile {
        size: size_of::<TrustFile>() as u32,
        path: path.as_ptr(),
        file: file.as_raw_handle(),
        subject: null(),
    };
    let mut data = TrustData {
        size: size_of::<TrustData>() as u32,
        policy: null_mut(),
        sip: null_mut(),
        ui: 2,
        revocation: 1,
        choice: 1,
        file: &mut input,
        action: 1,
        state: null_mut(),
        url: null(),
        // Cache-only retrieval, chain revocation excluding the root, disable MD2/MD4.
        flags: 0x1000 | 0x80 | 0x2000,
        context: 0,
        signature_settings: null_mut(),
    };
    let no_window = -1isize as Handle;
    // SAFETY: file, UTF-16 path and both WinTrust structures stay live through CLOSE.
    // UI is always disabled. An unavailable verifier or offline chain fails closed.
    let status = unsafe { WinVerifyTrust(no_window, &action, &mut data) };
    let signer = (status == 0).then(|| organization(data.state)).flatten();
    data.action = 2;
    // SAFETY: close the same provider state, including on failed verification.
    unsafe { WinVerifyTrust(no_window, &action, &mut data) };
    Some((signer?, original_name(&path)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_incomplete_or_ambiguous_identity_strings() {
        assert_eq!(terminated_text(&[65, 66, 0]).as_deref(), Some("AB"));
        for value in [&[][..], &[0], &[65], &[65, 0, 66, 0], &[0xd800, 0]] {
            assert!(terminated_text(value).is_none());
        }
    }

    #[test]
    #[cfg(target_pointer_width = "64")]
    fn wintrust_structures_follow_win64_layout() {
        assert_eq!(size_of::<TrustFile>(), 32);
        assert_eq!(size_of::<TrustData>(), 88);
        assert_eq!(std::mem::offset_of!(TrustData, state), 56);
        assert_eq!(std::mem::offset_of!(ProviderCertificate, certificate), 8);
    }
}
