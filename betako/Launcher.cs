using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Windows.Forms;

class Launcher
{
    static int FreePort(int start)
    {
        for (int p = start; p < start + 40; p++)
        {
            try { var l = new TcpListener(IPAddress.Loopback, p); l.Start(); l.Stop(); return p; }
            catch { }
        }
        return start;
    }

    static bool NodeOk()
    {
        try
        {
            var psi = new ProcessStartInfo("cmd.exe", "/c where node")
            { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
            using (var p = Process.Start(psi)) { p.WaitForExit(); return p.ExitCode == 0; }
        }
        catch { return false; }
    }

    static bool Run(string args, string dir, string browsers)
    {
        var psi = new ProcessStartInfo("cmd.exe", "/c " + args)
        { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = dir };
        if (browsers != null) psi.EnvironmentVariables["PLAYWRIGHT_BROWSERS_PATH"] = browsers;
        using (var p = Process.Start(psi)) { p.WaitForExit(); return p.ExitCode == 0; }
    }

    static void Main()
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        Directory.SetCurrentDirectory(dir);

        if (!NodeOk())
        {
            MessageBox.Show("Este app precisa do Node.js 22+.\n\nVou abrir o site de download; instale e abra o Betako.exe de novo.",
                "Node.js necessario", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            try { Process.Start("https://nodejs.org"); } catch { }
            return;
        }

        string browsers = Path.Combine(dir, "browsers");

        if (!Directory.Exists(Path.Combine(dir, "node_modules")))
        {
            var r = MessageBox.Show("Primeira execucao: instalar dependencias agora? (precisa de internet)",
                "Configuracao", MessageBoxButtons.OKCancel, MessageBoxIcon.Information);
            if (r != DialogResult.OK) return;
            if (!Run("npm install --omit=dev --no-audit --no-fund", dir, null))
            {
                MessageBox.Show("Falha ao instalar dependencias (npm).", "Erro", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
        }

        int port = FreePort(8787);
        var psi = new ProcessStartInfo("node", "server.mjs")
        { UseShellExecute = false, WorkingDirectory = dir };
        psi.EnvironmentVariables["BETA_UI_HOST"] = "127.0.0.1";
        psi.EnvironmentVariables["BETA_UI_PORT"] = port.ToString();
        psi.EnvironmentVariables["PLAYWRIGHT_BROWSERS_PATH"] = browsers;
        string csv = null;
        try
        {
            var cands = new System.Collections.Generic.List<string>();
            foreach (var f in Directory.GetFiles(dir))
            {
                var n = Path.GetFileName(f).ToLowerInvariant();
                if (n.StartsWith("contas") && (n.EndsWith(".xlsx") || n.EndsWith(".xls") || n.EndsWith(".csv")))
                    cands.Add(f);
            }
            cands.Sort((a, b) => File.GetLastWriteTimeUtc(b).CompareTo(File.GetLastWriteTimeUtc(a)));
            if (cands.Count > 0) csv = cands[0];
        }
        catch { }
        if (csv != null) psi.EnvironmentVariables["AUGE_CSV"] = csv;

        var proc = Process.Start(psi);

        string url = "http://127.0.0.1:" + port + "/";
        for (int i = 0; i < 60; i++)
        {
            Thread.Sleep(500);
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url + "api/stats");
                req.Timeout = 1500;
                using (var resp = (HttpWebResponse)req.GetResponse()) { break; }
            }
            catch { }
        }
        try { Process.Start(url); } catch { }
        proc.WaitForExit();
    }
}
