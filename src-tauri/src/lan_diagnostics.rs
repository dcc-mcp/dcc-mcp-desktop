//! Cross-platform LAN adapter ranking and Windows Firewall reachability diagnostics.
//!
//! Filters out non-routable / utility virtual adapters (APIPA `169.254.0.0/16`,
//! RFC 2544 TUN/proxy `198.18.0.0/15`, WSL / Hyper-V / Docker / Bluetooth virtual NICs),
//! ranks physical LAN and Tailscale endpoints deterministically, and checks whether
//! the active Windows Firewall profile allows inbound traffic for the current executable.

use serde::Serialize;
use std::net::Ipv4Addr;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanAdapterCandidate {
    pub ip: String,
    pub adapter_name: String,
    /// Classification: `"lan"` (RFC 1918), `"tailscale"` (`100.64.0.0/10`), or `"corporate"` (other routable IPv4).
    pub kind: String,
    pub recommended: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanDiagnosticsReport {
    pub candidates: Vec<LanAdapterCandidate>,
    pub filtered_out: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_network_profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub firewall_rule_present: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_exe_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub firewall_fix_command: Option<String>,
    pub corporate_vlan_warning: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct RawAdapterEntry {
    pub adapter_name: String,
    pub ip: Ipv4Addr,
}

/// Returns `true` for IPv4 ranges that are non-loopback yet never reachable as a LAN endpoint:
/// - `127.0.0.0/8` loopback
/// - `0.0.0.0/8` unspecified
/// - `169.254.0.0/16` link-local / APIPA (no DHCP lease, Bluetooth PAN)
/// - `198.18.0.0/15` RFC 2544 benchmarking / TUN virtual proxy adapters
/// - `224.0.0.0/4` multicast & `240.0.0.0/4` reserved
pub(crate) fn is_unreachable_lan_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
        || a == 0
        || (a == 169 && b == 254)
        || (a == 198 && (b == 18 || b == 19))
        || a >= 224
}

/// Returns `true` for Tailscale / CGNAT overlay range `100.64.0.0/10`.
pub(crate) fn is_tailscale_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 100 && (64..=127).contains(&b)
}

/// Returns `true` for RFC 1918 private LAN ranges (`192.168/16`, `172.16/12`, `10/8`).
pub(crate) fn is_rfc1918_private(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    (a == 192 && b == 168) || (a == 172 && (16..=31).contains(&b)) || a == 10
}

/// Returns `true` for local virtual / container / Bluetooth / loopback adapter names
/// that external LAN devices cannot route to.
pub(crate) fn is_virtual_adapter_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    const VIRTUAL_MARKERS: &[&str] = &[
        "vethernet (wsl",
        "vethernet (nat",
        "vethernet (default switch",
        "hyper-v",
        "docker",
        "podman",
        "br-",
        "virbr",
        "vmnet",
        "vboxnet",
        "bluetooth",
        "loopback",
        "teredo",
        "isatap",
        "npcap",
        "mihomo",
        "clash",
        "sing-box",
        "wintun",
        "utun",
    ];
    if VIRTUAL_MARKERS.iter().any(|m| lower.contains(m)) {
        return true;
    }
    // Localized Windows Bluetooth adapter name
    name.contains("蓝牙")
}

/// Lower score means higher priority for LAN QR / mobile access.
pub(crate) fn rank_lan_candidate(ip: Ipv4Addr) -> u8 {
    let [a, b, _, _] = ip.octets();
    if a == 192 && b == 168 {
        0
    } else if a == 172 && (16..=31).contains(&b) {
        1
    } else if a == 10 {
        2
    } else if is_tailscale_ipv4(ip) {
        4
    } else {
        // Corporate routable intranet IPv4 (e.g. 30.x.x.x)
        3
    }
}

pub(crate) fn classify_and_rank_adapters(
    raw: Vec<RawAdapterEntry>,
) -> (Vec<LanAdapterCandidate>, Vec<String>, bool) {
    let mut kept: Vec<(u8, usize, LanAdapterCandidate)> = Vec::new();
    let mut filtered_out: Vec<String> = Vec::new();
    let mut seen_ips: Vec<String> = Vec::new();

    for (idx, entry) in raw.into_iter().enumerate() {
        let ip_str = entry.ip.to_string();
        if is_unreachable_lan_ipv4(entry.ip) {
            filtered_out.push(format!("{} ({})", entry.adapter_name, ip_str));
            continue;
        }
        // Keep Tailscale explicitly even if its adapter name looks tunnel-like.
        let tailscale = is_tailscale_ipv4(entry.ip);
        if !tailscale && is_virtual_adapter_name(&entry.adapter_name) {
            filtered_out.push(format!("{} ({})", entry.adapter_name, ip_str));
            continue;
        }
        if seen_ips.contains(&ip_str) {
            continue;
        }
        seen_ips.push(ip_str.clone());

        let kind = if tailscale {
            "tailscale"
        } else if is_rfc1918_private(entry.ip) {
            "lan"
        } else {
            "corporate"
        };
        let rank = rank_lan_candidate(entry.ip);
        kept.push((
            rank,
            idx,
            LanAdapterCandidate {
                ip: ip_str,
                adapter_name: entry.adapter_name,
                kind: kind.to_string(),
                recommended: false,
            },
        ));
    }

    kept.sort_by_key(|(rank, idx, _)| (*rank, *idx));
    let mut candidates: Vec<LanAdapterCandidate> = kept.into_iter().map(|(_, _, c)| c).collect();
    if let Some(first) = candidates.first_mut() {
        first.recommended = true;
    }

    // Warn when primary adapter is corporate non-RFC1918 and no 192.168.x.x home/office Wi-Fi exists.
    let has_home_lan = candidates
        .iter()
        .any(|c| c.kind == "lan" && c.ip.starts_with("192.168."));
    let corporate_vlan_warning =
        candidates.first().is_some_and(|c| c.kind == "corporate") && !has_home_lan;

    (candidates, filtered_out, corporate_vlan_warning)
}

#[cfg(windows)]
fn collect_windows_diagnostics() -> LanDiagnosticsReport {
    use std::io::Read;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const DIAGNOSTICS_TIMEOUT: Duration = Duration::from_secs(4);
    let exe_path = std::env::current_exe()
        .ok()
        .map(|p| p.to_string_lossy().into_owned());

    let ps_script = r#"
$ErrorActionPreference = 'SilentlyContinue'
$ips = @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '127.0.0.1' } | ForEach-Object {
  [PSCustomObject]@{ alias = $_.InterfaceAlias; ip = $_.IPAddress }
})
$prof = (Get-NetConnectionProfile | Select-Object -First 1).NetworkCategory
$exe = $env:DCC_DIAG_EXE
$fwFound = $null
if ($exe) {
  $rules = @(Get-NetFirewallApplicationFilter -Program $exe | Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' })
  if ($rules.Count -gt 0) {
    if ($prof) {
      $matched = $rules | Where-Object { $_.Profile -match 'Any' -or $_.Profile -match [string]$prof }
      $fwFound = ($matched.Count -gt 0)
    } else {
      $fwFound = $true
    }
  } else {
    $fwFound = $false
  }
}
[PSCustomObject]@{
  ips = $ips
  profile = if ($prof) { [string]$prof } else { $null }
  firewallAllowed = $fwFound
} | ConvertTo-Json -Compress -Depth 4
"#;

    let mut cmd = Command::new("powershell");
    cmd.creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .args(["-NoProfile", "-NonInteractive", "-Command", ps_script]);
    if let Some(ref exe) = exe_path {
        cmd.env("DCC_DIAG_EXE", exe);
    }

    let mut raw_entries: Vec<RawAdapterEntry> = Vec::new();
    let mut active_network_profile: Option<String> = None;
    let mut firewall_rule_present: Option<bool> = None;

    if let Ok(mut child) = cmd.spawn() {
        let deadline = Instant::now() + DIAGNOSTICS_TIMEOUT;
        let exited_ok = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.success(),
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        break false;
                    }
                    std::thread::sleep(Duration::from_millis(40));
                }
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break false;
                }
            }
        };
        if exited_ok {
            let mut stdout = String::new();
            if let Some(mut out) = child.stdout.take() {
                let _ = out.read_to_string(&mut stdout);
            }
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
                active_network_profile = val
                    .get("profile")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                firewall_rule_present = val.get("firewallAllowed").and_then(|v| v.as_bool());
                if let Some(arr) = val.get("ips").and_then(|v| v.as_array()) {
                    for item in arr {
                        let alias = item
                            .get("alias")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Ethernet")
                            .to_string();
                        if let Some(ip_str) = item.get("ip").and_then(|v| v.as_str()) {
                            if let Ok(ip) = ip_str.parse::<Ipv4Addr>() {
                                raw_entries.push(RawAdapterEntry {
                                    adapter_name: alias,
                                    ip,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    let (candidates, filtered_out, corporate_vlan_warning) =
        classify_and_rank_adapters(raw_entries);
    let firewall_fix_command = if firewall_rule_present == Some(false) {
        exe_path.as_ref().map(|exe| {
            format!(
                "netsh advfirewall firewall add rule name=\"DCC Buddy LAN\" dir=in action=allow program=\"{exe}\" enable=yes profile=any"
            )
        })
    } else {
        None
    };

    LanDiagnosticsReport {
        candidates,
        filtered_out,
        active_network_profile,
        firewall_rule_present,
        current_exe_path: exe_path,
        firewall_fix_command,
        corporate_vlan_warning,
    }
}

#[cfg(not(windows))]
fn collect_unix_diagnostics() -> LanDiagnosticsReport {
    use std::net::UdpSocket;
    use std::process::Command;

    let mut raw_entries: Vec<RawAdapterEntry> = Vec::new();

    // Linux: `ip -4 -o addr show` -> "2: eth0    inet 192.168.1.10/24 ..."
    if let Ok(out) = Command::new("ip")
        .args(["-4", "-o", "addr", "show"])
        .output()
    {
        if out.status.success() {
            for line in String::from_utf8_lossy(&out.stdout).lines() {
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() >= 4 && parts[2] == "inet" {
                    let iface = parts[1].trim_end_matches(':').to_string();
                    let ip_part = parts[3].split('/').next().unwrap_or("");
                    if let Ok(ip) = ip_part.parse::<Ipv4Addr>() {
                        raw_entries.push(RawAdapterEntry {
                            adapter_name: iface,
                            ip,
                        });
                    }
                }
            }
        }
    }

    // Fallback (macOS or minimal Linux): UDP routing probe
    if raw_entries.is_empty() {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            for probe in ["192.168.1.1:80", "8.8.8.8:80", "100.100.100.100:80"] {
                if sock.connect(probe).is_ok() {
                    if let Ok(local) = sock.local_addr() {
                        if let std::net::IpAddr::V4(ip) = local.ip() {
                            raw_entries.push(RawAdapterEntry {
                                adapter_name: "Primary".to_string(),
                                ip,
                            });
                        }
                    }
                }
            }
        }
    }

    let (candidates, filtered_out, corporate_vlan_warning) =
        classify_and_rank_adapters(raw_entries);
    LanDiagnosticsReport {
        candidates,
        filtered_out,
        active_network_profile: None,
        firewall_rule_present: None,
        current_exe_path: std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().into_owned()),
        firewall_fix_command: None,
        corporate_vlan_warning,
    }
}

#[tauri::command]
pub async fn diagnose_lan_access() -> Result<LanDiagnosticsReport, String> {
    tokio::task::spawn_blocking(|| {
        #[cfg(windows)]
        {
            collect_windows_diagnostics()
        }
        #[cfg(not(windows))]
        {
            collect_unix_diagnostics()
        }
    })
    .await
    .map_err(|err| format!("LAN diagnostics task failed: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_apipa_tun_and_virtual_adapters_and_ranks_lan_first() {
        let raw = vec![
            RawAdapterEntry {
                adapter_name: "蓝牙网络连接 4".to_string(),
                ip: Ipv4Addr::new(169, 254, 32, 79),
            },
            RawAdapterEntry {
                adapter_name: "Clash TUN".to_string(),
                ip: Ipv4Addr::new(198, 18, 0, 1),
            },
            RawAdapterEntry {
                adapter_name: "vEthernet (WSL (Hyper-V firewall))".to_string(),
                ip: Ipv4Addr::new(172, 31, 192, 1),
            },
            RawAdapterEntry {
                adapter_name: "vEthernet (nat)".to_string(),
                ip: Ipv4Addr::new(172, 28, 240, 1),
            },
            RawAdapterEntry {
                adapter_name: "Tailscale".to_string(),
                ip: Ipv4Addr::new(100, 96, 12, 5),
            },
            RawAdapterEntry {
                adapter_name: "Wi-Fi".to_string(),
                ip: Ipv4Addr::new(192, 168, 1, 42),
            },
        ];

        let (candidates, filtered, corp_warn) = classify_and_rank_adapters(raw);
        assert_eq!(filtered.len(), 4);
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].ip, "192.168.1.42");
        assert!(candidates[0].recommended);
        assert_eq!(candidates[0].kind, "lan");
        assert_eq!(candidates[1].ip, "100.96.12.5");
        assert_eq!(candidates[1].kind, "tailscale");
        assert!(!corp_warn);
    }

    #[test]
    fn flags_corporate_vlan_warning_when_only_corporate_ethernet_present() {
        let raw = vec![
            RawAdapterEntry {
                adapter_name: "vEthernet (WSL)".to_string(),
                ip: Ipv4Addr::new(172, 31, 192, 1),
            },
            RawAdapterEntry {
                adapter_name: "Ethernet".to_string(),
                ip: Ipv4Addr::new(30, 29, 56, 98),
            },
        ];

        let (candidates, filtered, corp_warn) = classify_and_rank_adapters(raw);
        assert_eq!(filtered.len(), 1);
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].ip, "30.29.56.98");
        assert_eq!(candidates[0].kind, "corporate");
        assert!(corp_warn);
    }
}
