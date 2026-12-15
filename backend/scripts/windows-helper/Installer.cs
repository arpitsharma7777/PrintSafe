using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class Installer
{
    private const string Title = "PrintSafe Helper";
    private const string Version = "1.1.0";
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\PrintSafeHelper";
    private static readonly string Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PrintSafeHelper");
    private static readonly string App = Path.Combine(Home, "app");
    private static readonly string Exe = Path.Combine(App, "PrintSafeHelper.exe");
    private static readonly string Shortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "PrintSafe Helper.lnk");
    private static readonly string Instance = @"Local\PrintSafeHelper-" + WindowsIdentity.GetCurrent().User.Value;

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--verify-package") return Verify(Path.GetFullPath(args[1]));
        try
        {
            if (args.Length == 2 && args[0] == "--remove") return FinishUninstall(int.Parse(args[1]));
            string self = Assembly.GetExecutingAssembly().Location;
            if (String.Equals(self, Path.Combine(App, "Uninstall.exe"), StringComparison.OrdinalIgnoreCase)) return BeginUninstall(self);
            if (!Environment.Is64BitOperatingSystem) throw new InvalidOperationException("This setup requires 64-bit Windows.");
            if (MessageBox.Show("Install PrintSafe Helper for your Windows user? It starts when you sign in to Windows.",
                Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return 0;
            Guard(delegate { Install(); });
            Process.Start(new ProcessStartInfo(Exe) { UseShellExecute = false });
            return 0;
        }
        catch (InvalidOperationException error) { ShowError(error.Message); }
        catch { ShowError("Setup could not finish. Check Windows permissions and disk space, then try again."); }
        return 1;
    }

    private static void ShowError(string message) { MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error); }

    private static void Guard(Action action)
    {
        using (var mutex = new Mutex(false, Instance))
        {
            bool acquired;
            try { acquired = mutex.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
            if (!acquired) throw new InvalidOperationException("PrintSafe Helper is running. Right-click its icon by the clock and choose Quit helper first.");
            try { action(); } finally { mutex.ReleaseMutex(); }
        }
    }

    private static void EnsureRegularDirectory(string folder)
    {
        if (Directory.Exists(folder) && (File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0)
            throw new IOException();
    }

    private static void Install()
    {
        EnsureRegularDirectory(Home);
        EnsureRegularDirectory(App);
        string stage = Path.Combine(Home, "setup-" + Guid.NewGuid().ToString("N"));
        string previous = Path.Combine(Home, "old-" + Guid.NewGuid().ToString("N"));
        try
        {
            Extract(stage);
            if (Directory.Exists(App))
            {
                if (!File.Exists(Path.Combine(App, ".printsafe-install"))) throw new IOException();
                Directory.Move(App, previous);
            }
            try { Directory.Move(stage, App); }
            catch
            {
                if (Directory.Exists(previous) && !Directory.Exists(App)) Directory.Move(previous, App);
                throw;
            }
            using (var run = Registry.CurrentUser.CreateSubKey(RunKey)) run.SetValue("PrintSafeHelper", Quote(Exe) + " --background");
            using (var key = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                key.SetValue("DisplayName", Title);
                key.SetValue("DisplayVersion", Version);
                key.SetValue("Publisher", "PrintSafe");
                key.SetValue("InstallLocation", App);
                key.SetValue("DisplayIcon", Exe);
                key.SetValue("NoModify", 1);
                key.SetValue("NoRepair", 1);
                key.SetValue("UninstallString", Quote(Path.Combine(App, "Uninstall.exe")));
            }
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link = shell.CreateShortcut(Shortcut);
            link.TargetPath = Exe;
            link.WorkingDirectory = App;
            link.Save();
        }
        finally
        {
            RemoveOwned(stage);
            RemoveOwned(previous);
        }
    }

    private static int BeginUninstall(string self)
    {
        if (MessageBox.Show("Remove PrintSafe Helper from this PC? Disconnect the device in PrintSafe Printer Settings to revoke its online access.",
            Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return 0;
        Guard(delegate {
            string copy = Path.Combine(Path.GetTempPath(), "PrintSafe-remove-" + Guid.NewGuid().ToString("N") + ".exe");
            File.Copy(self, copy);
            Process.Start(new ProcessStartInfo(copy, "--remove " + Process.GetCurrentProcess().Id) { UseShellExecute = false });
        });
        return 0;
    }

    private static int FinishUninstall(int original)
    {
        string self = Assembly.GetExecutingAssembly().Location;
        if (!Path.GetDirectoryName(self).Equals(Path.GetTempPath().TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase) ||
            !Path.GetFileName(self).StartsWith("PrintSafe-remove-", StringComparison.Ordinal)) return 1;
        try { using (var parent = Process.GetProcessById(original)) if (!parent.WaitForExit(10000)) return 1; }
        catch (ArgumentException) { }
        Guard(delegate {
            EnsureRegularDirectory(Home);
            EnsureRegularDirectory(App);
            if (!File.Exists(Path.Combine(App, ".printsafe-install"))) throw new IOException();
            RemoveOwned(App);
            File.Delete(Path.Combine(Home, "device.dat"));
            using (var run = Registry.CurrentUser.OpenSubKey(RunKey, true)) { if (run != null) run.DeleteValue("PrintSafeHelper", false); }
            Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
            File.Delete(Shortcut);
            if (Directory.Exists(Home) && Directory.GetFileSystemEntries(Home).Length == 0) Directory.Delete(Home);
        });
        MessageBox.Show("PrintSafe Helper was removed from this Windows account.", Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 0;
    }

    private static int Verify(string target)
    {
        if (Directory.Exists(target) || !System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(target),
            @"\Apackage-check-[a-f0-9]{32}\z")) return 5;
        try
        {
            Extract(target);
            int gui = RunCheck(target, "PrintSafeHelper.exe", "--verify-gui " + Quote(target));
            if (gui != 0) return 10 + gui;
            int restart = RunCheck(target, "PrintSafeHelper.exe", "--verify-restart " + Quote(target));
            if (restart != 0) return 30 + restart;
            int worker = RunCheck(target, "node.exe", @"backend\scripts\windows-helper\worker.js --check-install");
            return worker == 0 ? 0 : 20 + worker;
        }
        catch { return 6; }
        finally { RemoveOwned(target); }
    }

    private static int RunCheck(string folder, string program, string args)
    {
        using (var child = Process.Start(new ProcessStartInfo(Path.Combine(folder, program), args) {
            WorkingDirectory = folder, UseShellExecute = false, CreateNoWindow = true,
        }))
        {
            if (child.WaitForExit(20000)) return child.ExitCode;
            child.Kill();
            child.WaitForExit();
            return 7;
        }
    }

    private static string Quote(string path) { return "\"" + path + "\""; }

    private static void Extract(string target)
    {
        Directory.CreateDirectory(target);
        // Mark only the freshly created, caller-owned extraction directory for cleanup.
        File.WriteAllText(Path.Combine(target, ".printsafe-install"), Title);
        string root = Path.GetFullPath(target) + Path.DirectorySeparatorChar;
        using (var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("PrintSafePayload"))
        using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
        {
            foreach (var entry in zip.Entries)
            {
                string file = Path.GetFullPath(Path.Combine(root, entry.FullName));
                if (!file.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
                if (entry.Name.Length == 0) { Directory.CreateDirectory(file); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                using (var input = entry.Open())
                using (var output = new FileStream(file, FileMode.CreateNew)) input.CopyTo(output);
            }
        }
    }

    private static void RemoveOwned(string folder)
    {
        EnsureRegularDirectory(folder);
        if (File.Exists(Path.Combine(folder, ".printsafe-install"))) Directory.Delete(folder, true);
    }
}
