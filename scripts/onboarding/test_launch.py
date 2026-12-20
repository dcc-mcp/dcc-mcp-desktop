"""No window, real account, gateway, build or DCC is required for these checks."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import uuid

from blender_host import check_config
import fixture
import launch


class PreviewTests(unittest.TestCase):
    def setUp(self):
        # The real job owns its entire process. Exercise it only in subprocesses.
        self.claim_preview = self.enterContext(patch.object(launch, "claim_preview"))
        directory = tempfile.TemporaryDirectory(prefix="guide preview with spaces ")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.debug = self.root / "target" / "debug"
        self.debug.mkdir(parents=True)
        self.client = self.debug / launch.CLIENT

    def test_binary_gate_rejects_missing_old_or_portable_clients(self):
        with self.assertRaises(RuntimeError):
            launch.check_client(self.debug)
        for data in (b"", b"MZDCC_MCP_DESKTOP_ISOLATED", b"MZDCC_BUDDY_GUIDE_PREVIEW"):
            self.client.write_bytes(data)
            with self.assertRaises(RuntimeError):
                launch.check_client(self.debug)
        self.client.write_bytes(b"MZDCC_MCP_DESKTOP_ISOLATED\0DCC_BUDDY_GUIDE_PREVIEW")
        self.assertEqual(launch.check_client(self.debug), self.client)
        for name in ("start-preview.ps1", "cuemesh.exe"):
            (self.debug / name).touch()
        with self.assertRaises(RuntimeError):
            launch.check_client(self.debug)

    def test_default_and_client_never_start_or_probe_blender(self):
        for args in ([], ["--client"]):
            with (patch.object(launch, "check_client", return_value=self.client),
                  patch.object(launch, "desktop") as desktop, patch.object(launch, "blender_fixture") as host,
                  patch.object(launch, "build_client") as build):
                launch.main(args)
                host.assert_not_called()
                build.assert_not_called()
                binary, directory, env = desktop.call_args.args
                self.assertEqual(binary, self.client)
                self.assertFalse(directory.exists())
                self.assertEqual(env["DCC_BUDDY_GUIDE_PREVIEW"], "1")
                self.assertEqual(env["DCC_MCP_DESKTOP_ISOLATED"], "1")

    def test_live_build_refuses_a_draft_without_the_channel_contract(self):
        self.client.write_bytes(b"MZDCC_MCP_DESKTOP_ISOLATED\0DCC_BUDDY_GUIDE_PREVIEW")
        with self.assertRaises(RuntimeError):
            launch.check_client(self.debug, live=True)
        self.client.write_bytes(self.client.read_bytes() + b"\0guide-channel-heartbeat-v1")
        with self.assertRaises(RuntimeError):
            launch.check_client(self.debug, live=True)
        self.client.write_bytes(self.client.read_bytes() + b"\0DCC_BUDDY_GUIDE_DIRECT\0guide companion mounted")
        self.assertEqual(launch.check_client(self.debug, live=True), self.client)

    def test_live_mode_is_explicit_and_preserves_the_single_instance_guard(self):
        with (patch.dict(os.environ, {launch.PREVIEW: "1", launch.ISOLATED: "1"}),
              patch.object(launch, "check_client", return_value=self.client) as check,
              patch.object(launch.subprocess, "Popen") as spawn):
            spawn.return_value.wait.return_value = 0
            launch.main(["--live"])
            self.claim_preview.assert_not_called()
            check.assert_called_once_with(launch.DEBUG, live=True)
            env = spawn.call_args.kwargs["env"]
            self.assertEqual(env["DCC_BUDDY_GUIDE_LIVE"], "1")
            self.assertNotIn(launch.PREVIEW, env)
            self.assertNotIn(launch.ISOLATED, env)

    def test_regular_launch_reports_a_watchdog_exit_without_killing_a_live_instance(self):
        log = self.root / "startup.log"
        log.write_text("main window watchdog expired elapsed_ms=6010\n", encoding="utf-8")
        child = Mock()
        child.wait.return_value = 0
        with self.assertRaisesRegex(RuntimeError, "before the frontend"):
            launch.watch_startup(child, log)
        child.wait.side_effect = subprocess.TimeoutExpired("fixture", 0.5)
        with self.assertRaisesRegex(RuntimeError, "left running"):
            launch.watch_startup(child, log, timeout=0)
        log.write_text("frontend requested main window reveal elapsed_ms=9300\n", encoding="utf-8")
        launch.watch_startup(child, log, timeout=0)
        child.terminate.assert_not_called()
        child.kill.assert_not_called()

    def test_direct_console_only_reports_known_phases_once(self):
        log = self.root / "startup.log"
        log.write_text("other data\nguide binding requested elapsed_ms=351\n"
                       "guide extra content elapsed_ms=404\n", encoding="utf-8")
        seen = set()
        with patch("builtins.print") as report:
            launch.report_guide_timings(log, seen)
            launch.report_guide_timings(log, seen)
            report.assert_called_once_with("guide binding requested elapsed_ms=351", flush=True)

    def test_distinguishes_preload_and_frontend_commit_without_leaking_diagnostics(self):
        log = self.root / "startup.log"
        log.write_text("main window watchdog expired elapsed_ms=6100\n"
                       "frontend requested main window reveal elapsed_ms=8000\n"
                       "other guide binding ready elapsed_ms=9000\n", encoding="utf-8")
        with patch("builtins.print") as report:
            launch.report_guide_timings(log, set())
        self.assertEqual([row.args[0] for row in report.call_args_list],
                         ["main window watchdog expired elapsed_ms=6100",
                          "frontend requested main window reveal elapsed_ms=8000"])

    def test_live_preview_never_starts_a_channel_service(self):
        with (patch.object(launch, "check_client", return_value=self.client),
              patch.object(launch, "desktop") as desktop):
            launch.main(["--live-preview"])
            env = desktop.call_args.args[2]
            for key in [launch.PREVIEW, launch.ISOLATED, "DCC_BUDDY_GUIDE_LIVE"]:
                self.assertEqual(env[key], "1")
            self.assertEqual(env["DCC_BUDDY_CUEMESH_PORT"], "0")

    def test_coach_fixture_cannot_inherit_a_real_target(self):
        with (patch.dict(os.environ, {"DCC_BUDDY_GUIDE_DIRECT": "1.31.0:123:456"}),
              patch.object(launch, "check_client", return_value=self.client),
              patch.object(launch, "desktop") as desktop):
            launch.main(["--coach-fixture"])
            env = desktop.call_args.args[2]
            self.assertEqual(env["DCC_BUDDY_GUIDE_FIXTURE"], "1")
            self.assertEqual(env[launch.ISOLATED], "1")
            self.assertNotIn("DCC_BUDDY_GUIDE_DIRECT", env)
            self.assertNotIn("DCC_BUDDY_GUIDE_LIVE", env)
            with self.assertRaises(SystemExit):
                launch.main(["--coach-fixture", "--start-guide", "1.31.0", "123", "456"])
            desktop.assert_called_once()

    def test_direct_navigation_is_only_for_the_explicit_window_binding(self):
        with (patch.object(launch, "check_client", return_value=self.client),
              patch.object(launch, "desktop") as desktop):
            launch.main(["--live-preview", "--start-guide", "1.31.0", "123", "456"])
            self.assertEqual(desktop.call_args.args[2]["DCC_BUDDY_GUIDE_DIRECT"], "1.31.0:123:456")
            with self.assertRaises(SystemExit):
                launch.main(["--live-preview", "--start-guide", "1.31.0", "123", "0"])
            desktop.assert_called_once()

    def test_native_launcher_keeps_user_paths_out_of_the_host_contract(self):
        script=(launch.HERE / "show-coach.cmd").read_text(encoding="utf-8")
        self.assertIn('"%CLIENT%" --show-coach %COACH_LANG%', script)
        self.assertIn('"%CLIENT%" --show-coach "%~1" "%~2" "%~3" "%~4"', script)
        self.assertIn('if /i "%~1"=="--hint-bot" goto bot', script)
        self.assertIn('if /i "%~1"=="--start-bot" goto bot', script)
        self.assertNotIn("WXWork.exe",script)
        self.assertNotIn("%*",script)

    def test_workbench_shortcut_never_selects_the_two_step_route(self):
        script=(launch.HERE / "continue-bot.cmd").read_text(encoding="utf-8")
        self.assertIn('"%CLIENT%" --show-coach --workbench %COACH_LANG%',script)
        self.assertIn(r'if not exist "%DCC_BUDDY_PREVIEW_DIR%\guide-provider\dcc-cua.exe" goto missing', script)
        for forbidden in ("--start-guide","--start-bot","--live","%*","WXWork.exe","if not defined DCC_BUDDY_PREVIEW_DIR"):
            self.assertNotIn(forbidden,script)

    def test_automatic_shortcut_has_no_first_step_or_external_executable(self):
        script = (launch.HERE / "open-smart-bot.cmd").read_text(encoding="utf-8")
        self.assertIn('"%CLIENT%" --show-coach --open-smart-bot %COACH_LANG%', script)
        for forbidden in ("--start-guide", "--start-bot", "--live", "%*", "WXWork.exe",
                          "if not defined DCC_BUDDY_PREVIEW_DIR", "workbench_region_locate"):
            self.assertNotIn(forbidden, script)

    def test_diagnostic_switch_preserves_the_launcher_directory(self):
        for name in ("show-coach.cmd", "continue-bot.cmd", "open-smart-bot.cmd"):
            script=(launch.HERE / name).read_text(encoding="utf-8")
            self.assertIn("shift /1",script)
            self.assertNotIn("  shift\n",script)

    def test_fresh_wecom_guide_is_one_local_request_with_no_inherited_target(self):
        script = (launch.HERE / "start-wecom-guide.cmd").read_text(encoding="utf-8")
        self.assertIn('"%CLIENT%" --show-coach --guide-wecom %COACH_LANG%', script)
        self.assertIn('set "DCC_BUDDY_GUIDE_DIRECT="', script)
        self.assertIn('set "DCC_BUDDY_GUIDE_FIXTURE="', script)
        self.assertIn('set "DCC_BUDDY_PREVIEW_DIR=%~dp0', script)
        self.assertIn(r'guide-provider\dcc-cua.exe', script)
        for banned in ("--open-smart-bot", "--start-bot", "--start-guide", "%*", "if not defined DCC_BUDDY_PREVIEW_DIR"):
            self.assertNotIn(banned, script)

    def test_native_rehearsal_is_a_separate_no_target_switch(self):
        script = (launch.HERE / "show-coach.cmd").read_text(encoding="utf-8")
        self.assertIn('if /i "%~1"=="--fixture-flow" goto flow', script)
        self.assertIn(':flow\n"%CLIENT%" --native-coach-flow\ngoto done', script)
        self.assertNotIn("1.31.0", script)
        self.assertNotIn("1.31.1", script)

    def test_sidebar_shortcuts_have_distinct_fixed_scopes(self):
        wrapper = (launch.HERE / "start-wecom-guide.cmd").read_text(encoding="utf-8")
        for file, option, entry in [
            ("open-workbench.cmd", "--rail-only", "--open-workbench"),
            ("open-active-bot.cmd", "--active-panel", "--open-active-bot"),
            ("guide-from-sidebar.cmd", "--with-rail", "--guide-wecom-with-rail"),
        ]:
            script = (launch.HERE / file).read_text(encoding="utf-8")
            self.assertIn(f'call "%~dp0start-wecom-guide.cmd" {option}', script)
            self.assertNotIn("%*", script)
            self.assertIn(f'"%CLIENT%" --show-coach {entry} %COACH_LANG%', wrapper)
        self.assertIn('set "SCOPE=apps"', wrapper)

    def test_both_shell_launchers_forward_the_entire_binding(self):
        for script, mode in (("start-live.cmd", "--live"), ("start-navigation.cmd", "--live-preview")):
            wrapper = (launch.HERE / script).read_text(encoding="utf-8")
            self.assertIn(f'call "%~dp0start.cmd" {mode} %*', wrapper)
        with (patch.object(launch, "check_client", return_value=self.client),
              patch.object(launch.subprocess, "Popen") as spawn):
            spawn.return_value.wait.return_value = 0
            launch.main(["--live", "--start-guide", "1.31.0", "123", "456"])
            self.assertEqual(spawn.call_args.kwargs["env"]["DCC_BUDDY_GUIDE_DIRECT"], "1.31.0:123:456")
            with patch.dict(os.environ, {"DCC_BUDDY_GUIDE_DIRECT": "1.31.0:123:456"}):
                launch.main(["--live"])
                self.assertNotIn("DCC_BUDDY_GUIDE_DIRECT", spawn.call_args.kwargs["env"])

    def test_no_profile_or_auth_inheritance(self):
        overrides = {key: "unrelated" for key in ("DCC_BUDDY_HOME", "DCC_MCP_REGISTRY_DIR", "WEBVIEW2_USER_DATA_FOLDER",
                     "CUEMESH_TOKEN", "DCC_MCP_DESKTOP_CUEMESH_TOKEN", "DCC_BUDDY_ISOLATED_PROFILE_CLEANUP",
                     "DCC_MCP_REMOTE_PORT", "PYTHONPATH", "HTTP_PROXY", "DCC_MCP_CDP_PORT")}
        with patch.dict(os.environ, overrides):
            env = launch.isolated_env(self.root)
            self.assertNotIn("unrelated", env.values())
            self.assertEqual(os.environ["DCC_BUDDY_HOME"], "unrelated")
        for key in ("DCC_BUDDY_HOME", "DCC_MCP_REGISTRY_DIR", "DCC_BUDDY_DATA_DIR",
                    "APPDATA", "LOCALAPPDATA", "USERPROFILE", "TMP", "CUEMESH_HOME"):
            self.assertTrue(Path(env[key]).is_relative_to(self.root))
        self.assertEqual(env["DCC_MCP_REMOTE_PORT"], "0")
        self.assertEqual(env["DCC_MCP_CDP_PORT"], "0")
        self.assertEqual(env["DCC_MCP_HOST"], "127.0.0.1")
        self.assertGreater(int(env["DCC_MCP_GATEWAY_PORT"]), 0)

    def test_previous_version_only_seeds_a_new_demo_ledger(self):
        env = launch.isolated_env(self.root)
        launch.seed_previous_version(self.root, "0.1.10")
        ledger = Path(env["DCC_BUDDY_HOME"]) / "migrations" / "state-ledger.json"
        self.assertEqual(json.loads(ledger.read_text())["lastAppVersion"], "0.1.10")
        with self.assertRaises(FileExistsError):
            launch.seed_previous_version(self.root, "0.1.9")

    def test_waits_for_only_the_owned_profile(self):
        profile = self.root / "TMP" / "dcc-buddy-webview2-test"
        profile.mkdir(parents=True)
        peer = self.root / "TMP" / "other"
        peer.mkdir()
        with self.assertRaises(TimeoutError):
            launch.wait_for_webview_cleanup(self.root, timeout=0)
        with patch("launch.time.sleep", side_effect=lambda _: profile.rmdir()):
            launch.wait_for_webview_cleanup(self.root)
        self.assertTrue(peer.exists())

    def test_zero_exit_before_tauri_is_not_success(self):
        child = Mock()
        child.wait.return_value = 0
        child.poll.return_value = 0
        with patch("launch.subprocess.Popen", return_value=child) as spawn, patch("builtins.print"):
            with self.assertRaisesRegex(RuntimeError, "before Tauri"):
                launch.desktop(self.client, self.root, {})
            self.assertEqual(spawn.call_args.args[0], [self.client])
            child.terminate.assert_not_called()

    def test_native_setup_without_a_mounted_guide_is_not_success(self):
        child = Mock()
        child.wait.return_value = 0
        child.poll.return_value = 0
        (self.root / "startup.log").write_text("tauri initialized", encoding="ascii")
        with patch("launch.subprocess.Popen", return_value=child), patch("builtins.print"):
            with self.assertRaisesRegex(RuntimeError, "guide did not mount"):
                launch.desktop(self.client, self.root, {})

    def test_build_uses_same_output_and_never_launches(self):
        with (patch.object(launch, "DEBUG", self.debug), patch.object(launch, "ROOT", self.root),
              patch("launch.subprocess.run") as run, patch.object(launch, "check_client") as check,
              patch("builtins.print")):
            launch.main(["--build"])
            commands = [c.args[0] for c in run.call_args_list]
            self.assertEqual([cmd[2] for cmd in commands],
                             ["fetch-sidecars-windows", "build-voice-bridge", "build-frontend", "build"])
            self.assertEqual(commands[1][-1], "x86_64-pc-windows-msvc")
            self.assertEqual(commands[-1][commands[-1].index("--target-dir") + 1], str(self.debug.parent))
            self.assertIn("--locked", commands[-1])
            check.assert_called_once_with(self.debug)

    def test_reuses_a_staged_voice_bridge_without_launching_any_service(self):
        folder = self.root / "src-tauri" / "binaries"
        folder.mkdir(parents=True)
        (folder / "dcc-voice-bridge-x86_64-pc-windows-msvc.exe").touch()
        with patch.object(launch, "ROOT", self.root), patch("launch.subprocess.run") as run:
            launch.ensure_voice_bridge()
            run.assert_not_called()

    def test_verify_must_run_the_exact_ignored_test(self):
        env = {"TMP": str(self.root)}
        with patch("launch.subprocess.run") as run:
            run.return_value = SimpleNamespace(returncode=0, stdout=b"test result: ok. 0 passed;")
            with self.assertRaises(RuntimeError):
                launch.verify(self.client, self.root, env, "fixture")
            args = run.call_args
            self.assertEqual(args.args[0][1:4], ["--exact", launch.TEST, "--ignored"])
            self.assertEqual(args.kwargs["env"]["DCC_BUDDY_TEST_INSTANCE"], "fixture")
            self.assertNotIn("DCC_BUDDY_TEST_INSTANCE", env)


@unittest.skipUnless(os.name == "nt", "Windows job and session mutex")
class PreviewLifetimeTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.mutex = "Local\\DccBuddy.Test." + uuid.uuid4().hex

    def start(self, *args):
        # Python checks TMPDIR before TEMP and TMP, including on Windows.
        scratch = str(self.folder)
        process = subprocess.Popen(
            [sys.executable, "-B", "-E", "-s", "preview_test_host.py", self.mutex, *args],
            cwd=launch.HERE, env=dict(os.environ, TMPDIR=scratch, TEMP=scratch, TMP=scratch),
            creationflags=subprocess.CREATE_NO_WINDOW, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True,
        )
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait, timeout=5)
        self.addCleanup(process.kill)
        return process

    def running_preview(self, *args):
        import _winapi
        owner = self.start(*args)
        for _ in range(200):
            if owner.poll() is not None:
                self.fail(owner.stdout.read())
            ready = list(self.folder.glob("dcc-buddy-onboarding-*/*.ready"))
            if ready:
                break
            time.sleep(0.05)
        else:
            self.fail("Preview did not create its private profile")
        client, worker = map(int, ready[0].stem.split("."))
        handles = []
        for pid in (client, worker):
            handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, pid)
            self.addCleanup(_winapi.CloseHandle, handle)
            self.assertEqual(_winapi.WaitForSingleObject(handle, 0), _winapi.WAIT_TIMEOUT)
            handles.append(handle)
        return owner, ready[0].parent, handles

    def test_duplicate_modes_refused_and_normal_exit_waits_for_cleanup(self):
        import _winapi
        owner, root, (client, worker) = self.running_preview()
        for args in ([], ["--live-preview", "--start-guide", "1.31.1", "123", "456"],
                     ["--coach-fixture"], ["--blender"]):
            duplicate = self.start(*args)
            output, _ = duplicate.communicate(timeout=5)
            self.assertNotEqual(duplicate.returncode, 0)
            self.assertIn("already running", output)
        self.assertEqual(list(self.folder.iterdir()), [root])
        self.assertEqual(_winapi.WaitForSingleObject(client, 0), _winapi.WAIT_TIMEOUT)
        (root / "quit").touch()
        self.assertEqual(_winapi.WaitForSingleObject(client, 5000), 0)
        with self.assertRaises(subprocess.TimeoutExpired):
            owner.wait(timeout=0.3)
        self.assertEqual(_winapi.WaitForSingleObject(worker, 0), _winapi.WAIT_TIMEOUT)
        (root / "release").touch()
        self.assertEqual(owner.wait(timeout=5), 0, owner.stdout.read())
        self.assertFalse(root.exists())

    def test_forced_launcher_exit_stops_tree_and_releases_slot(self):
        import _winapi
        with tempfile.TemporaryDirectory() as inherited, patch.dict(os.environ, TMPDIR=inherited):
            owner, root, handles = self.running_preview("--live-preview")
            self.assertEqual(list(Path(inherited).iterdir()), [])
        owner.kill()
        owner.wait(timeout=5)
        for handle in handles:
            self.assertEqual(_winapi.WaitForSingleObject(handle, 5000), 0)
        # Forced termination can leave files. Never reuse or delete a peer's root.
        next(root.glob("*.ready")).unlink()
        next_owner, new_root, _ = self.running_preview("--coach-fixture")
        self.assertNotEqual(root, new_root)
        (new_root / "release").touch()
        (new_root / "quit").touch()
        self.assertEqual(next_owner.wait(timeout=5), 0, next_owner.stdout.read())


class FixtureTests(unittest.TestCase):
    def test_refuses_foreign_process_port_or_endpoint(self):
        ready = {"pid": 123, "port": 42000, "instance_id": "fixture"}
        item = dict(ready, dcc_type="blender", host="127.0.0.1", mcp_url="http://127.0.0.1:42000/mcp")
        self.assertEqual(fixture.registered_instance([item], 123, ready), "fixture")
        for change in ({"pid": 999}, {"host": "0.0.0.0"}, {"port": 42}, {"stale": True},
                       {"mcp_url": "http://127.0.0.1:42001/mcp"}, {"instance_id": "other"},
                       {"mcp_url": "http://example.invalid/mcp"}, {"dcc_type": "other"}):
            with self.assertRaises(RuntimeError):
                fixture.registered_instance([{**item, **change}], 123, ready)
        with self.assertRaises(RuntimeError):
            fixture.registered_instance([item, item], 123, ready)

    def test_config_must_be_loopback_before_start(self):
        root = Path.cwd().resolve()
        cfg = SimpleNamespace(host="127.0.0.1", gateway_port=41100, gateway_remote_host="127.0.0.1",
                              gateway_remote_port=0, registry_dir=str(root))
        server = SimpleNamespace(_config=cfg, _enable_gateway_failover=False)
        check_config(server, root, 41100)
        for item in ({"host": "0.0.0.0"}, {"gateway_remote_port": 41101}, {"gateway_remote_host": "0.0.0.0"},
                     {"gateway_port": 0}, {"registry_dir": str(root.parent)}):
            with self.assertRaises(RuntimeError):
                check_config(SimpleNamespace(_config=SimpleNamespace(**{**vars(cfg), **item}),
                                             _enable_gateway_failover=False), root, 41100)

    def test_startup_failure_still_stops_owned_process(self):
        child = Mock()
        child.poll.return_value = None
        child.wait.side_effect = [subprocess.TimeoutExpired("fixture", 15), 0]
        with (tempfile.TemporaryDirectory() as name, patch("fixture.inventory", return_value=[]),
              patch("fixture.subprocess.Popen", return_value=child) as spawn,
              patch("fixture.wait_for_registration", side_effect=TimeoutError("registration"))):
            root = Path(name)
            with self.assertRaisesRegex(TimeoutError, "registration"):
                with fixture.blender_fixture(root, {}, Path(__file__), Path(__file__)):
                    self.fail("Unregistered host")
            self.assertTrue((root / "stop").exists())
            child.kill.assert_called_once()
            self.assertIn("--background", spawn.call_args.args[0])
            self.assertIn("--factory-startup", spawn.call_args.args[0])

    def test_inventory_rejects_shared_registry(self):
        with tempfile.TemporaryDirectory() as name, patch("fixture.subprocess.run") as run:
            root = Path(name)
            run.return_value = SimpleNamespace(returncode=0, stdout=b'{"instances":[],"registry_dir":"wrong"}')
            with self.assertRaises(RuntimeError):
                fixture.inventory(root / "tool.exe", root, {"DCC_MCP_REGISTRY_DIR": str(root)})
            self.assertEqual(run.call_args.args[0][:4], [root / "tool.exe", "--gateway", "local", "--no-auto-gateway"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
