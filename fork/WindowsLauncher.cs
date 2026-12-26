using System;
using System.Collections;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("P3")]
[assembly: AssemblyProduct("P3")]

internal static class WindowsLauncher
{
    [STAThread]
    static int Main(string[] args)
    {
        bool versionOnly = args.Length == 1 && args[0] == "--version";
        try
        {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (String.IsNullOrEmpty(local) || !Path.IsPathRooted(local))
                throw new InvalidOperationException("The local application data path is unavailable.");
            string home = Path.Combine(local, "Highlighter Desktop");
            string desktop = Path.Combine(root, "app", "apps", "desktop");
            if (!File.Exists(Path.Combine(desktop, "package.json")) ||
                !File.Exists(Path.Combine(desktop, "dist-electron", "main.cjs")) ||
                !File.Exists(Path.Combine(root, "app", "apps", "server", "dist", "client", "index.html")))
                throw new FileNotFoundException("Extract the entire ZIP before starting P3.");
            var start = new ProcessStartInfo
            {
                FileName = Path.Combine(root, "runtime", "electron.exe"),
                // The directory lets Electron read package.json before resolving the SSH version.
                Arguments = "." + (versionOnly ? " --version" : ""),
                WorkingDirectory = desktop,
                RedirectStandardOutput = versionOnly,
                UseShellExecute = false
            };
            var env = start.EnvironmentVariables;
            foreach (string name in new ArrayList(env.Keys))
            {
                if (name.StartsWith("T3CODE_", StringComparison.OrdinalIgnoreCase) ||
                    String.Equals(name, "VITE_DEV_SERVER_URL", StringComparison.OrdinalIgnoreCase) ||
                    String.Equals(name, "ELECTRON_RUN_AS_NODE", StringComparison.OrdinalIgnoreCase))
                    env.Remove(name);
            }
            if (!versionOnly) Directory.CreateDirectory(home);
            env["T3CODE_HOME"] = Path.Combine(home, "data");
            env["T3CODE_DESKTOP_USER_DATA_DIR"] = Path.Combine(home, "profile");
            env["T3CODE_DESKTOP_APP_USER_MODEL_ID"] = "local.p3.desktop";
            env["T3CODE_TELEMETRY_ENABLED"] = "false";
            env["T3CODE_DISABLE_AUTO_UPDATE"] = "true";
            using (var child = Process.Start(start))
            {
                if (child == null) throw new InvalidOperationException("Could not start the P3 runtime.");
                if (versionOnly)
                {
                    string version = child.StandardOutput.ReadToEnd();
                    child.WaitForExit();
                    Console.Write(version);
                    return child.ExitCode;
                }
            }
            return 0;
        }
        catch (Exception e)
        {
            if (versionOnly) Console.Error.WriteLine(e.Message);
            else MessageBox.Show(e.Message, "P3", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
