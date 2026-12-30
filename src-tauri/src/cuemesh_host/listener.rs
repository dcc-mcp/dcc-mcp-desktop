//! Keep a local workbench unambiguous even when another profile serves the LAN.
use std::{io, net::Ipv4Addr};
use tokio::net::TcpListener;

#[cfg(windows)]
async fn verify_port(port: u16, owner: Option<u32>) -> io::Result<()> {
    let unique = tokio::task::spawn_blocking(move || {
        dcc_mcp_desktop::windows_tcp::local_listener_matches(port, owner)
    })
    .await
    .map_err(io::Error::other)?;
    match unique {
        Some(true) => Ok(()),
        Some(false) => Err(io::Error::new(
            io::ErrorKind::AddrInUse,
            "ambiguous local listener",
        )),
        None => Err(io::Error::other("cannot verify local listener ownership")),
    }
}

async fn loopback(port: u16) -> io::Result<TcpListener> {
    // Windows permits an address-specific listener next to a wildcard listener
    // on the same port. Bind success alone cannot identify the workbench.
    #[cfg(windows)]
    if port != 0 {
        verify_port(port, None).await?;
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    #[cfg(windows)]
    verify_port(listener.local_addr()?.port(), Some(std::process::id())).await?;
    Ok(listener)
}

pub(super) async fn bind(
    lan: bool,
    requested: Option<u16>,
    default_port: u16,
) -> Result<TcpListener, String> {
    let port = requested.unwrap_or(default_port);
    if lan {
        return TcpListener::bind((Ipv4Addr::UNSPECIFIED, port))
            .await
            .map_err(|err| {
                format!("CueMesh embedded listener could not bind 0.0.0.0:{port}: {err}")
            });
    }
    match loopback(port).await {
        Err(err) if requested.is_none() && err.kind() == io::ErrorKind::AddrInUse => {
            loopback(0).await.map_err(|next| {
                format!(
                    "CueMesh local port {port} unavailable ({err}), dynamic bind failed: {next}"
                )
            })
        }
        result => result.map_err(|err| {
            format!("CueMesh embedded listener could not bind 127.0.0.1:{port}: {err}")
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_an_implicit_local_port_can_move() {
        let first = loopback(0).await.unwrap();
        let port = first.local_addr().unwrap().port();
        assert!(bind(false, Some(port), port).await.is_err());
        let second = bind(false, None, port).await.unwrap();
        let address = second.local_addr().unwrap();
        assert_eq!(address.ip(), Ipv4Addr::LOCALHOST);
        assert_ne!(address.port(), port);
        assert_eq!(first.local_addr().unwrap().port(), port);
    }

    #[tokio::test]
    async fn explicit_dynamic_binding_stays_local() {
        let listener = bind(false, Some(0), 1).await.unwrap();
        let address = listener.local_addr().unwrap();
        assert_eq!(address.ip(), Ipv4Addr::LOCALHOST);
        assert_ne!(address.port(), 0);
    }

    #[tokio::test]
    async fn default_port_is_retained_when_available() {
        let probe = loopback(0).await.unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);
        let server = bind(false, None, port).await.unwrap();
        assert_eq!(server.local_addr().unwrap().port(), port);
    }
}
