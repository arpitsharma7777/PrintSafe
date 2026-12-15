using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class Helper
{
    internal static readonly string Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PrintSafeHelper");
    internal static readonly string Instance = @"Local\PrintSafeHelper-" + WindowsIdentity.GetCurrent().User.Value;
    internal const string Settings = "https://printsafe-37hd.onrender.com/dashboard?view=printers";

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (args.Length == 2 && args[0] == "--verify-restart")
        {
            try
            {
                var restored = Device.Load(Path.Combine(Path.GetFullPath(args[1]), "device-test.dat"));
                return restored != null && restored.slug == null && restored.disconnectPending &&
                    restored.pairingCode == "AQIDBAUGBwgJCgsMDQ4PEA" ? 0 : 2;
            }
            catch { return 3; }
        }
        if (args.Length == 2 && args[0] == "--verify-gui")
        {
            try
            {
                string file = Path.Combine(Path.GetFullPath(args[1]), "device-test.dat");
                var device = new Device { token = Device.NewToken(), slug = "test", name = "Synthetic shop" };
                Device.Save(file, device);
                if (Device.Load(file).token != device.token || Encoding.UTF8.GetString(File.ReadAllBytes(file)).Contains(device.token)) return 2;
                device.slug = null;
                device.pairingCode = "AQIDBAUGBwgJCgsMDQ4PEA";
                device.disconnectPending = true;
                Device.Save(file, device);
                var pending = Device.Load(file);
                if (pending.slug != null || pending.pairingCode != device.pairingCode || !pending.disconnectPending) return 2;
                using (var window = new Setup(null, true))
                {
                    int result = 3;
                    window.Shown += delegate { result = window.VerifyControls() ? 0 : 3; window.Close(); };
                    Application.Run(window);
                    return result;
                }
            }
            catch { return 4; }
        }
        using (var gate = new Mutex(false, Instance))
        using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, Instance + "-show"))
        {
            bool acquired;
            try { acquired = gate.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
            if (!acquired) { if (args.Length == 0) show.Set(); return 0; }
            try
            {
                using (var window = new Setup(show, false))
                {
                    if (args.Length == 1 && args[0] == "--background") window.Shown += delegate { window.Hide(); };
                    Application.Run(window);
                }
                return 0;
            }
            finally { gate.ReleaseMutex(); }
        }
    }
}

public sealed class Device
{
    public string token { get; set; }
    public string slug { get; set; }
    public string name { get; set; }
    public string pairingCode { get; set; }
    public bool disconnectPending { get; set; }
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("PrintSafe Helper v1");

    internal static string NewToken()
    {
        var bytes = new byte[32];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
        return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
    }
    internal static Device Load(string path)
    {
        if (!File.Exists(path)) return null;
        byte[] clear = ProtectedData.Unprotect(File.ReadAllBytes(path), Entropy, DataProtectionScope.CurrentUser);
        try
        {
            var device = new JavaScriptSerializer().Deserialize<Device>(Encoding.UTF8.GetString(clear));
            if (device == null || !Regex.IsMatch(device.token ?? "", @"\A[a-f0-9]{64}\z") ||
                (String.IsNullOrWhiteSpace(device.slug) && !Regex.IsMatch(device.pairingCode ?? "", @"\A[A-Za-z0-9_-]{22}\z")))
                throw new InvalidDataException();
            return device;
        }
        finally { Array.Clear(clear, 0, clear.Length); }
    }
    internal static void Save(string path, Device device)
    {
        string temp = path + "." + Guid.NewGuid().ToString("N");
        byte[] clear = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(device));
        try
        {
            File.WriteAllBytes(temp, ProtectedData.Protect(clear, Entropy, DataProtectionScope.CurrentUser));
            if (File.Exists(path)) File.Replace(temp, path, null);
            else File.Move(temp, path);
        }
        finally { Array.Clear(clear, 0, clear.Length); File.Delete(temp); }
    }
}

public sealed class WorkerMessage
{
    public string state { get; set; }
    public string message { get; set; }
    public string slug { get; set; }
    public string name { get; set; }
    public string[] printers { get; set; }
}

internal sealed class Setup : Form
{
    private readonly string credential;
    private readonly TextBox code = new TextBox { Width = 360, MaxLength = 64, AccessibleName = "Pairing code" };
    private readonly Button paste = new Button { Text = "Paste Code", AutoSize = true };
    private readonly Button connect = new Button { Text = "Connect Account", AutoSize = true, Enabled = false };
    private readonly Button disconnect = new Button { Text = "Disconnect Account", AutoSize = true, Enabled = false };
    private readonly Label shop = new Label { Text = "No shop paired", AutoSize = true };
    private readonly Label status = new Label { AutoSize = true, MaximumSize = new Size(445, 0) };
    private readonly ListBox printers = new ListBox { Width = 410, Height = 105, AccessibleName = "Detected printers" };
    private readonly NotifyIcon tray;
    private readonly System.Windows.Forms.Timer activation;
    private readonly bool verify;
    private Process worker;
    private Device device;
    private bool quitting, disconnecting;
    private string workerAction;

    internal Setup(EventWaitHandle show, bool verify, string credentialPath = null)
    {
        this.verify = verify;
        credential = credentialPath ?? Path.Combine(Helper.Home, "device.dat");
        Text = "PrintSafe Helper";
        Icon = SystemIcons.Application;
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Font;
        ClientSize = new Size(500, 385);
        MinimumSize = new Size(480, 365);
        var layout = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoScroll = true, FlowDirection = FlowDirection.TopDown,
            WrapContents = false, Padding = new Padding(18) };
        var heading = new Label { Text = "PrintSafe  |  Windows printers", Font = new Font(Font, FontStyle.Bold),
            ForeColor = Color.FromArgb(29,78,216), AutoSize = true };
        layout.Controls.Add(heading);
        var link = new LinkLabel { Text = "Open PrintSafe Printer Settings", AutoSize = true };
        link.LinkClicked += delegate {
            try { Process.Start(new ProcessStartInfo(Helper.Settings) { UseShellExecute = true }); }
            catch { status.Text = "Open PrintSafe in your browser and go to Printer Settings."; }
        };
        layout.Controls.Add(link);
        layout.Controls.Add(new Label { Text = "Generate a pairing code in PrintSafe, then paste it below.", AutoSize = true });
        layout.Controls.Add(code);
        var actions = new FlowLayoutPanel { AutoSize = true };
        actions.Controls.Add(paste); actions.Controls.Add(connect); actions.Controls.Add(disconnect);
        layout.Controls.Add(actions); layout.Controls.Add(shop); layout.Controls.Add(status);
        layout.Controls.Add(new Label { Text = "Detected printers", AutoSize = true });
        layout.Controls.Add(printers);
        Controls.Add(layout);
        code.TextChanged += delegate { RefreshControls(); };
        paste.Click += delegate {
            try { ApplyClipboardText(Clipboard.GetText()); }
            catch (System.Runtime.InteropServices.ExternalException) { status.Text = "Clipboard is busy. Try again or type the pairing code."; }
        };
        connect.Click += delegate {
            if (!connect.Enabled) return;
            if (device != null) { StartWorker("pair", device, device.pairingCode); return; }
            var pending = new Device { token = Device.NewToken(), pairingCode = code.Text.Trim() };
            try { Device.Save(credential, pending); }
            catch { status.Text = "Windows could not save pairing. Check permissions and try again."; return; }
            device = pending;
            StartWorker("pair", device, device.pairingCode);
            code.Clear();
        };
        disconnect.Click += delegate {
            if (device == null || device.disconnectPending) return;
            device.disconnectPending = true;
            try { Device.Save(credential, device); }
            catch
            {
                device.disconnectPending = false;
                status.Text = "Windows could not save the disconnect request. Disconnect this helper on the Printers page.";
                return;
            }
            disconnecting = true;
            printers.Items.Clear();
            status.Text = "Disconnecting after any current printer submission finishes…";
            if (worker == null) StartDisconnect();
            else RequestStop();
            RefreshControls();
        };
        if (!verify)
        {
            tray = new NotifyIcon { Text = Text, Icon = Icon, Visible = true };
            var menu = new ContextMenuStrip();
            menu.Items.Add("Open PrintSafe Helper", null, delegate { ShowSetup(); });
            menu.Items.Add("Quit helper", null, delegate {
                quitting = true;
                if (worker == null) Close();
                else { status.Text = "Finishing the current printer operation…"; RequestStop(); }
            });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { ShowSetup(); };
            activation = new System.Windows.Forms.Timer { Interval = 350 };
            activation.Tick += delegate { if (show.WaitOne(0)) ShowSetup(); };
            activation.Start();
        }
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (!verify && e.CloseReason == CloseReason.UserClosing && !quitting) { e.Cancel = true; Hide(); }
            else if (worker != null) RequestStop();
        };
        Shown += delegate {
            if (verify) return;
            try { device = Device.Load(credential); }
            catch
            {
                status.Text = "Saved pairing is unreadable. Paste a new code to replace it.";
                return;
            }
            if (device == null) status.Text = "Not paired. Paste a pairing code to get started.";
            else if (device.disconnectPending) { disconnecting = true; StartDisconnect(); }
            else if (device.slug == null) StartWorker("pair", device, device.pairingCode);
            else StartWorker("run", device, null);
        };
    }

    private void ApplyClipboardText(string value) { code.Text = value.Trim(); }
    internal bool VerifyControls()
    {
        ApplyClipboardText("  AQIDBAUGBwgJCgsMDQ4PEA  ");
        return code.Text == "AQIDBAUGBwgJCgsMDQ4PEA" && connect.Enabled;
    }

    private void ShowSetup() { Show(); WindowState = FormWindowState.Normal; Activate(); }
    private void RefreshControls()
    {
        code.Enabled = worker == null && device == null;
        paste.Enabled = code.Enabled;
        bool pairingPending = device != null && device.slug == null && !device.disconnectPending;
        connect.Text = pairingPending ? "Retry connection" : "Connect Account";
        connect.Enabled = !quitting && (pairingPending && worker == null ||
            code.Enabled && Regex.IsMatch(code.Text.Trim(), @"\A[A-Za-z0-9_-]{22}\z"));
        disconnect.Enabled = device != null && !device.disconnectPending && !disconnecting && !quitting;
        shop.Text = device == null || device.slug == null ? "No shop paired" : "Shop: " + device.name;
    }

    private void StartWorker(string action, Device identity, string ticket)
    {
        workerAction = action;
        string app = AppDomain.CurrentDomain.BaseDirectory;
        var start = new ProcessStartInfo(Path.Combine(app, "node.exe"), @"backend\scripts\windows-helper\worker.js") {
            WorkingDirectory = app, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
        };
        foreach (string key in new[] { "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED" })
            start.EnvironmentVariables.Remove(key);
        var child = new Process { StartInfo = start };
        worker = child;
        status.Text = action == "disconnect" ? "Disconnecting account…" :
            action == "run" ? "Reconnecting to PrintSafe…" : "Connecting to PrintSafe…";
        RefreshControls();
        child.ErrorDataReceived += delegate { };
        child.OutputDataReceived += (sender,e) => { if (e.Data != null) OnUi(delegate {
            if (worker == child) Receive(e.Data, identity);
        }); };
        child.Exited += delegate {
            // Drain the last status before processing the exit. This callback is off the UI thread.
            child.WaitForExit();
            OnUi(delegate { if (worker == child) WorkerExited(); });
        };
        bool started = false;
        try
        {
            child.Start();
            started = true;
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();
            Write(child, new JavaScriptSerializer().Serialize(new { action, token = identity.token, code = ticket, slug = identity.slug }));
        }
        catch
        {
            if (started) CloseWorkerInput(child);
            else
            {
                worker = null;
                child.Dispose();
                disconnecting = false;
            }
            status.Text = "Could not start the helper. Reinstall PrintSafe Helper.";
            RefreshControls();
        }
        finally
        {
            // A short-lived child can exit before its redirected readers start.
            // Register exit notifications only after the readers are attached.
            if (started) child.EnableRaisingEvents = true;
        }
    }

    private static void Write(Process process, string line)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(line + "\n");
        try
        {
            process.StandardInput.BaseStream.Write(bytes, 0, bytes.Length);
            process.StandardInput.BaseStream.Flush();
        }
        finally { Array.Clear(bytes, 0, bytes.Length); }
    }
    private void OnUi(Action action)
    {
        if (!IsDisposed) try { BeginInvoke(action); } catch (InvalidOperationException) { }
    }
    private void Receive(string line, Device identity)
    {
        WorkerMessage message;
        try { message = new JavaScriptSerializer().Deserialize<WorkerMessage>(line); }
        catch (ArgumentException) { return; }
        if (message == null) return;
        if (!disconnecting || workerAction == "disconnect" || message.state == "revoked") status.Text = message.message;
        if (message.printers != null && !disconnecting)
        {
            printers.Items.Clear();
            printers.Items.AddRange(message.printers);
        }
        if (message.state == "paired")
        {
            var paired = new Device { token = identity.token, slug = message.slug, name = message.name,
                disconnectPending = identity.disconnectPending };
            try { Device.Save(credential, paired); device = paired; }
            catch { status.Text = "Pairing could not be saved. Check Windows permissions, then retry the connection."; }
        }
        else if (message.state == "revoked")
        {
            device = null;
            printers.Items.Clear();
            try { File.Delete(credential); }
            catch { status.Text = "Disconnected. Windows could not remove the encrypted local file."; }
        }
        else if (message.state == "warning" && tray != null) tray.ShowBalloonTip(8000, Text, message.message, ToolTipIcon.Warning);
        RefreshControls();
    }
    private void RequestStop()
    {
        var child = worker;
        if (child == null) return;
        try { if (!child.HasExited) Write(child, "stop"); }
        catch (InvalidOperationException) { }
        catch (IOException) { }
        finally { CloseWorkerInput(child); }
    }
    private static void CloseWorkerInput(Process child)
    {
        // EOF also stops the worker if writing the stop line failed. The worker
        // drains any in-progress submission before returning from its main action.
        try { child.StandardInput.BaseStream.Dispose(); }
        catch (InvalidOperationException) { }
        catch (IOException) { }
    }
    private void StartDisconnect()
    {
        if (device == null) { disconnecting = false; RefreshControls(); return; }
        StartWorker("disconnect", device, device.pairingCode);
    }
    private void WorkerExited()
    {
        CloseWorkerInput(worker);
        worker.Dispose();
        worker = null;
        if (quitting) { Close(); return; }
        if (disconnecting && workerAction != "disconnect") { StartDisconnect(); return; }
        if (workerAction == "pair" && device != null && device.slug != null) { StartWorker("run", device, null); return; }
        if (workerAction == "run" && device != null)
        {
            printers.Items.Clear();
            status.Text = "Helper stopped. Quit and open PrintSafe Helper again.";
        }
        if (workerAction == "disconnect" && device != null)
        {
            status.Text = "Disconnect pending. Reopen the helper to retry server revocation.";
        }
        disconnecting = false;
        RefreshControls();
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            if (worker != null) RequestStop();
            if (activation != null) activation.Dispose();
            if (tray != null) tray.Dispose();
        }
        base.Dispose(disposing);
    }
}
