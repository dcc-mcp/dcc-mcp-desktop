#[test]
fn launcher_checks_the_effective_profile_before_starting_writers() {
    let script = include_str!("../../scripts/windows/start-preview.ps1");
    let gate = script.find("--prepare-portable-profile").unwrap();
    let checked = script.find("if ($gate.ExitCode -ne 0)").unwrap();
    let packaging = include_str!("../../scripts/windows/build-preview.ps1");
    assert!(packaging.contains("'preview-job.cs'"));
    assert!(script.find("$launcherLock.WaitOne(0)").unwrap() < gate);
    assert!(script.find("$env:DCC_MCP_DESKTOP_ISOLATED = '1'").unwrap() < gate);
    assert!(script.find("$env:DCC_BUDDY_HOME = $previewRoot").unwrap() < gate);
    assert!(script.find("$env:CUEMESH_DATABASE_URL =").unwrap() < gate);
    assert!(gate < checked);
    for writer in [
        "New-Item -ItemType Directory",
        "prepare-monica.ps1",
        "prepare-preview-manifests.ps1",
        "$cueMeshJob.Start($cueMesh",
    ] {
        assert!(checked < script.find(writer).unwrap(), "{writer}");
    }
}

#[cfg(windows)]
#[test]
fn headless_gate_rejects_newer_and_broken_ledgers_before_preparation() {
    use std::fs;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("portable profile");
    let cue = profile.join("CueMesh");
    fs::create_dir_all(&cue).unwrap();
    let db = rusqlite::Connection::open(cue.join("cue.db")).unwrap();
    db.execute_batch("CREATE TABLE sessions(id); INSERT INTO sessions VALUES(1);")
        .unwrap();
    drop(db);
    let reservations = [&profile, &cue].map(|home| {
        let path = home.join(".dcc-buddy-profile.lock");
        fs::File::create_new(&path).unwrap();
        fs::File::options()
            .read(true)
            .share_mode(1)
            .open(path)
            .unwrap()
    });
    let run = |reserved: bool| {
        Command::new(env!("CARGO_BIN_EXE_dcc-mcp-desktop"))
            .arg("--prepare-portable-profile")
            .current_dir(root.path())
            .creation_flags(CREATE_NO_WINDOW)
            .env("USERPROFILE", root.path())
            .env("LOCALAPPDATA", root.path())
            .env("DCC_MCP_DESKTOP_ISOLATED", "1")
            .env("DCC_BUDDY_HOME", &profile)
            .env(
                "DCC_BUDDY_PORTABLE_RESERVATION",
                if reserved { &profile } else { &cue },
            )
            .env("CUEMESH_HOME", &cue)
            .env("CUEMESH_DATABASE_URL", cue.join("cue.db"))
            .env_remove("DCC_MCP_DESKTOP_STARTUP_LOG")
            .status()
            .unwrap()
            .code()
    };
    let ledger = profile.join("migrations/state-ledger.json");
    fs::create_dir_all(ledger.parent().unwrap()).unwrap();
    let future = r#"{"schemaVersion":3,"lastAppVersion":"999.0.0","firstInstalledVersion":"0.1.0","lastMigratedAtMs":1}"#;
    for blocked in [future, "{broken"] {
        fs::write(&ledger, blocked).unwrap();
        assert_eq!(run(true), Some(1));
        assert_eq!(fs::read_to_string(&ledger).unwrap(), blocked);
        assert!(!cue.join("manifests").exists());
        assert!(!profile.join("backups").exists());
    }
    fs::remove_file(&ledger).unwrap();
    assert_eq!(run(true), Some(0));
    let before = fs::read(&ledger).unwrap();
    let record: serde_json::Value = serde_json::from_slice(&before).unwrap();
    let backup = std::path::Path::new(record["lastBackupDir"].as_str().unwrap());
    assert!(backup.starts_with(&profile));
    assert!(backup.join("cuemesh-data/cue.db").is_file());
    // The gate has exited, but the launcher still owns both directories.
    assert_eq!(run(false), Some(1));
    assert_eq!(run(true), Some(0));
    drop(reservations);
    assert_eq!(run(false), Some(0));
    assert_eq!(fs::read(ledger).unwrap(), before);
}
