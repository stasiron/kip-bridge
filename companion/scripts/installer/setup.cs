using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

/// <summary>
/// KIP-Bridge-Setup.exe: one-file installer. Per-user install into
/// %LOCALAPPDATA%\Programs\KIP-Bridge, shortcuts, uninstall entry, and one
/// elevated step (--system) that runs kip-net.ps1 -Action Install.
/// Embedded resources: KIP-Bridge-windows.zip, kip-net.ps1, uninstall.ps1.
/// Switches: --quiet --dir &lt;folder&gt; --no-system --no-shortcuts (--system &lt;folder&gt; is internal).
/// </summary>
static class Setup
{
    const string AppName = "KIP Bridge";
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\KIP-Bridge";
    const int ErrorCancelled = 1223;

    static bool quiet;
    static bool noSystem;
    static bool noShortcuts;
    static string installDir;
    static string systemDir;

    static Form form;
    static Label statusLabel;
    static ProgressBar bar;
    static Button installButton;
    static Button closeButton;
    static CheckBox launchBox;

    [STAThread]
    static int Main(string[] args)
    {
        installDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\KIP-Bridge");
        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--quiet": quiet = true; break;
                case "--no-system": noSystem = true; break;
                case "--no-shortcuts": noShortcuts = true; break;
                case "--dir": if (i + 1 < args.Length) installDir = Path.GetFullPath(args[++i]); break;
                case "--system": if (i + 1 < args.Length) systemDir = Path.GetFullPath(args[++i]); break;
            }
        }

        if (systemDir != null) return RunSystemStep(systemDir);

        if (quiet)
        {
            try
            {
                Install(delegate { }, delegate { });
                return 0;
            }
            catch (Exception ex)
            {
                try { File.WriteAllText(Path.Combine(Path.GetTempPath(), "KIP-Bridge-Setup.log"), ex.ToString()); } catch { }
                return 1;
            }
        }

        Application.EnableVisualStyles();
        BuildForm();
        Application.Run(form);
        return Environment.ExitCode;
    }

    // ----- UI -----

    static void BuildForm()
    {
        form = new Form
        {
            Text = "Instalator KIP Bridge",
            ClientSize = new Size(440, 230),
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false,
            StartPosition = FormStartPosition.CenterScreen,
            Font = new Font("Segoe UI", 10f),
        };
        var title = new Label
        {
            Text = AppName,
            Font = new Font("Segoe UI", 18f, FontStyle.Bold),
            Location = new Point(20, 16),
            AutoSize = true,
        };
        var info = new Label
        {
            Text = "Zainstaluję most do gry Knowledge Is Power. Potrzebna będzie zgoda administratora, aby mogło grać kilka telefonów naraz.",
            Location = new Point(22, 60),
            Size = new Size(396, 52),
        };
        bar = new ProgressBar { Location = new Point(22, 122), Size = new Size(396, 18), Style = ProgressBarStyle.Continuous, Maximum = 100 };
        statusLabel = new Label { Text = "", Location = new Point(22, 146), Size = new Size(396, 40) };
        launchBox = new CheckBox { Text = "Uruchom teraz", Checked = true, Visible = false, Location = new Point(22, 192), AutoSize = true };
        installButton = new Button { Text = "Zainstaluj", Location = new Point(228, 186), Size = new Size(96, 32) };
        closeButton = new Button { Text = "Zamknij", Location = new Point(330, 186), Size = new Size(88, 32) };
        installButton.Click += delegate { StartInstall(); };
        closeButton.Click += delegate { form.Close(); };
        form.Controls.AddRange(new Control[] { title, info, bar, statusLabel, launchBox, installButton, closeButton });
        form.AcceptButton = installButton;
        form.FormClosing += delegate
        {
            if (launchBox.Visible && launchBox.Checked) LaunchApp();
        };
    }

    static void SetStatus(string text)
    {
        if (form == null) return;
        form.BeginInvoke((MethodInvoker)delegate { statusLabel.Text = text; });
    }

    static void SetProgress(int percent)
    {
        if (form == null) return;
        form.BeginInvoke((MethodInvoker)delegate { bar.Value = Math.Max(0, Math.Min(100, percent)); });
    }

    static void StartInstall()
    {
        installButton.Enabled = false;
        closeButton.Enabled = false;
        var worker = new Thread(delegate()
        {
            string final;
            bool ok = true;
            try
            {
                final = Install(SetStatus, SetProgress);
            }
            catch (Exception ex)
            {
                ok = false;
                final = "Nie udało się zainstalować: " + ex.Message;
                Environment.ExitCode = 1;
            }
            form.BeginInvoke((MethodInvoker)delegate
            {
                statusLabel.Text = final;
                closeButton.Enabled = true;
                if (ok)
                {
                    bar.Value = 100;
                    launchBox.Visible = true;
                    closeButton.Text = "Gotowe";
                }
                else
                {
                    installButton.Enabled = true;
                }
            });
        });
        worker.IsBackground = true;
        worker.Start();
    }

    static void LaunchApp()
    {
        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = Path.Combine(installDir, "KIP-Bridge.exe"),
                WorkingDirectory = installDir,
                UseShellExecute = true,
            });
        }
        catch { /* the shortcut still works */ }
    }

    // ----- install steps -----

    // Returns the final message for the UI.
    static string Install(Action<string> status, Action<int> progress)
    {
        status("Zamykam działający most…");
        progress(5);
        StopRunning(installDir);

        status("Kopiuję pliki…");
        progress(15);
        Directory.CreateDirectory(installDir);
        string oldWeb = Path.Combine(installDir, "web");
        if (Directory.Exists(oldWeb)) Directory.Delete(oldWeb, true);
        string backup = Path.Combine(installDir, ".kip-update-backup");
        if (Directory.Exists(backup)) Directory.Delete(backup, true);
        ExtractZip(installDir);
        WriteResource("kip-net.ps1", Path.Combine(installDir, "kip-net.ps1"));
        WriteResource("uninstall.ps1", Path.Combine(installDir, "uninstall.ps1"));
        if (!File.Exists(Path.Combine(installDir, "bridge.cjs")))
            throw new InvalidOperationException("w paczce brakuje bridge.cjs");
        progress(60);

        if (!noShortcuts)
        {
            status("Tworzę skróty…");
            CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName + ".lnk"));
            CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppName + ".lnk"));
            WriteUninstallEntry();
        }
        progress(75);

        string message = "Gotowe. Skrót „KIP Bridge” jest na Pulpicie i w Menu Start.";
        if (!noSystem)
        {
            status("Konfiguruję sieć i zaporę (zgódź się na okno administratora)…");
            string problem = RunElevatedSystemStep();
            if (problem != null) message = problem;
        }
        progress(100);
        return message;
    }

    static void StopRunning(string dir)
    {
        string prefix = dir.TrimEnd('\\') + "\\";
        foreach (string name in new[] { "KIP-Bridge", "node" })
        {
            foreach (Process p in Process.GetProcessesByName(name))
            {
                try
                {
                    string path = p.MainModule.FileName;
                    if (!path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
                    if (name == "KIP-Bridge" && p.CloseMainWindow()) p.WaitForExit(3000);
                    if (!p.HasExited) p.Kill();
                    p.WaitForExit(3000);
                }
                catch { /* other user's process or already gone */ }
                finally { p.Dispose(); }
            }
        }
    }

    static Stream OpenResource(string name)
    {
        Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if (s == null) throw new InvalidOperationException("brak zasobu " + name);
        return s;
    }

    static void WriteResource(string name, string target)
    {
        using (Stream s = OpenResource(name))
        using (FileStream f = File.Create(target))
            s.CopyTo(f);
    }

    static void ExtractZip(string dir)
    {
        string root = dir.TrimEnd('\\') + "\\";
        using (Stream s = OpenResource("KIP-Bridge-windows.zip"))
        using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
        {
            foreach (ZipArchiveEntry entry in zip.Entries)
            {
                string rel = entry.FullName.Replace('\\', '/');
                if (rel.StartsWith("KIP-Bridge/")) rel = rel.Substring("KIP-Bridge/".Length);
                if (rel.Length == 0) continue;
                string target = Path.GetFullPath(Path.Combine(dir, rel.Replace('/', '\\')));
                if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("niebezpieczna ścieżka w paczce: " + entry.FullName);
                if (rel.EndsWith("/"))
                {
                    Directory.CreateDirectory(target);
                    continue;
                }
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                entry.ExtractToFile(target, true);
            }
        }
    }

    static void CreateShortcut(string lnk)
    {
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        object shell = Activator.CreateInstance(shellType);
        object link = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
        Type linkType = link.GetType();
        string exe = Path.Combine(installDir, "KIP-Bridge.exe");
        linkType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, link, new object[] { exe });
        linkType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, link, new object[] { installDir });
        linkType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, link, new object[] { exe + ",0" });
        linkType.InvokeMember("Description", BindingFlags.SetProperty, null, link, new object[] { "Most do gry Knowledge Is Power" });
        linkType.InvokeMember("Save", BindingFlags.InvokeMethod, null, link, null);
    }

    static void WriteUninstallEntry()
    {
        string version = "";
        try { version = File.ReadAllText(Path.Combine(installDir, "VERSION.txt")).Trim(); } catch { }
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            key.SetValue("DisplayName", AppName);
            key.SetValue("DisplayVersion", version);
            key.SetValue("Publisher", "Reverse of Power");
            key.SetValue("InstallLocation", installDir);
            key.SetValue("DisplayIcon", Path.Combine(installDir, "KIP-Bridge.exe"));
            key.SetValue("UninstallString",
                "powershell -NoProfile -ExecutionPolicy Bypass -File \"" + Path.Combine(installDir, "uninstall.ps1") + "\"");
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
    }

    // Returns null on success, otherwise the message to show.
    static string RunElevatedSystemStep()
    {
        const string noAdmin = "Bez uprawnień administratora zagra tylko jeden telefon. Uruchom instalator ponownie, aby grać na kilku.";
        try
        {
            var start = new ProcessStartInfo
            {
                FileName = Assembly.GetExecutingAssembly().Location,
                Arguments = "--system \"" + installDir.TrimEnd('\\') + "\"",
                Verb = "runas",
                UseShellExecute = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            };
            using (Process p = Process.Start(start))
            {
                p.WaitForExit();
                if (p.ExitCode != 0)
                    return "Zainstalowano, ale konfiguracja sieci się nie powiodła (kod " + p.ExitCode + "). Zagra tylko jeden telefon.";
            }
            return null;
        }
        catch (System.ComponentModel.Win32Exception ex)
        {
            if (ex.NativeErrorCode == ErrorCancelled) return noAdmin;
            return noAdmin + " (" + ex.Message + ")";
        }
    }

    // Elevated half: runs kip-net.ps1 -Action Install from an admin-only temp folder.
    static int RunSystemStep(string dir)
    {
        string tmp = null;
        try
        {
            // Created with an admin-only ACL so the unelevated user cannot swap the script.
            var security = new DirectorySecurity();
            security.SetAccessRuleProtection(true, false);
            foreach (WellKnownSidType sid in new[] { WellKnownSidType.BuiltinAdministratorsSid, WellKnownSidType.LocalSystemSid })
            {
                security.AddAccessRule(new FileSystemAccessRule(
                    new SecurityIdentifier(sid, null), FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None, AccessControlType.Allow));
            }
            tmp = Path.Combine(Environment.GetEnvironmentVariable("SystemRoot"), "Temp", "kip-setup-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tmp, security);
            string script = Path.Combine(tmp, "kip-net.ps1");
            WriteResource("kip-net.ps1", script);

            var start = new ProcessStartInfo
            {
                FileName = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"),
                Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" -Action Install -AppDir \"" + dir + "\"",
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            using (Process p = Process.Start(start))
            {
                p.WaitForExit();
                return p.ExitCode;
            }
        }
        catch
        {
            return 1;
        }
        finally
        {
            try { if (tmp != null) Directory.Delete(tmp, true); } catch { }
        }
    }
}
