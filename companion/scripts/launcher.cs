using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

/// <summary>
/// Double-click host for the packaged bridge. Starts the bundled Node process,
/// opens the loopback host page, and kills the whole tree on Stop or close.
/// </summary>
static class Native
{
    public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetInformationJobObject(
        IntPtr hJob,
        int JobObjectInfoClass,
        ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo,
        uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);
}

sealed class MainForm : Form
{
    public const string MutexName = "Local\\KIP-Browser-Bridge-Host";
    const string HostUrl = "http://127.0.0.1:8787/host";
    const string StatusUrl = "http://127.0.0.1:8787/api/status";

    readonly Label statusLabel;
    readonly Label playersLabel;
    readonly TextBox logBox;
    readonly Panel logHost;
    readonly CheckBox detailsBox;
    readonly Button qrButton;
    readonly Button powerButton;
    readonly Button logsButton;
    readonly System.Windows.Forms.Timer statusTimer;
    readonly string dir;
    readonly string nodePath;
    readonly string scriptPath;
    readonly string logDir;

    Process child;
    IntPtr job = IntPtr.Zero;
    string joinCode = "";
    bool openingBrowser;
    bool polling;

    public MainForm()
    {
        dir = AppDomain.CurrentDomain.BaseDirectory;
        nodePath = Path.Combine(dir, "node.exe");
        scriptPath = Path.Combine(dir, "bridge.cjs");
        logDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KIP-Bridge", "logs");

        Text = "Knowledge Is Power";
        Width = 460;
        Height = 300;
        MinimumSize = new Size(420, 280);
        StartPosition = FormStartPosition.CenterScreen;
        Font = new Font("Segoe UI", 11f);
        BackColor = Color.FromArgb(7, 20, 31);
        ForeColor = Color.FromArgb(231, 246, 248);
        FormClosing += OnFormClosing;

        var title = new Label
        {
            Text = "Knowledge Is Power",
            AutoSize = false,
            Dock = DockStyle.Top,
            Height = 44,
            Font = new Font("Segoe UI", 18f, FontStyle.Bold),
            Padding = new Padding(16, 12, 16, 0),
        };

        statusLabel = new Label
        {
            Text = "Uruchamianie…",
            AutoSize = false,
            Dock = DockStyle.Top,
            Height = 32,
            Font = new Font("Segoe UI", 13f),
            Padding = new Padding(16, 6, 16, 0),
        };

        playersLabel = new Label
        {
            Text = "",
            AutoSize = false,
            Dock = DockStyle.Top,
            Height = 30,
            ForeColor = Color.FromArgb(150, 210, 220),
            Padding = new Padding(16, 4, 16, 0),
        };

        var buttonRow = new FlowLayoutPanel
        {
            Dock = DockStyle.Top,
            Height = 58,
            Padding = new Padding(12, 10, 12, 6),
            FlowDirection = FlowDirection.LeftToRight,
            WrapContents = false,
        };

        qrButton = MakeButton("Pokaż kod QR", Color.FromArgb(16, 110, 80), 150);
        powerButton = MakeButton("Wyłącz", Color.FromArgb(120, 40, 40), 110);
        logsButton = MakeButton("Logi", Color.FromArgb(30, 60, 85), 90);
        qrButton.Enabled = false;
        qrButton.Click += (_, __) => OpenHostPage();
        powerButton.Click += (_, __) =>
        {
            if (child != null && !child.HasExited) StopBridge("Most wyłączony.");
            else StartBridge();
        };
        logsButton.Click += (_, __) => OpenLogFolder();
        buttonRow.Controls.Add(qrButton);
        buttonRow.Controls.Add(powerButton);
        buttonRow.Controls.Add(logsButton);

        detailsBox = new CheckBox
        {
            Text = "Pokaż szczegóły (dla naprawiania błędów)",
            Dock = DockStyle.Top,
            Height = 30,
            Padding = new Padding(16, 0, 16, 0),
            ForeColor = Color.FromArgb(150, 180, 190),
        };
        detailsBox.CheckedChanged += (_, __) => ToggleDetails();

        logBox = new TextBox
        {
            Multiline = true,
            ReadOnly = true,
            ScrollBars = ScrollBars.Vertical,
            Dock = DockStyle.Fill,
            Font = new Font("Consolas", 9f),
            BackColor = Color.FromArgb(12, 30, 44),
            ForeColor = Color.FromArgb(231, 246, 248),
            BorderStyle = BorderStyle.FixedSingle,
        };

        logHost = new Panel { Dock = DockStyle.Fill, Padding = new Padding(16, 4, 16, 16), Visible = false };
        logHost.Controls.Add(logBox);

        Controls.Add(logHost);
        Controls.Add(detailsBox);
        Controls.Add(buttonRow);
        Controls.Add(playersLabel);
        Controls.Add(statusLabel);
        Controls.Add(title);

        statusTimer = new System.Windows.Forms.Timer { Interval = 2000 };
        statusTimer.Tick += (_, __) => PollStatus();
        statusTimer.Start();

        Shown += (_, __) =>
        {
            if (!FolderLooksComplete())
            {
                statusLabel.Text = "Brakuje plików programu.";
                AppendLog("Brakuje node.exe, bridge.cjs albo web\\index.html. Zainstaluj program ponownie.");
                powerButton.Enabled = false;
                return;
            }
            StartBridge();
        };
    }

    void ToggleDetails()
    {
        logHost.Visible = detailsBox.Checked;
        Height = detailsBox.Checked ? 560 : 300;
    }

    static Button MakeButton(string text, Color back, int width)
    {
        return new Button
        {
            Text = text,
            Width = width,
            Height = 38,
            FlatStyle = FlatStyle.Flat,
            BackColor = back,
            ForeColor = Color.White,
            Margin = new Padding(4, 0, 4, 0),
        };
    }

    bool FolderLooksComplete()
    {
        return File.Exists(nodePath)
            && File.Exists(scriptPath)
            && File.Exists(Path.Combine(dir, "web", "index.html"));
    }

    void StartBridge()
    {
        if (child != null && !child.HasExited) return;
        if (!FolderLooksComplete())
        {
            MessageBox.Show(
                this,
                "Brakuje plików programu. Zainstaluj go ponownie.",
                Text,
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return;
        }

        joinCode = "";
        openingBrowser = false;
        logBox.Clear();
        AppendLog("Uruchamianie mostu…");
        statusLabel.Text = "Uruchamianie…";

        EnsureJob();
        var start = new ProcessStartInfo
        {
            FileName = nodePath,
            Arguments = "\"" + scriptPath + "\"",
            WorkingDirectory = dir,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        start.EnvironmentVariables["KIP_BRIDGE_LAUNCH"] = "1";

        try
        {
            child = new Process { StartInfo = start, EnableRaisingEvents = true };
            child.OutputDataReceived += (_, e) =>
            {
                if (e.Data != null) BeginInvoke(new Action(() => OnBridgeLine(e.Data)));
            };
            child.ErrorDataReceived += (_, e) =>
            {
                if (e.Data != null) BeginInvoke(new Action(() => OnBridgeLine(e.Data)));
            };
            child.Exited += (_, __) =>
            {
                try
                {
                    BeginInvoke(new Action(OnBridgeExited));
                }
                catch (InvalidOperationException)
                {
                    // Form already gone.
                }
            };
            if (!child.Start())
            {
                AppendLog("Nie udało się uruchomić node.exe.");
                statusLabel.Text = "Nie udało się uruchomić.";
                child = null;
                return;
            }
            if (job != IntPtr.Zero && !Native.AssignProcessToJobObject(job, child.Handle))
            {
                AppendLog("Ostrzeżenie: nie przypisano procesu do job object (zamknięcie okna może zostawić node).");
            }
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();
            powerButton.Text = "Wyłącz";
            powerButton.BackColor = Color.FromArgb(120, 40, 40);
        }
        catch (Exception ex)
        {
            AppendLog("Błąd: " + ex.Message);
            statusLabel.Text = "Nie udało się uruchomić.";
            child = null;
        }
    }

    void OnBridgeLine(string line)
    {
        AppendLog(line);
        var match = Regex.Match(line, @"Join code:\s*([A-Z2-9]{8})");
        if (match.Success)
        {
            joinCode = match.Groups[1].Value;
            statusLabel.Text = "Działa — zeskanuj kod QR telefonem";
            qrButton.Enabled = true;
            if (!openingBrowser)
            {
                openingBrowser = true;
                OpenHostPage();
            }
        }
        if (line.IndexOf("already in use", StringComparison.OrdinalIgnoreCase) >= 0
            || line.IndexOf("EADDRINUSE", StringComparison.OrdinalIgnoreCase) >= 0)
        {
            statusLabel.Text = "Most już działa w innym oknie.";
        }
        if (line.StartsWith("[phone]", StringComparison.Ordinal) || line.IndexOf(" error ", StringComparison.Ordinal) >= 0)
        {
            playersLabel.Text = "Ostatni błąd: " + Shorten(line, 70) + "  (szczegóły: Logi)";
        }
    }

    static string Shorten(string text, int max)
    {
        return text.Length <= max ? text : text.Substring(0, max) + "…";
    }

    /// <summary>Shows how many phones are connected, from the bridge's own status page.</summary>
    void PollStatus()
    {
        if (polling || child == null || child.HasExited || string.IsNullOrEmpty(joinCode)) return;
        polling = true;
        ThreadPool.QueueUserWorkItem(_ =>
        {
            string text = null;
            try
            {
                var request = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(StatusUrl);
                request.Timeout = 1500;
                request.Proxy = null;
                using (var response = request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    var body = reader.ReadToEnd();
                    var m = Regex.Match(body, "\"active\"\\s*:\\s*(\\d+)");
                    if (m.Success) text = "Podłączone telefony: " + m.Groups[1].Value;
                }
            }
            catch
            {
                // Status is informative only.
            }
            try
            {
                BeginInvoke(new Action(() =>
                {
                    polling = false;
                    if (text != null && !playersLabel.Text.StartsWith("Ostatni błąd", StringComparison.Ordinal)) playersLabel.Text = text;
                }));
            }
            catch (InvalidOperationException)
            {
                // Form already gone.
            }
        });
    }

    void OnBridgeExited()
    {
        int code = -1;
        try
        {
            if (child != null) code = child.ExitCode;
        }
        catch
        {
            // ignored
        }
        child = null;
        qrButton.Enabled = false;
        powerButton.Text = "Włącz";
        powerButton.BackColor = Color.FromArgb(16, 90, 70);
        playersLabel.Text = "";
        if (string.IsNullOrEmpty(joinCode))
        {
            statusLabel.Text = "Most się zatrzymał (kod " + code + "). Kliknij Logi.";
            detailsBox.Checked = true;
        }
        else
            statusLabel.Text = "Most wyłączony.";
        AppendLog("Proces mostu zakończony.");
    }

    void StopBridge(string status)
    {
        var proc = child;
        child = null;
        if (proc != null)
        {
            try
            {
                if (!proc.HasExited)
                {
                    KillTree(proc.Id);
                    if (!proc.WaitForExit(4000))
                    {
                        try { proc.Kill(); } catch { /* ignore */ }
                        proc.WaitForExit(2000);
                    }
                }
            }
            catch (Exception ex)
            {
                AppendLog("Stop: " + ex.Message);
            }
            try { proc.Dispose(); } catch { /* ignore */ }
        }
        // taskkill /F gives the bridge no chance to drop its extra addresses.
        RunSlotTask("RemoveSlots");
        qrButton.Enabled = false;
        powerButton.Text = "Włącz";
        powerButton.BackColor = Color.FromArgb(16, 90, 70);
        playersLabel.Text = "";
        statusLabel.Text = status;
        AppendLog(status);
    }

    /// <summary>
    /// Runs one of the installer's \KIP-Bridge\* scheduled tasks without a window.
    /// Silently does nothing when the task is missing (zip install, no admin step).
    /// </summary>
    static void RunSlotTask(string name)
    {
        try
        {
            var run = new ProcessStartInfo
            {
                FileName = Path.Combine(Environment.SystemDirectory, "schtasks.exe"),
                Arguments = "/Run /TN \"\\KIP-Bridge\\" + name + "\"",
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            using (var p = Process.Start(run))
            {
                if (p != null) p.WaitForExit(5000);
            }
        }
        catch
        {
            // ignored: no task, no schtasks, nothing to clean up
        }
    }

    static void KillTree(int pid)
    {
        try
        {
            var kill = new ProcessStartInfo
            {
                FileName = "taskkill",
                Arguments = "/T /F /PID " + pid,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            using (var p = Process.Start(kill))
            {
                if (p != null) p.WaitForExit(5000);
            }
        }
        catch
        {
            // ignored
        }
    }

    void OpenHostPage()
    {
        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = HostUrl,
                UseShellExecute = true,
            });
        }
        catch (Exception ex)
        {
            AppendLog("Nie otwarto przeglądarki: " + ex.Message);
            AppendLog("Otwórz ręcznie: " + HostUrl);
        }
    }

    void OpenLogFolder()
    {
        try
        {
            Directory.CreateDirectory(logDir);
            Process.Start(new ProcessStartInfo { FileName = logDir, UseShellExecute = true });
        }
        catch (Exception ex)
        {
            AppendLog("Nie otwarto folderu logów: " + ex.Message);
            AppendLog("Logi są w: " + logDir);
            detailsBox.Checked = true;
        }
    }

    void EnsureJob()
    {
        if (job != IntPtr.Zero) return;
        job = Native.CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return;
        var info = new Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = Native.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!Native.SetInformationJobObject(
            job,
            9,
            ref info,
            (uint)Marshal.SizeOf(typeof(Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
        {
            Native.CloseHandle(job);
            job = IntPtr.Zero;
        }
    }

    void OnFormClosing(object sender, FormClosingEventArgs e)
    {
        statusTimer.Stop();
        StopBridge("Zamykanie…");
        if (job != IntPtr.Zero)
        {
            Native.CloseHandle(job);
            job = IntPtr.Zero;
        }
    }

    void AppendLog(string line)
    {
        if (logBox.TextLength > 20000)
            logBox.Text = logBox.Text.Substring(logBox.TextLength - 12000);
        logBox.AppendText(line + Environment.NewLine);
    }
}

static class Entry
{
    [STAThread]
    static int Main()
    {
        bool createdNew;
        using (var mutex = new Mutex(true, MainForm.MutexName, out createdNew))
        {
            if (!createdNew)
            {
                try
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = "http://127.0.0.1:8787/host",
                        UseShellExecute = true,
                    });
                }
                catch
                {
                    MessageBox.Show(
                        "Most już działa. Otwórz w przeglądarce:\nhttp://127.0.0.1:8787/host",
                        "Knowledge Is Power",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information);
                }
                return 0;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
            GC.KeepAlive(mutex);
            return 0;
        }
    }
}
