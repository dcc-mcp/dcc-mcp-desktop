//! Bounded IPv4 owner-table snapshots for local service and peer identity.
use std::{mem, ptr, slice};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR},
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID, MIB_TCP_STATE_LISTEN,
        TCP_TABLE_CLASS, TCP_TABLE_OWNER_PID_LISTENER,
    },
    Networking::WinSock::AF_INET,
};

pub(crate) fn query<T>(
    class: TCP_TABLE_CLASS,
    read: impl FnOnce(&[MIB_TCPROW_OWNER_PID]) -> T,
) -> Option<T> {
    // Only OWNER_PID tables have this row layout.
    if !matches!(
        class,
        TCP_TABLE_OWNER_PID_LISTENER
            | windows_sys::Win32::NetworkManagement::IpHelper::TCP_TABLE_OWNER_PID_CONNECTIONS
    ) {
        return None;
    }
    let mut bytes = 0;
    let mut buffer = Vec::<u32>::new();
    for _ in 0..4 {
        let output = if buffer.is_empty() {
            ptr::null_mut()
        } else {
            buffer.as_mut_ptr().cast()
        };
        let result =
            unsafe { GetExtendedTcpTable(output, &mut bytes, 0, AF_INET.into(), class, 0) };
        if result == ERROR_INSUFFICIENT_BUFFER && bytes > 0 && bytes <= 8 * 1024 * 1024 {
            buffer.resize((bytes as usize).div_ceil(mem::size_of::<u32>()), 0);
            continue;
        }
        if result != NO_ERROR || buffer.is_empty() {
            return None;
        }
        let offset = mem::offset_of!(MIB_TCPTABLE_OWNER_PID, table);
        let length = (bytes as usize).min(buffer.len() * mem::size_of::<u32>());
        let count = *buffer.first()? as usize;
        if count > length.checked_sub(offset)? / mem::size_of::<MIB_TCPROW_OWNER_PID>() {
            return None;
        }
        // The Windows table contains a DWORD entry count followed by aligned rows.
        let rows = unsafe {
            slice::from_raw_parts(
                buffer
                    .as_ptr()
                    .cast::<u8>()
                    .add(offset)
                    .cast::<MIB_TCPROW_OWNER_PID>(),
                count,
            )
        };
        return Some(read(rows));
    }
    None
}

fn unambiguous(rows: &[MIB_TCPROW_OWNER_PID], port: u16, expected_owner: Option<u32>) -> bool {
    let mut owner = None;
    for row in rows {
        if row.dwState != MIB_TCP_STATE_LISTEN as u32
            || u16::from_be(row.dwLocalPort as u16) != port
        {
            continue;
        }
        if row.dwLocalAddr == 0 {
            return false;
        }
        if row.dwLocalAddr == u32::from_ne_bytes([127, 0, 0, 1])
            && owner.replace(row.dwOwningPid).is_some()
        {
            return false;
        }
    }
    owner == expected_owner
}

/// Before binding, require a free local address. Before publishing, require one
/// loopback listener and no wildcard listener, matching the native SDK check.
pub fn local_listener_matches(port: u16, expected_owner: Option<u32>) -> Option<bool> {
    query(TCP_TABLE_OWNER_PID_LISTENER, |rows| {
        unambiguous(rows, port, expected_owner)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(addr: [u8; 4], pid: u32) -> MIB_TCPROW_OWNER_PID {
        MIB_TCPROW_OWNER_PID {
            dwState: MIB_TCP_STATE_LISTEN as u32,
            dwLocalAddr: u32::from_ne_bytes(addr),
            dwLocalPort: 7474u16.to_be().into(),
            dwOwningPid: pid,
            ..Default::default()
        }
    }

    #[test]
    fn local_and_wildcard_overlap_is_never_an_ownership_proof() {
        let a = row([127, 0, 0, 1], 42);
        let b = row([0; 4], 24);
        assert!(unambiguous(&[], 7474, None));
        assert!(unambiguous(&[a], 7474, Some(42)));
        assert!(!unambiguous(&[b], 7474, None));
        assert!(!unambiguous(&[a, b], 7474, Some(42)));
        assert!(!unambiguous(&[b, a], 7474, Some(42)));
        assert!(!unambiguous(&[a, a], 7474, Some(42)));
        assert!(!unambiguous(&[a], 7474, Some(24)));
        assert!(!unambiguous(&[a], 7474, None));
        assert!(unambiguous(&[a, b], 7475, None));
    }
}
