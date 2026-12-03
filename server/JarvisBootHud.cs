using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Media;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace JarvisBootHud
{
    [StructLayout(LayoutKind.Sequential)]
    public struct MARGINS
    {
        public int Left;
        public int Right;
        public int Top;
        public int Bottom;
    }

    public class TransparentBootForm : Form
    {
        [DllImport("dwmapi.dll")]
        private static extern int DwmExtendFrameIntoClientArea(IntPtr hWnd, ref MARGINS pMarInset);

        private readonly WebView2 _webView;
        private readonly SoundPlayer _player;
        private readonly string _baseDir;
        private bool _audioStarted = false;
        private bool _closing = false;

        public TransparentBootForm(string baseDir)
        {
            _baseDir = baseDir;
            SetStyle(ControlStyles.SupportsTransparentBackColor | ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint, true);
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = Screen.PrimaryScreen.Bounds;
            TopMost = true;
            ShowInTaskbar = false;
            BackColor = Color.Black;

            string wavPath = Path.Combine(baseDir, "public", "jarvis_boot_mix.wav");
            if (File.Exists(wavPath))
            {
                try
                {
                    _player = new SoundPlayer(wavPath);
                    _player.LoadAsync();
                }
                catch { }
            }

            _webView = new WebView2();
            _webView.Dock = DockStyle.Fill;
            _webView.DefaultBackgroundColor = Color.Transparent;
            _webView.Visible = false;
            Controls.Add(_webView);

            Shown += OnFormShown;
            KeyPreview = true;
            KeyDown += delegate(object s, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Escape)
                {
                    CloseHud();
                }
            };
        }

        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                MARGINS m = new MARGINS();
                m.Left = -1;
                m.Right = -1;
                m.Top = -1;
                m.Bottom = -1;
                DwmExtendFrameIntoClientArea(this.Handle, ref m);
            }
            catch { }
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            e.Graphics.Clear(Color.Transparent);
        }

        private async void OnFormShown(object sender, EventArgs e)
        {
            try
            {
                string userDataDir = Path.Combine(_baseDir, "hud_wv2_profile");
                CoreWebView2EnvironmentOptions opts = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userDataDir, opts);
                await _webView.EnsureCoreWebView2Async(env);

                _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                _webView.CoreWebView2.Settings.AreDevToolsEnabled = false;
                _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;

                string publicDir = Path.Combine(_baseDir, "public");
                _webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                    "jarvis.local",
                    publicDir,
                    CoreWebView2HostResourceAccessKind.Allow
                );

                _webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
                _webView.CoreWebView2.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs args)
                {
                    _webView.Visible = true;
                    if (!_audioStarted)
                    {
                        _audioStarted = true;
                        if (_player != null) { try { _player.Play(); } catch { } }
                    }
                };
                _webView.Source = new Uri("https://jarvis.local/boot_hud.html?mode=desktop");

                // Safety watchdog timeout (14s) so overlay can never hang
                System.Windows.Forms.Timer guard = new System.Windows.Forms.Timer();
                guard.Interval = 14000;
                guard.Tick += delegate(object gs, EventArgs ge)
                {
                    guard.Stop();
                    CloseHud();
                };
                guard.Start();
            }
            catch
            {
                CloseHud();
            }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                string msg = e.TryGetWebMessageAsString();
                if (msg == "start_audio")
                {
                    _webView.Visible = true;
                    if (!_audioStarted)
                    {
                        _audioStarted = true;
                        if (_player != null) { try { _player.Play(); } catch { } }
                    }
                }
                else if (msg == "open_app")
                {
                    LaunchJarvisDesktopApp();
                    CloseHud();
                }
                else if (msg == "close")
                {
                    CloseHud();
                }
            }
            catch { }
        }

        private void LaunchJarvisDesktopApp()
        {
            try
            {
                string edge = @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe";
                if (!File.Exists(edge)) edge = @"C:\Program Files\Microsoft\Edge\Application\msedge.exe";
                if (File.Exists(edge))
                {
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = edge;
                    psi.Arguments = "--user-data-dir=\"D:\\JarvisHub\\pc_app_profile\" --app=\"http://127.0.0.1:8787\"";
                    Process.Start(psi);
                }
                else
                {
                    Process.Start("http://127.0.0.1:8787");
                }
            }
            catch { }
        }

        private void CloseHud()
        {
            if (_closing) return;
            _closing = true;
            if (_player != null) { try { _player.Stop(); } catch { } }
            try { this.Close(); } catch { }
            try { Application.ExitThread(); } catch { }
        }
    }

    public static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        public static void Main()
        {
            bool createdNew = false;
            Mutex mutex = new Mutex(true, "Local\\JarvisBootHudActive", out createdNew);
            if (!createdNew) return;

            try { SetProcessDPIAware(); } catch { }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            TransparentBootForm form = new TransparentBootForm(AppDomain.CurrentDomain.BaseDirectory);
            Application.Run(form);
            GC.KeepAlive(mutex);
        }
    }
}
