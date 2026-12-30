//! Identify a native IPv4 loopback client from the Windows TCP owner table.

use crate::windows_tcp::query;
use std::{ffi::c_void, mem, net::SocketAddr, ptr};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    NetworkManagement::IpHelper::{MIB_TCP_STATE_ESTAB, TCP_TABLE_OWNER_PID_CONNECTIONS},
    Security::{EqualSid, GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER},
    System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
    },
};

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

fn owner_pid(peer: SocketAddr, listener: SocketAddr) -> Option<u32> {
    let (SocketAddr::V4(peer), SocketAddr::V4(listener)) = (peer, listener) else {
        return None;
    };
    if !peer.ip().is_loopback() || !listener.ip().is_loopback() {
        return None;
    }
    query(TCP_TABLE_OWNER_PID_CONNECTIONS, |rows| {
        rows.iter().find_map(|row| {
            (row.dwState == MIB_TCP_STATE_ESTAB as u32
                && row.dwLocalAddr == u32::from_ne_bytes(peer.ip().octets())
                && row.dwRemoteAddr == u32::from_ne_bytes(listener.ip().octets())
                && u16::from_be(row.dwLocalPort as u16) == peer.port()
                && u16::from_be(row.dwRemotePort as u16) == listener.port())
            .then_some(row.dwOwningPid)
        })
    })
    .flatten()
}

fn token_user(process: HANDLE) -> Option<Vec<usize>> {
    let mut token = ptr::null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return None;
    }
    let token = OwnedHandle(token);
    let mut bytes = 0;
    unsafe { GetTokenInformation(token.0, TokenUser, ptr::null_mut(), 0, &mut bytes) };
    if (bytes as usize) < mem::size_of::<TOKEN_USER>() || bytes > 64 * 1024 {
        return None;
    }
    let mut buffer = vec![0usize; (bytes as usize).div_ceil(mem::size_of::<usize>())];
    (unsafe {
        GetTokenInformation(
            token.0,
            TokenUser,
            buffer.as_mut_ptr().cast::<c_void>(),
            bytes,
            &mut bytes,
        )
    } != 0)
        .then_some(buffer)
}

pub(super) fn matches(peer: SocketAddr, listener: SocketAddr, expected_pid: u32) -> bool {
    if expected_pid == 0 || owner_pid(peer, listener) != Some(expected_pid) {
        return false;
    }
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, expected_pid) };
    if process.is_null() {
        return false;
    }
    let process = OwnedHandle(process);
    let (Some(client), Some(desktop)) = (
        token_user(process.0),
        token_user(unsafe { GetCurrentProcess() }),
    ) else {
        return false;
    };
    // GetTokenInformation stores the SID in each still-live token buffer.
    unsafe {
        let client_sid = (*client.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let desktop_sid = (*desktop.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        EqualSid(client_sid, desktop_sid) != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};

    #[test]
    fn identifies_the_real_client_and_rejects_a_claimed_other_pid() {
        let listening = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listening.local_addr().unwrap();
        let _client = TcpStream::connect(address).unwrap();
        let (_server, peer) = listening.accept().unwrap();
        let pid = std::process::id();
        assert!(matches(peer, address, pid));
        assert!(!matches(peer, address, pid.wrapping_add(1)));
    }
}
