//! Headless Windows entry point for the same local Assistant broker as Desktop.

#[cfg(windows)]
fn main() -> Result<(), String> {
    let mut args = std::env::args_os().skip(1);
    let owner = match args.next() {
        None => None,
        Some(flag) if flag == "--watch-pid" => {
            let pid = args
                .next()
                .and_then(|value| value.to_str()?.parse::<u32>().ok())
                .filter(|pid| {
                    *pid != 0 && *pid != std::process::id() && sidecarkit::is_pid_alive(*pid)
                })
                .ok_or("--watch-pid requires a live owner process")?;
            Some(pid)
        }
        Some(_) => return Err("Usage: dcc-buddy-service [--watch-pid PID]".into()),
    };
    if args.next().is_some() {
        return Err("Unexpected service arguments".into());
    }
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?
        .block_on(dcc_mcp_desktop::embedded_assistant::serve_standalone(owner))
}

#[cfg(not(windows))]
fn main() -> Result<(), &'static str> {
    Err("DCC Buddy requires Windows native TCP peer verification")
}
