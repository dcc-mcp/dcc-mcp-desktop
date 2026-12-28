// A disposable console executable for both sides of the portable launch contract.
// No network listeners, WebView, credentials, or installed products are needed.
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal static class PreviewFixture
{
    private static readonly string Root = Env("DCC_MCP_TEST_DATA_DIRECTORY");
    private static readonly int Pid = Process.GetCurrentProcess().Id;

    private static string Env(string name) { return Environment.GetEnvironmentVariable(name); }
    private static string Marker(string name) { return Path.Combine(Root, name); }

    private static void StartChild(string role)
    {
        using (Process.Start(new ProcessStartInfo {
            FileName = Process.GetCurrentProcess().MainModule.FileName,
            Arguments = role,
            UseShellExecute = false,
            CreateNoWindow = true
        })) { }
    }

    private static void Mark(string role)
    {
        File.WriteAllText(Marker(role + ".pid"), Pid.ToString());
    }

    private static bool WaitFor(string signal)
    {
        var timer = Stopwatch.StartNew();
        while (timer.Elapsed.TotalSeconds < 90)
        {
            if (File.Exists(Marker(signal))) return true;
            Thread.Sleep(50);
        }
        return false;
    }

    private static int Main(string[] args)
    {
        string role = args.Length == 0 ? "desktop" : args[0];
        if (role == "serve")
        {
            // Spawn descendants immediately, before announcing readiness.
            StartChild("agent");
            foreach (var key in new[] { "TASK_ID", "TOKEN", "DELEGATED_ACP_HOST", "TEST_SENTINEL" })
                if (String.IsNullOrEmpty(Env("CUEMESH_WORKBUDDY_CLOUD_" + key))) return 2;
            if (String.IsNullOrEmpty(Env("CUEMESH_TOKEN"))) return 3;
            Console.WriteLine("fixture stdout");
            Console.Error.WriteLine("fixture stderr");
            string run = Directory.CreateDirectory(Path.Combine(Root, "CueMesh", "run")).FullName;
            File.WriteAllText(Path.Combine(run, "cuemesh.endpoint.json"),
                "{\"product\":\"CueMesh\",\"pid\":" + Pid +
                ",\"supervisor_pid\":" + Env("CUEMESH_SUPERVISOR_PID") +
                ",\"token_required\":true,\"bind\":\"127.0.0.1:54321\"}");
        }
        else if (role == "agent")
        {
            StartChild("agent-child");
        }
        else if (role == "--prepare-portable-profile" || role == "desktop")
        {
            if (Env("DCC_BUDDY_HOME") != Root || Env("DCC_BUDDY_PORTABLE_RESERVATION") != Root ||
                Env("DCC_MCP_DESKTOP_ISOLATED") != "1") return 4;
            foreach (string key in Environment.GetEnvironmentVariables().Keys)
                if (key.StartsWith("CUEMESH_WORKBUDDY_CLOUD_", StringComparison.OrdinalIgnoreCase)) return 5;
            if (role == "--prepare-portable-profile")
            {
                Mark("gate");
                if (File.Exists(Marker("reject"))) return 9;
                if (File.Exists(Marker("pause"))) Thread.Sleep(90000);
                return 0;
            }
            if (String.IsNullOrEmpty(Env("DCC_MCP_DESKTOP_CUEMESH_TOKEN")) ||
                !String.IsNullOrEmpty(Env("CUEMESH_TOKEN"))) return 6;
            StartChild("webview");
            Mark(role);
            string desktopMarker = Env("DCC_MCP_TEST_DESKTOP_MARKER");
            if (!String.IsNullOrEmpty(desktopMarker))
            {
                File.WriteAllText(desktopMarker, "{\"pid\":" + Pid + "}");
                Thread.Sleep(Int32.Parse(Env("DCC_MCP_TEST_DESKTOP_DELAY_MS")));
            }
            else if (!WaitFor("quit")) return 7;
            StartChild("cleanup");
            File.WriteAllText(Marker("exiting"), "1");
            return 0;
        }
        else if (role == "webview" || role == "cleanup")
        {
            Mark(role);
            if (!WaitFor("exiting")) return 8;
            if (role == "cleanup")
            {
                Thread.Sleep(500);
                File.WriteAllText(Marker("cleaned"), "1");
            }
            return 0;
        }
        Mark(role);
        Thread.Sleep(role == "independent" ? 240000 : 90000);
        return 0;
    }
}
