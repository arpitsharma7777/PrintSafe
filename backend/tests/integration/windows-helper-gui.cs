using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class WindowsHelperGuiCheck
{
    private const string Route = "/api/windows-print-helper";
    private static readonly JavaScriptSerializer json = new JavaScriptSerializer();

    [STAThread]
    private static int Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var config = json.Deserialize<Dictionary<string, string>>(Console.ReadLine());
        string credential = Path.Combine(Directory.GetCurrentDirectory(), "gui-fixture-device.dat");
        int result = 1;
        using (var activation = new EventWaitHandle(false, EventResetMode.AutoReset))
        using (var form = new Setup(activation, false, credential))
        using (var http = new HttpClient(new HttpClientHandler { UseProxy = false }) {
            BaseAddress = new Uri(config["base"]), Timeout = TimeSpan.FromSeconds(4)
        })
        {
            form.Shown += async delegate {
                IDataObject clipboard = null;
                bool clipboardSaved = false;
                try
                {
                    clipboard = Clipboard.GetDataObject();
                    clipboardSaved = true;
                    await Verify(form, http, config, credential);
                    result = 0;
                }
                catch (Exception error) { Console.WriteLine("GUI check failed: " + error.GetType().Name + ": " + error.Message); }
                finally
                {
                    if (clipboardSaved)
                    {
                        try { if (clipboard == null) Clipboard.Clear(); else Clipboard.SetDataObject(clipboard, true); }
                        catch { Console.WriteLine("GUI check could not restore the clipboard."); result = 1; }
                    }
                    Application.Exit();
                }
            };
            Application.Run(form);
        }
        return result;
    }

    private static T Field<T>(Setup form, string name)
    {
        return (T)typeof(Setup).GetField(name, BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
    }

    private static void Check(bool result, string message)
    {
        if (!result) throw new InvalidOperationException(message);
    }

    private static async Task Until(Func<Task<bool>> ready, string label)
    {
        var timer = Stopwatch.StartNew();
        while (timer.Elapsed < TimeSpan.FromSeconds(18))
        {
            if (await ready()) return;
            await Task.Delay(150);
        }
        throw new TimeoutException(label);
    }

    private static async Task<Dictionary<string, object>> Request(HttpClient http, HttpMethod method, string path, string token, int expected)
    {
        using (var request = new HttpRequestMessage(method, Route + path))
        {
            request.Headers.Authorization = AuthenticationHeaderValue.Parse(token);
            if (method == HttpMethod.Post) request.Content = new StringContent("{}", Encoding.UTF8, "application/json");
            using (var response = await http.SendAsync(request))
            {
                Check((int)response.StatusCode == expected, "Website API status " + (int)response.StatusCode);
                if (expected == 204) return null;
                var body = json.Deserialize<Dictionary<string, object>>(await response.Content.ReadAsStringAsync());
                return (Dictionary<string, object>)body["data"];
            }
        }
    }

    private static async Task Verify(Setup form, HttpClient http, Dictionary<string, string> config, string credential)
    {
        var code = Field<TextBox>(form, "code");
        var paste = Field<Button>(form, "paste");
        var connect = Field<Button>(form, "connect");
        var disconnect = Field<Button>(form, "disconnect");
        var shop = Field<Label>(form, "shop");
        var status = Field<Label>(form, "status");
        for (int i = 0; i < 5; i++)
        {
            string account = i % 2 == 0 ? "A" : "B";
            string token = config[account];
            string expected = config[account + "Name"];
            int cycle = i + 1;
            Check(code.Enabled && paste.Enabled && !connect.Enabled, "Pairing controls were not reset before cycle " + cycle);
            var ticket = await Request(http, HttpMethod.Post, "/pairing-code", token, 201);
            string pairingCode = (string)ticket["code"];
            if (i % 2 == 0)
            {
                Clipboard.SetText(" " + pairingCode + " ");
                paste.PerformClick();
                Check(code.Text == pairingCode, "Paste button did not populate the live field");
            }
            else
            {
                code.Focus();
                foreach (char character in pairingCode) code.AppendText(character.ToString());
            }
            Check(connect.Enabled, "Valid code did not enable Connect Account");
            connect.PerformClick();
            await Until(async () => shop.Text == "Shop: " + expected && status.Text.StartsWith("Connected.") &&
                (bool)(await Request(http, HttpMethod.Get, "", token, 200))["online"], "Cycle " + cycle + " did not connect");
            Check(!(bool)(await Request(http, HttpMethod.Get, "", config[account == "A" ? "B" : "A"], 200))["paired"],
                "The other shop retained a binding");
            int pid = Field<Process>(form, "worker").Id;
            using (var worker = Process.GetProcessById(pid))
            {
                Check(worker.Handle != IntPtr.Zero, "Could not retain the worker process handle");
                if (i % 2 == 0) disconnect.PerformClick();
                else await Request(http, HttpMethod.Delete, "/pair", token, 204);
                await Until(() => Task.FromResult(worker.HasExited && code.Enabled && paste.Enabled &&
                    !disconnect.Enabled && shop.Text == "No shop paired" && !File.Exists(credential)),
                    "Cycle " + cycle + " did not exit its worker and clear pairing");
                Check(worker.ExitCode == 0, "Polling worker did not exit normally");
            }
            var after = await Request(http, HttpMethod.Get, "", token, 200);
            Check(!(bool)after["paired"] && !(bool)after["online"], "Website retained a connected state");
            code.Text = "AQIDBAUGBwgJCgsMDQ4PEA";
            Check(connect.Enabled, "Connect Account did not re-enable on new input");
            code.Clear();
            Console.WriteLine("GUI cycle " + cycle + " " + account + ": " + (i % 2 == 0 ? "helper" : "website") +
                " disconnect, worker exit 0, controls reset, website offline");
        }
    }
}
