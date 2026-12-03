using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Media;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;

namespace JarvisBootHud
{
    public class BootStatusData
    {
        public string OwnerTitle = "보스";
        public string Subtitle = "나만의 AI 비서";
        public string Whisper = "READY";
        public string Hermes = "ONLINE";
        public string ClaudeLabel = "READY";
        public string Nas = "CONNECTED";
        public double MemUsedGb = 12.0;
        public double MemTotalGb = 32.0;
        public long DiskFreeGb = 500;
        public int PendingCalls = 0;
        public int ActiveTodos = 0;
        public int TodayEvents = 0;
        public string HostLine = "JarvisHub · Windows 11 · v2.5";
    }

    public class TelemetryMod
    {
        public string Code;
        public string Name;
        public Func<BootStatusData, string> BadgeFn;
        public Func<BootStatusData, double> RatioFn;
        public Func<BootStatusData, Color> AccentFn;

        public TelemetryMod(string code, string name, Func<BootStatusData, string> badgeFn, Func<BootStatusData, double> ratioFn, Func<BootStatusData, Color> accentFn)
        {
            Code = code;
            Name = name;
            BadgeFn = badgeFn;
            RatioFn = ratioFn;
            AccentFn = accentFn;
        }
    }

    public class HudCanvas : FrameworkElement
    {
        private const double T_LOCK = 2.20;
        private const double T_DOCK_START = 6.85;
        private const double T_DOCK_END = 7.65;
        private const double T_FADE_START = 10.60;
        private const double T_EXIT = 11.45;

        private readonly Stopwatch _sw = new Stopwatch();
        private readonly SoundPlayer _player;
        private readonly float[] _voiceEnv;
        private readonly CultureInfo _koCulture = CultureInfo.GetCultureInfo("ko-KR");
        private readonly Typeface _uiFont = new Typeface(new FontFamily("Malgun Gothic, Segoe UI"), FontStyles.Normal, FontWeights.Normal, FontStretches.Normal);
        private readonly Typeface _uiBold = new Typeface(new FontFamily("Malgun Gothic, Segoe UI"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
        private readonly Typeface _monoFont = new Typeface(new FontFamily("Consolas, Malgun Gothic"), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal);
        private readonly Typeface _monoSmall = new Typeface(new FontFamily("Consolas"), FontStyles.Normal, FontWeights.Normal, FontStretches.Normal);
        private readonly Typeface _chronoFont = new Typeface(new FontFamily("Consolas, Segoe UI Light"), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal);

        private volatile BootStatusData _status;
        private double _timeOffset = 0.0;
        private bool _closingStarted = false;
        private Rect _pillRect = Rect.Empty;
        private readonly TelemetryMod[] _mods;

        // Palette: Electric Cyan, Indigo Plasma, Stark Gold, Emerald Lock
        private static readonly Color ColCyan = Color.FromRgb(56, 189, 248);
        private static readonly Color ColCyanBright = Color.FromRgb(165, 243, 252);
        private static readonly Color ColIndigo = Color.FromRgb(129, 140, 248);
        private static readonly Color ColGold = Color.FromRgb(251, 191, 36);
        private static readonly Color ColEmerald = Color.FromRgb(52, 211, 153);
        private static readonly Color ColSlateText = Color.FromRgb(226, 232, 240);
        private static readonly Color ColMuted = Color.FromRgb(148, 163, 184);

        public HudCanvas(BootStatusData initialStatus, string wavPath, float[] voiceEnv)
        {
            _status = initialStatus;
            _voiceEnv = voiceEnv ?? new float[0];
            _mods = new TelemetryMod[]
            {
                new TelemetryMod(
                    "MOD-01", "GEMINI LIVE · VOICE",
                    delegate(BootStatusData s) { return "ONLINE"; },
                    delegate(BootStatusData s) { return 1.0; },
                    delegate(BootStatusData s) { return ColCyan; }
                ),
                new TelemetryMod(
                    "MOD-02", "WHISPER STT · VISION",
                    delegate(BootStatusData s) { return s.Whisper; },
                    delegate(BootStatusData s) { return 1.0; },
                    delegate(BootStatusData s) { return ColEmerald; }
                ),
                new TelemetryMod(
                    "MOD-03", "HERMES AI ENGINE",
                    delegate(BootStatusData s) { return s.Hermes; },
                    delegate(BootStatusData s) { return 1.0; },
                    delegate(BootStatusData s) { return ColIndigo; }
                ),
                new TelemetryMod(
                    "MOD-04", "CLAUDE PEER MESH",
                    delegate(BootStatusData s) { return s.ClaudeLabel; },
                    delegate(BootStatusData s) { return 0.94; },
                    delegate(BootStatusData s) { return ColCyanBright; }
                ),
                new TelemetryMod(
                    "MOD-05", "NETWORK DRIVE VAULT",
                    delegate(BootStatusData s) { return s.Nas; },
                    delegate(BootStatusData s) { return s.Nas == "CONNECTED" ? 1.0 : 0.45; },
                    delegate(BootStatusData s) { return s.Nas == "CONNECTED" ? ColEmerald : ColGold; }
                ),
                new TelemetryMod(
                    "MOD-06", "HOST MEMORY · DISK",
                    delegate(BootStatusData s) { return string.Format(CultureInfo.InvariantCulture, "{0:0.0}/{1:0.0}G · {2}G", s.MemUsedGb, s.MemTotalGb, s.DiskFreeGb); },
                    delegate(BootStatusData s) { return s.MemTotalGb > 0 ? Clamp01(s.MemUsedGb / s.MemTotalGb) : 0.5; },
                    delegate(BootStatusData s) { return ColGold; }
                )
            };

            if (!string.IsNullOrEmpty(wavPath) && File.Exists(wavPath))
            {
                try
                {
                    _player = new SoundPlayer(wavPath);
                    _player.LoadAsync();
                }
                catch { }
            }

            Loaded += OnLoaded;
            MouseLeftButtonDown += OnMouseDown;
        }

        public void SetLiveStatus(BootStatusData next)
        {
            if (next != null)
            {
                _status = next;
            }
        }

        private double ElapsedSeconds
        {
            get { return _sw.Elapsed.TotalSeconds + _timeOffset; }
        }

        public void SkipOrDismiss()
        {
            double t = ElapsedSeconds;
            if (t < T_DOCK_START)
            {
                _timeOffset += (T_DOCK_START - t);
            }
            else if (t < T_FADE_START)
            {
                _timeOffset += (T_FADE_START - t);
            }
        }

        private void OnLoaded(object sender, RoutedEventArgs e)
        {
            _sw.Start();
            if (_player != null)
            {
                try { _player.Play(); } catch { }
            }
            CompositionTarget.Rendering += OnRenderFrame;
        }

        private void OnMouseDown(object sender, MouseButtonEventArgs e)
        {
            double t = ElapsedSeconds;
            Point pt = e.GetPosition(this);
            if (t >= T_DOCK_END && !_pillRect.IsEmpty && _pillRect.Contains(pt))
            {
                LaunchJarvisDesktopApp();
                FinishAndClose();
                return;
            }
            if (t < T_DOCK_START)
            {
                _timeOffset += (T_DOCK_START - t);
            }
        }

        private void LaunchJarvisDesktopApp()
        {
            try
            {
                string edge = @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe";
                if (!File.Exists(edge))
                {
                    edge = @"C:\Program Files\Microsoft\Edge\Application\msedge.exe";
                }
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

        private void FinishAndClose()
        {
            if (_closingStarted) return;
            _closingStarted = true;
            CompositionTarget.Rendering -= OnRenderFrame;
            if (_player != null)
            {
                try { _player.Stop(); } catch { }
            }
            Application.Current.Shutdown();
        }

        private void OnRenderFrame(object sender, EventArgs e)
        {
            if (ElapsedSeconds >= T_EXIT)
            {
                FinishAndClose();
                return;
            }
            InvalidateVisual();
        }

        private static double Clamp01(double v)
        {
            if (v < 0.0) return 0.0;
            if (v > 1.0) return 1.0;
            return v;
        }

        private static double EaseOutCubic(double t)
        {
            double u = 1.0 - Clamp01(t);
            return 1.0 - u * u * u;
        }

        private static double EaseInOutCubic(double t)
        {
            double x = Clamp01(t);
            if (x < 0.5) return 4.0 * x * x * x;
            double f = -2.0 * x + 2.0;
            return 1.0 - (f * f * f) / 2.0;
        }

        private static byte ScaleAlpha(int baseAlpha, double factor)
        {
            int val = (int)Math.Round(baseAlpha * Clamp01(factor));
            if (val < 0) val = 0;
            if (val > 255) val = 255;
            return (byte)val;
        }

        private static Color WithAlpha(Color c, int baseAlpha, double factor)
        {
            return Color.FromArgb(ScaleAlpha(baseAlpha, factor), c.R, c.G, c.B);
        }

        private float GetEnvelopeAt(double t)
        {
            if (_voiceEnv.Length == 0 || t < 0.0) return 0.0f;
            int idx = (int)Math.Floor(t * 60.0);
            if (idx < 0) idx = 0;
            if (idx >= _voiceEnv.Length) return 0.0f;
            return _voiceEnv[idx];
        }

        private FormattedText MakeText(string text, Typeface tf, double size, Color color, double alphaFactor)
        {
            Brush b = new SolidColorBrush(WithAlpha(color, color.A, alphaFactor));
            b.Freeze();
            double dpi = 1.0;
            try
            {
                dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;
            }
            catch { dpi = 1.0; }
            return new FormattedText(text, _koCulture, FlowDirection.LeftToRight, tf, size, b, dpi);
        }

        private static void DrawChamferRect(DrawingContext dc, Rect r, double cut, Brush fill, Pen border)
        {
            double c = Math.Min(cut, Math.Min(r.Width * 0.35, r.Height * 0.35));
            StreamGeometry sg = new StreamGeometry();
            using (StreamGeometryContext ctx = sg.Open())
            {
                ctx.BeginFigure(new Point(r.Left + c, r.Top), fill != null, true);
                ctx.LineTo(new Point(r.Right - c, r.Top), true, false);
                ctx.LineTo(new Point(r.Right, r.Top + c), true, false);
                ctx.LineTo(new Point(r.Right, r.Bottom - c), true, false);
                ctx.LineTo(new Point(r.Right - c, r.Bottom), true, false);
                ctx.LineTo(new Point(r.Left + c, r.Bottom), true, false);
                ctx.LineTo(new Point(r.Left, r.Bottom - c), true, false);
                ctx.LineTo(new Point(r.Left, r.Top + c), true, false);
            }
            sg.Freeze();
            dc.DrawGeometry(fill, border, sg);
        }

        protected override void OnRender(DrawingContext dc)
        {
            double w = ActualWidth;
            double h = ActualHeight;
            if (w <= 0 || h <= 0) return;

            double t = ElapsedSeconds;
            BootStatusData st = _status;

            double bgFadeIn = EaseOutCubic(t / 0.40);
            double dockProgress = t <= T_DOCK_START ? 0.0 : EaseInOutCubic((t - T_DOCK_START) / (T_DOCK_END - T_DOCK_START));
            double fullAlpha = bgFadeIn * (1.0 - dockProgress);
            double pillAlpha = dockProgress * (t >= T_FADE_START ? (1.0 - Clamp01((t - T_FADE_START) / (T_EXIT - T_FADE_START))) : 1.0);

            // Obsidian tactical visor backdrop + subtle blueprint grid + initial vertical laser scan sweep
            byte backdropAlpha = ScaleAlpha(206, fullAlpha);
            if (backdropAlpha > 0)
            {
                SolidColorBrush dimBrush = new SolidColorBrush(Color.FromArgb(backdropAlpha, 4, 8, 18));
                dimBrush.Freeze();
                dc.DrawRectangle(dimBrush, null, new Rect(0, 0, w, h));

                RadialGradientBrush coreAura = new RadialGradientBrush(
                    Color.FromArgb(ScaleAlpha(76, fullAlpha), 30, 58, 138),
                    Color.FromArgb(0, 4, 8, 18)
                );
                coreAura.GradientOrigin = new Point(0.5, 0.42);
                coreAura.Center = new Point(0.5, 0.42);
                coreAura.RadiusX = 0.48;
                coreAura.RadiusY = 0.48;
                coreAura.Freeze();
                dc.DrawRectangle(coreAura, null, new Rect(0, 0, w, h));

                // Tactical 64px HUD coordinate grid
                Pen gridPen = new Pen(new SolidColorBrush(Color.FromArgb(ScaleAlpha(15, fullAlpha), 56, 189, 248)), 1.0);
                gridPen.Freeze();
                for (double gx = 64.0; gx < w; gx += 64.0)
                {
                    dc.DrawLine(gridPen, new Point(gx, 0), new Point(gx, h));
                }
                for (double gy = 64.0; gy < h; gy += 64.0)
                {
                    dc.DrawLine(gridPen, new Point(0, gy), new Point(w, gy));
                }

                // Vertical laser scan sweep (0.0s .. 1.15s)
                if (t <= 1.15)
                {
                    double scanNorm = EaseInOutCubic(t / 1.15);
                    double scanY = h * scanNorm;
                    double scanAlpha = fullAlpha * Math.Sin(Math.PI * Clamp01(t / 1.15));
                    LinearGradientBrush scanTrail = new LinearGradientBrush(
                        Color.FromArgb(0, 56, 189, 248),
                        Color.FromArgb(ScaleAlpha(55, scanAlpha), 56, 189, 248),
                        new Point(0, 0),
                        new Point(0, 1)
                    );
                    scanTrail.Freeze();
                    double trailTop = Math.Max(0.0, scanY - 70.0);
                    dc.DrawRectangle(scanTrail, null, new Rect(0, trailTop, w, scanY - trailTop));

                    Pen laserPen = new Pen(new SolidColorBrush(Color.FromArgb(ScaleAlpha(210, scanAlpha), 165, 243, 252)), 1.6);
                    laserPen.Freeze();
                    dc.DrawLine(laserPen, new Point(0, scanY), new Point(w, scanY));
                }

                DrawVisorFrame(dc, w, h, t, fullAlpha);
                DrawLeftTelemetryWing(dc, h, t, fullAlpha, st);
                DrawRightMissionWing(dc, w, h, t, fullAlpha, st);
            }

            // Target geometry interpolating from Centerpiece into Bottom-Right Chamfered Tactical Pill
            Rect work = SystemParameters.WorkArea;
            double pillW = 368.0;
            double pillH = 68.0;
            double pillX = Math.Max(16.0, work.Right - pillW - 18.0);
            double pillY = Math.Max(16.0, work.Bottom - pillH - 16.0);
            _pillRect = new Rect(pillX, pillY, pillW, pillH);

            double startCx = w * 0.5;
            double startCy = h * 0.41;
            double startRadius = Math.Min(w, h) * 0.165;
            if (startRadius < 130.0) startRadius = 130.0;
            if (startRadius > 190.0) startRadius = 190.0;

            double endCx = pillX + pillW - 36.0;
            double endCy = pillY + pillH * 0.5;
            double endRadius = 21.0;

            double curCx = startCx + (endCx - startCx) * dockProgress;
            double curCy = startCy + (endCy - startCy) * dockProgress;
            double curRadius = startRadius + (endRadius - startRadius) * dockProgress;
            double coreAlpha = bgFadeIn * (t >= T_FADE_START ? (1.0 - Clamp01((t - T_FADE_START) / (T_EXIT - T_FADE_START))) : 1.0);

            if (pillAlpha > 0.01)
            {
                DrawDockedTacticalPill(dc, _pillRect, pillAlpha, st);
            }

            if (coreAlpha > 0.01)
            {
                DrawGyroHexCore(dc, curCx, curCy, curRadius, t, coreAlpha, dockProgress);
            }

            if (fullAlpha > 0.01)
            {
                DrawCenterCommandplate(dc, startCx, startCy + startRadius + 30.0, t, fullAlpha, st);
            }
        }

        private void DrawVisorFrame(DrawingContext dc, double w, double h, double t, double alpha)
        {
            double m = 32.0;
            double arm = 38.0;
            double a = alpha * EaseOutCubic(t / 0.45);
            Pen cyanBracket = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 185, a)), 1.6);
            cyanBracket.Freeze();
            Pen goldBracket = new Pen(new SolidColorBrush(WithAlpha(ColGold, 220, a)), 2.2);
            goldBracket.Freeze();

            // Top-Left
            dc.DrawLine(cyanBracket, new Point(m, m + arm), new Point(m, m + 8));
            dc.DrawLine(cyanBracket, new Point(m, m + 8), new Point(m + 8, m));
            dc.DrawLine(cyanBracket, new Point(m + 8, m), new Point(m + arm, m));
            dc.DrawLine(goldBracket, new Point(m + 14, m + 8), new Point(m + 28, m + 8));

            // Top-Right
            dc.DrawLine(cyanBracket, new Point(w - m - arm, m), new Point(w - m - 8, m));
            dc.DrawLine(cyanBracket, new Point(w - m - 8, m), new Point(w - m, m + 8));
            dc.DrawLine(cyanBracket, new Point(w - m, m + 8), new Point(w - m, m + arm));
            dc.DrawLine(goldBracket, new Point(w - m - 28, m + 8), new Point(w - m - 14, m + 8));

            // Bottom-Left
            dc.DrawLine(cyanBracket, new Point(m, h - m - arm), new Point(m, h - m - 8));
            dc.DrawLine(cyanBracket, new Point(m, h - m - 8), new Point(m + 8, h - m));
            dc.DrawLine(cyanBracket, new Point(m + 8, h - m), new Point(m + arm, h - m));
            dc.DrawLine(goldBracket, new Point(m + 14, h - m - 8), new Point(m + 28, h - m - 8));

            // Bottom-Right
            dc.DrawLine(cyanBracket, new Point(w - m - arm, h - m), new Point(w - m - 8, h - m));
            dc.DrawLine(cyanBracket, new Point(w - m - 8, h - m), new Point(w - m, h - m - 8));
            dc.DrawLine(cyanBracket, new Point(w - m, h - m - 8), new Point(w - m, h - m - arm));
            dc.DrawLine(goldBracket, new Point(w - m - 28, h - m - 8), new Point(w - m - 14, h - m - 8));

            // Visor corner micro-labels
            FormattedText tl = MakeText("SYS // J.A.R.V.I.S. TACTICAL OS v2.5", _monoSmall, 10.5, ColCyan, a * 0.85);
            dc.DrawText(tl, new Point(m + 46, m + 3));

            FormattedText tr = MakeText("NET // TAILSCALE ENCRYPTED", _monoSmall, 10.5, ColCyan, a * 0.85);
            dc.DrawText(tr, new Point(w - m - 46 - tr.Width, m + 3));

            FormattedText bl = MakeText("SEC // LEVEL ALPHA · BIOMETRIC OK", _monoSmall, 10.5, ColGold, a * 0.80);
            dc.DrawText(bl, new Point(m + 46, h - m - 16));

            FormattedText br = MakeText("CLICK OR ESC // DOCK HUD", _monoSmall, 10.5, ColMuted, a * 0.78);
            dc.DrawText(br, new Point(w - m - 46 - br.Width, h - m - 16));
        }

        private void DrawLeftTelemetryWing(DrawingContext dc, double h, double t, double alpha, BootStatusData st)
        {
            double x = 54.0;
            double cardW = 338.0;
            double cardH = 54.0;
            double gap = 10.0;
            double totalH = _mods.Length * cardH + (_mods.Length - 1) * gap;
            double startY = Math.Max(82.0, h * 0.5 - totalH * 0.52);

            double hdrA = alpha * EaseOutCubic(t / 0.35);
            FormattedText hdr = MakeText("SUBSYSTEM DIAGNOSTICS  //  LIVE", _monoFont, 12.0, ColGold, hdrA * 0.95);
            dc.DrawText(hdr, new Point(x + 2, startY - 24.0));

            for (int i = 0; i < _mods.Length; i++)
            {
                double startSec = 0.25 + i * 0.24;
                if (t < startSec) continue;
                double p = EaseOutCubic((t - startSec) / 0.30);
                double cardA = alpha * p;
                double slideX = (1.0 - p) * -18.0;

                TelemetryMod mod = _mods[i];
                Color accent = mod.AccentFn(st);
                double targetRatio = mod.RatioFn(st);
                double fillP = Clamp01((t - startSec) / 0.42);
                double barRatio = targetRatio * EaseOutCubic(fillP);
                bool locked = fillP >= 0.99;

                Rect r = new Rect(x + slideX, startY + i * (cardH + gap), cardW, cardH);
                SolidColorBrush fill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(168, cardA), 11, 19, 36));
                fill.Freeze();
                Pen border = new Pen(new SolidColorBrush(WithAlpha(locked ? accent : ColCyan, locked ? 150 : 90, cardA)), 1.0);
                border.Freeze();
                DrawChamferRect(dc, r, 9.0, fill, border);

                // Left vertical accent stripe
                SolidColorBrush stripe = new SolidColorBrush(WithAlpha(accent, 220, cardA));
                stripe.Freeze();
                dc.DrawRectangle(stripe, null, new Rect(r.Left, r.Top + 10.0, 3.0, r.Height - 20.0));

                FormattedText ftCode = MakeText(mod.Code, _monoSmall, 10.0, ColMuted, cardA * 0.90);
                dc.DrawText(ftCode, new Point(r.Left + 12.0, r.Top + 7.0));

                FormattedText ftName = MakeText(mod.Name, _monoFont, 12.0, ColSlateText, cardA);
                dc.DrawText(ftName, new Point(r.Left + 62.0, r.Top + 6.0));

                string badge = mod.BadgeFn(st);
                FormattedText ftBadge = MakeText(badge, _monoFont, 11.5, locked ? accent : ColGold, cardA);
                dc.DrawText(ftBadge, new Point(r.Right - 12.0 - ftBadge.Width, r.Top + 7.0));

                // Progress bar track + active fill
                double barX = r.Left + 12.0;
                double barY = r.Top + 34.0;
                double barW = r.Width - 24.0;
                SolidColorBrush track = new SolidColorBrush(Color.FromArgb(ScaleAlpha(120, cardA), 30, 41, 59));
                track.Freeze();
                dc.DrawRectangle(track, null, new Rect(barX, barY, barW, 5.0));

                LinearGradientBrush fillGrad = new LinearGradientBrush(
                    WithAlpha(ColIndigo, 235, cardA),
                    WithAlpha(accent, 250, cardA),
                    new Point(0, 0),
                    new Point(1, 0)
                );
                fillGrad.Freeze();
                dc.DrawRectangle(fillGrad, null, new Rect(barX, barY, Math.Max(4.0, barW * barRatio), 5.0));
            }
        }

        private void DrawRightMissionWing(DrawingContext dc, double w, double h, double t, double alpha, BootStatusData st)
        {
            double cardW = 338.0;
            double x = w - 54.0 - cardW;
            double startY = Math.Max(82.0, h * 0.5 - 195.0);

            double pChrono = EaseOutCubic((t - 0.15) / 0.40);
            if (pChrono <= 0.01) return;
            double aChrono = alpha * pChrono;
            double slideX = (1.0 - pChrono) * 18.0;

            // Chrono Card
            Rect chronoRect = new Rect(x + slideX, startY, cardW, 118.0);
            SolidColorBrush cFill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(178, aChrono), 11, 19, 36));
            cFill.Freeze();
            Pen cBorder = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 145, aChrono)), 1.1);
            cBorder.Freeze();
            DrawChamferRect(dc, chronoRect, 12.0, cFill, cBorder);

            DateTime now = DateTime.Now;
            string timeMain = now.ToString("HH:mm:ss", _koCulture);
            string msStr = now.ToString(".ff", _koCulture);
            string dateStr = now.ToString("yyyy.MM.dd (ddd) // \\K\\S\\T", _koCulture);

            FormattedText ftMain = MakeText(timeMain, _chronoFont, 40.0, Color.FromRgb(248, 250, 252), aChrono);
            dc.DrawText(ftMain, new Point(chronoRect.Left + 18.0, chronoRect.Top + 14.0));

            FormattedText ftMs = MakeText(msStr, _monoFont, 18.0, ColGold, aChrono * 0.95);
            dc.DrawText(ftMs, new Point(chronoRect.Left + 20.0 + ftMain.Width, chronoRect.Top + 32.0));

            FormattedText ftDate = MakeText(dateStr, _monoSmall, 11.5, ColCyanBright, aChrono * 0.88);
            dc.DrawText(ftDate, new Point(chronoRect.Left + 18.0, chronoRect.Top + 66.0));

            bool locked = t >= T_LOCK;
            Color statusCol = locked ? ColEmerald : ColGold;
            string statusTxt = locked ? "◆ ALL SUBSYSTEMS NOMINAL" : "◇ CALIBRATING TELEMETRY...";
            FormattedText ftNom = MakeText(statusTxt, _monoFont, 11.5, statusCol, aChrono);
            dc.DrawText(ftNom, new Point(chronoRect.Left + 18.0, chronoRect.Top + 88.0));

            // 3 Mission Stat Cards
            string[] tags = { "TODAY SCHEDULE", "ACTIVE MISSIONS", "CALL REVIEW QUEUE" };
            string[] titles = { "오늘 구글 일정", "진행 중인 할 일", "미확인 통화 결산" };
            int[] counts = { st.TodayEvents, st.ActiveTodos, st.PendingCalls };
            string[] units = { "건", "건", "건 대기" };
            Color[] accents = { ColCyan, ColIndigo, st.PendingCalls > 0 ? ColGold : ColEmerald };

            double tileY = chronoRect.Bottom + 14.0;
            for (int i = 0; i < 3; i++)
            {
                double ts = 0.65 + i * 0.22;
                if (t < ts) continue;
                double tp = EaseOutCubic((t - ts) / 0.30);
                double ta = alpha * tp;
                double tsX = (1.0 - tp) * 16.0;

                Rect tr = new Rect(x + tsX, tileY + i * 74.0, cardW, 64.0);
                SolidColorBrush tFill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(168, ta), 13, 22, 42));
                tFill.Freeze();
                Pen tPen = new Pen(new SolidColorBrush(WithAlpha(accents[i], (i == 2 && st.PendingCalls > 0) ? 190 : 120, ta)), 1.05);
                tPen.Freeze();
                DrawChamferRect(dc, tr, 9.0, tFill, tPen);

                FormattedText ftTag = MakeText(tags[i], _monoSmall, 10.0, ColMuted, ta * 0.90);
                dc.DrawText(ftTag, new Point(tr.Left + 14.0, tr.Top + 10.0));

                FormattedText ftTitle = MakeText(titles[i], _uiBold, 14.0, ColSlateText, ta);
                dc.DrawText(ftTitle, new Point(tr.Left + 14.0, tr.Top + 28.0));

                string valStr = string.Format(CultureInfo.InvariantCulture, "{0}{1}", counts[i], units[i]);
                FormattedText ftVal = MakeText(valStr, _uiBold, 20.0, accents[i], ta);
                dc.DrawText(ftVal, new Point(tr.Right - 16.0 - ftVal.Width, tr.Top + 17.0));
            }
        }

        private void DrawCenterCommandplate(DrawingContext dc, double cx, double topY, double t, double alpha, BootStatusData st)
        {
            double titleP = EaseOutCubic((t - 0.35) / 0.50);
            if (titleP > 0.01)
            {
                double ta = alpha * titleP;
                // Winged diamond divider (────── ◆ ──────)
                Pen goldLine = new Pen(new SolidColorBrush(WithAlpha(ColGold, 190, ta)), 1.2);
                goldLine.Freeze();
                dc.DrawLine(goldLine, new Point(cx - 170.0, topY), new Point(cx - 22.0, topY));
                dc.DrawLine(goldLine, new Point(cx + 22.0, topY), new Point(cx + 170.0, topY));
                DrawDiamond(dc, cx, topY, 6.5, WithAlpha(ColGold, 240, ta));

                FormattedText titleGlow = MakeText("J . A . R . V . I . S .", _uiBold, 34.0, ColCyan, ta * 0.42);
                dc.DrawText(titleGlow, new Point(cx - titleGlow.Width * 0.5, topY + 13.5));

                FormattedText titleMain = MakeText("J . A . R . V . I . S .", _uiBold, 34.0, Color.FromRgb(240, 249, 255), ta);
                dc.DrawText(titleMain, new Point(cx - titleMain.Width * 0.5, topY + 12.0));

                FormattedText sub = MakeText(st.Subtitle, _uiFont, 12.5, ColCyanBright, ta * 0.85);
                dc.DrawText(sub, new Point(cx - sub.Width * 0.5, topY + 56.0));
            }

            if (t >= 2.25)
            {
                double gp = EaseOutCubic((t - 2.25) / 0.48);
                double ga = alpha * gp;
                double slideY = (1.0 - gp) * 12.0;

                string greet = string.Format("어서 오십시오, {0}", st.OwnerTitle);
                FormattedText ftGreet = MakeText(greet, _uiBold, 24.0, Color.FromRgb(248, 250, 252), ga);
                double plateW = Math.Max(310.0, ftGreet.Width + 68.0);
                double plateH = 52.0;
                Rect plate = new Rect(cx - plateW * 0.5, topY + 86.0 + slideY, plateW, plateH);

                SolidColorBrush pFill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(185, ga), 10, 20, 40));
                pFill.Freeze();
                Pen pPen = new Pen(new SolidColorBrush(WithAlpha(ColGold, 195, ga)), 1.3);
                pPen.Freeze();
                DrawChamferRect(dc, plate, 11.0, pFill, pPen);

                dc.DrawText(ftGreet, new Point(cx - ftGreet.Width * 0.5, plate.Top + (plateH - ftGreet.Height) * 0.5));
            }
        }

        private void DrawDockedTacticalPill(DrawingContext dc, Rect pill, double alpha, BootStatusData st)
        {
            SolidColorBrush fill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(232, alpha), 7, 15, 30));
            fill.Freeze();
            Pen border = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 175, alpha)), 1.35);
            border.Freeze();
            DrawChamferRect(dc, pill, 10.0, fill, border);

            // Stark Gold left tactical bar
            SolidColorBrush goldBar = new SolidColorBrush(WithAlpha(ColGold, 240, alpha));
            goldBar.Freeze();
            dc.DrawRectangle(goldBar, null, new Rect(pill.Left, pill.Top + 14.0, 3.5, pill.Height - 28.0));

            FormattedText topLine = MakeText("◆ J.A.R.V.I.S. STANDBY // NOMINAL", _monoSmall, 10.5, ColEmerald, alpha * 0.95);
            dc.DrawText(topLine, new Point(pill.Left + 16.0, pill.Top + 13.0));

            string greet = string.Format("어서 오십시오, {0}", st.OwnerTitle);
            FormattedText bottomLine = MakeText(greet, _uiBold, 14.5, Color.FromRgb(248, 250, 252), alpha);
            dc.DrawText(bottomLine, new Point(pill.Left + 16.0, pill.Top + 32.0));
        }

        private void DrawGyroHexCore(DrawingContext dc, double cx, double cy, double r, double t, double alpha, double dockProgress)
        {
            double appear = EaseOutCubic(t / 0.55);
            double curR = r * (0.72 + 0.28 * appear);
            double a = alpha * appear;
            float env = GetEnvelopeAt(t);

            // 1. Lock shockwave pulse at t = 2.20s
            if (t >= T_LOCK && t <= T_LOCK + 0.55 && dockProgress < 0.2)
            {
                double wp = (t - T_LOCK) / 0.55;
                double wr = curR * (0.95 + 0.45 * EaseOutCubic(wp));
                Pen wavePen = new Pen(new SolidColorBrush(WithAlpha(ColGold, 190, a * (1.0 - wp))), 2.2);
                wavePen.Freeze();
                dc.DrawEllipse(null, wavePen, new Point(cx, cy), wr, wr);
            }

            // 2. Outer 360 azimuth compass ring
            double rotCompass = t * 10.0;
            Pen outerRingPen = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 95, a)), Math.Max(0.8, curR * 0.008));
            outerRingPen.Freeze();
            dc.DrawEllipse(null, outerRingPen, new Point(cx, cy), curR * 1.04, curR * 1.04);
            DrawTickRing(dc, cx, cy, curR * 0.96, curR * 1.02, 72, rotCompass, WithAlpha(ColCyanBright, 130, a), Math.Max(0.8, curR * 0.008));

            // 3. 4 Stark Gold Mechanical Caliper Clamps snapping onto core
            if (curR > 42.0)
            {
                double snapP = t < T_LOCK ? 0.0 : EaseOutCubic((t - T_LOCK) / 0.25);
                double clampR = curR * (1.22 - 0.16 * snapP);
                Pen clampPen = new Pen(new SolidColorBrush(WithAlpha(ColGold, snapP > 0.5 ? 235 : 140, a)), Math.Max(1.8, curR * 0.022));
                clampPen.Freeze();
                double[] angles = { 45.0, 135.0, 225.0, 315.0 };
                for (int i = 0; i < 4; i++)
                {
                    DrawArcSegment(dc, cx, cy, clampR, angles[i] - 11.0, angles[i] + 11.0, clampPen);
                }
            }

            // 4. Dual Tilted 3D Gyroscope Ellipses + orbiting nodes
            DrawGyroEllipse(dc, cx, cy, curR * 0.88, curR * 0.35, 32.0 + Math.Sin(t * 0.6) * 4.0, t * 1.85, WithAlpha(ColIndigo, 185, a), Math.Max(1.1, curR * 0.013), WithAlpha(ColCyanBright, 240, a), Math.Max(2.0, curR * 0.026));
            DrawGyroEllipse(dc, cx, cy, curR * 0.88, curR * 0.35, -32.0 + Math.Cos(t * 0.6) * 4.0, -t * 1.55 + 1.8, WithAlpha(ColCyan, 185, a), Math.Max(1.1, curR * 0.013), WithAlpha(ColGold, 240, a), Math.Max(2.0, curR * 0.026));

            // 5. Double Counter-Rotating Hexagons
            DrawPolygonRing(dc, cx, cy, curR * 0.58, 6, t * 24.0, WithAlpha(ColCyan, 195, a), Math.Max(1.2, curR * 0.014));
            DrawPolygonRing(dc, cx, cy, curR * 0.44, 6, -t * 36.0 + 30.0, WithAlpha(ColIndigo, 180, a), Math.Max(1.0, curR * 0.011));

            // 6. 36-Bar Voice-Synced Radial Equalizer
            double barInnerR = curR * 0.24;
            double voiceBoost = env * (0.20 + 0.06 * Math.Sin(t * 18.0));
            for (int i = 0; i < 36; i++)
            {
                double rad = (i * 10.0 - t * 20.0) * Math.PI / 180.0;
                double wave = 0.04 + 0.03 * Math.Sin(t * 7.5 + i * 0.75);
                double lenNorm = wave + voiceBoost * (0.65 + 0.35 * Math.Abs(Math.Sin(i * 1.3 + t * 14.0)));
                double rOut = barInnerR + curR * Math.Min(0.26, lenNorm);
                bool goldTip = env > 0.22f && (i % 4 == 0);
                Pen bp = new Pen(new SolidColorBrush(WithAlpha(goldTip ? ColGold : ColCyanBright, goldTip ? 235 : 200, a)), Math.Max(1.2, curR * 0.014));
                bp.StartLineCap = PenLineCap.Round;
                bp.EndLineCap = PenLineCap.Round;
                bp.Freeze();
                dc.DrawLine(bp,
                    new Point(cx + Math.Cos(rad) * barInnerR, cy + Math.Sin(rad) * barInnerR),
                    new Point(cx + Math.Cos(rad) * rOut, cy + Math.Sin(rad) * rOut));
            }

            // 7. Pulsing Plasma Core Orb
            double corePulse = 0.85 + 0.15 * Math.Sin(t * 4.5) + env * 0.22;
            RadialGradientBrush coreGlow = new RadialGradientBrush(
                WithAlpha(Color.FromRgb(240, 253, 255), 255, a),
                Color.FromArgb(0, 56, 189, 248)
            );
            coreGlow.GradientStops.Add(new GradientStop(WithAlpha(Color.FromRgb(255, 255, 255), 255, a), 0.0));
            coreGlow.GradientStops.Add(new GradientStop(WithAlpha(ColCyan, 210, a), 0.35));
            coreGlow.GradientStops.Add(new GradientStop(WithAlpha(ColIndigo, 85, a), 0.70));
            coreGlow.GradientStops.Add(new GradientStop(Color.FromArgb(0, 56, 189, 248), 1.0));
            coreGlow.Freeze();
            dc.DrawEllipse(coreGlow, null, new Point(cx, cy), curR * 0.28 * corePulse, curR * 0.28 * corePulse);

            SolidColorBrush coreDot = new SolidColorBrush(WithAlpha(Color.FromRgb(255, 255, 255), 245, a));
            coreDot.Freeze();
            dc.DrawEllipse(coreDot, null, new Point(cx, cy), curR * 0.085, curR * 0.085);
        }

        private static void DrawGyroEllipse(DrawingContext dc, double cx, double cy, double rx, double ry, double tiltDeg, double orbitRad, Color ringColor, double thickness, Color nodeColor, double nodeR)
        {
            dc.PushTransform(new RotateTransform(tiltDeg, cx, cy));
            Pen p = new Pen(new SolidColorBrush(ringColor), thickness);
            p.Freeze();
            dc.DrawEllipse(null, p, new Point(cx, cy), rx, ry);

            double nx = cx + Math.Cos(orbitRad) * rx;
            double ny = cy + Math.Sin(orbitRad) * ry;
            SolidColorBrush nb = new SolidColorBrush(nodeColor);
            nb.Freeze();
            dc.DrawEllipse(nb, null, new Point(nx, ny), nodeR, nodeR);
            dc.Pop();
        }

        private static void DrawPolygonRing(DrawingContext dc, double cx, double cy, double r, int sides, double offsetDeg, Color color, double thickness)
        {
            Pen p = new Pen(new SolidColorBrush(color), thickness);
            p.Freeze();
            StreamGeometry sg = new StreamGeometry();
            using (StreamGeometryContext ctx = sg.Open())
            {
                for (int i = 0; i < sides; i++)
                {
                    double rad = (offsetDeg + i * (360.0 / sides)) * Math.PI / 180.0;
                    Point pt = new Point(cx + Math.Cos(rad) * r, cy + Math.Sin(rad) * r);
                    if (i == 0) ctx.BeginFigure(pt, false, true);
                    else ctx.LineTo(pt, true, false);
                }
            }
            sg.Freeze();
            dc.DrawGeometry(null, p, sg);
        }

        private static void DrawDiamond(DrawingContext dc, double cx, double cy, double halfSize, Color color)
        {
            SolidColorBrush b = new SolidColorBrush(color);
            b.Freeze();
            StreamGeometry sg = new StreamGeometry();
            using (StreamGeometryContext ctx = sg.Open())
            {
                ctx.BeginFigure(new Point(cx, cy - halfSize), true, true);
                ctx.LineTo(new Point(cx + halfSize, cy), true, false);
                ctx.LineTo(new Point(cx, cy + halfSize), true, false);
                ctx.LineTo(new Point(cx - halfSize, cy), true, false);
            }
            sg.Freeze();
            dc.DrawGeometry(b, null, sg);
        }

        private static void DrawTickRing(DrawingContext dc, double cx, double cy, double rIn, double rOut, int count, double offsetDeg, Color color, double thickness)
        {
            Pen p = new Pen(new SolidColorBrush(color), thickness);
            p.Freeze();
            for (int i = 0; i < count; i++)
            {
                double rad = (offsetDeg + i * (360.0 / count)) * Math.PI / 180.0;
                double cos = Math.Cos(rad);
                double sin = Math.Sin(rad);
                bool major = (i % 6 == 0);
                double ri = major ? rIn * 0.96 : rIn;
                dc.DrawLine(p, new Point(cx + cos * ri, cy + sin * ri), new Point(cx + cos * rOut, cy + sin * rOut));
            }
        }

        private static void DrawArcSegment(DrawingContext dc, double cx, double cy, double r, double degStart, double degEnd, Pen p)
        {
            double a1 = degStart * Math.PI / 180.0;
            double a2 = degEnd * Math.PI / 180.0;
            Point startPt = new Point(cx + Math.Cos(a1) * r, cy + Math.Sin(a1) * r);
            Point endPt = new Point(cx + Math.Cos(a2) * r, cy + Math.Sin(a2) * r);

            PathGeometry geom = new PathGeometry();
            PathFigure fig = new PathFigure();
            fig.StartPoint = startPt;
            fig.IsClosed = false;
            fig.IsFilled = false;
            fig.Segments.Add(new ArcSegment(endPt, new Size(r, r), 0.0, (degEnd - degStart) > 180.0, SweepDirection.Clockwise, true));
            geom.Figures.Add(fig);
            geom.Freeze();
            dc.DrawGeometry(null, p, geom);
        }
    }

    public static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
        private struct MEMORYSTATUSEX
        {
            public uint dwLength;
            public uint dwMemoryLoad;
            public ulong ullTotalPhys;
            public ulong ullAvailPhys;
            public ulong ullTotalPageFile;
            public ulong ullAvailPageFile;
            public ulong ullTotalVirtual;
            public ulong ullAvailVirtual;
            public ulong ullAvailExtendedVirtual;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

        private static float[] LoadWavEnvelope60fps(string wavPath)
        {
            try
            {
                if (!File.Exists(wavPath)) return new float[0];
                byte[] bytes = File.ReadAllBytes(wavPath);
                if (bytes.Length <= 44) return new float[0];
                int dataBytes = bytes.Length - 44;
                int totalFrames = dataBytes / 4;
                int bucketFrames = 800; // 48000 Hz / 60 fps
                List<float> rmsList = new List<float>((totalFrames / bucketFrames) + 1);
                float maxRms = 0.001f;
                for (int start = 0; start < totalFrames; start += bucketFrames)
                {
                    int end = Math.Min(totalFrames, start + bucketFrames);
                    double sumSq = 0.0;
                    int count = Math.Max(1, end - start);
                    for (int f = start; f < end; f++)
                    {
                        int pos = 44 + f * 4;
                        short l = (short)(bytes[pos] | (bytes[pos + 1] << 8));
                        short r = (short)(bytes[pos + 2] | (bytes[pos + 3] << 8));
                        double m = ((l + r) * 0.5) / 32768.0;
                        sumSq += m * m;
                    }
                    float rms = (float)Math.Sqrt(sumSq / count);
                    if (rms > maxRms) maxRms = rms;
                    rmsList.Add(rms);
                }
                float[] norm = new float[rmsList.Count];
                for (int i = 0; i < norm.Length; i++)
                {
                    norm[i] = (float)Math.Pow(rmsList[i] / maxRms, 0.72);
                }
                return norm;
            }
            catch
            {
                return new float[0];
            }
        }

        private static BootStatusData CollectLocalFallback()
        {
            BootStatusData data = new BootStatusData();
            try
            {
                MEMORYSTATUSEX mem = new MEMORYSTATUSEX();
                mem.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));
                if (GlobalMemoryStatusEx(ref mem))
                {
                    double totalGb = mem.ullTotalPhys / (1024.0 * 1024.0 * 1024.0);
                    double availGb = mem.ullAvailPhys / (1024.0 * 1024.0 * 1024.0);
                    data.MemTotalGb = Math.Round(totalGb, 1);
                    data.MemUsedGb = Math.Round(totalGb - availGb, 1);
                }
            }
            catch { }

            try
            {
                string drv = Directory.Exists("D:\\") ? "D:\\" : "C:\\";
                DriveInfo di = new DriveInfo(drv);
                data.DiskFreeGb = di.AvailableFreeSpace / (1024L * 1024L * 1024L);
            }
            catch { }

            try
            {
                data.Nas = Directory.Exists("Z:\\") ? "CONNECTED" : "STANDBY";
            }
            catch { }

            try
            {
                string cfgPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "jarvis_config.json");
                if (File.Exists(cfgPath))
                {
                    JavaScriptSerializer ser = new JavaScriptSerializer();
                    Dictionary<string, object> dict = ser.DeserializeObject(File.ReadAllText(cfgPath)) as Dictionary<string, object>;
                    if (dict != null)
                    {
                        object v;
                        if (dict.TryGetValue("ownerTitle", out v) && v != null && v.ToString().Length > 0) data.OwnerTitle = v.ToString();
                        if (dict.TryGetValue("orgSubtitle", out v) && v != null && v.ToString().Length > 0) data.Subtitle = v.ToString();
                    }
                }
            }
            catch { }

            return data;
        }

        private static BootStatusData TryFetchBootStatus()
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:8787/api/boot-status");
                req.Timeout = 1200;
                req.ReadWriteTimeout = 1200;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream()))
                {
                    string json = sr.ReadToEnd();
                    JavaScriptSerializer ser = new JavaScriptSerializer();
                    Dictionary<string, object> d = ser.DeserializeObject(json) as Dictionary<string, object>;
                    if (d != null)
                    {
                        BootStatusData s = new BootStatusData();
                        object v;
                        if (d.TryGetValue("ownerTitle", out v) && v != null) s.OwnerTitle = v.ToString();
                        if (d.TryGetValue("subtitle", out v) && v != null) s.Subtitle = v.ToString();
                        if (d.TryGetValue("whisper", out v) && v != null) s.Whisper = v.ToString();
                        if (d.TryGetValue("hermes", out v) && v != null) s.Hermes = v.ToString();
                        if (d.TryGetValue("claudeLabel", out v) && v != null) s.ClaudeLabel = v.ToString();
                        if (d.TryGetValue("nas", out v) && v != null) s.Nas = v.ToString();
                        if (d.TryGetValue("memUsedGb", out v) && v != null) s.MemUsedGb = Convert.ToDouble(v, CultureInfo.InvariantCulture);
                        if (d.TryGetValue("memTotalGb", out v) && v != null) s.MemTotalGb = Convert.ToDouble(v, CultureInfo.InvariantCulture);
                        if (d.TryGetValue("diskFreeGb", out v) && v != null) s.DiskFreeGb = Convert.ToInt64(v, CultureInfo.InvariantCulture);
                        if (d.TryGetValue("pendingCalls", out v) && v != null) s.PendingCalls = Convert.ToInt32(v, CultureInfo.InvariantCulture);
                        if (d.TryGetValue("activeTodos", out v) && v != null) s.ActiveTodos = Convert.ToInt32(v, CultureInfo.InvariantCulture);
                        if (d.TryGetValue("todayEvents", out v) && v != null) s.TodayEvents = Convert.ToInt32(v, CultureInfo.InvariantCulture);
                        return s;
                    }
                }
            }
            catch { }
            return null;
        }

        [STAThread]
        public static void Main()
        {
            bool createdNew = false;
            Mutex mutex = new Mutex(true, "Local\\JarvisBootHudActive", out createdNew);
            if (!createdNew)
            {
                return;
            }

            try { SetProcessDPIAware(); } catch { }

            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string wavPath = Path.Combine(baseDir, "public", "jarvis_boot_mix.wav");
            float[] voiceEnv = LoadWavEnvelope60fps(wavPath);
            BootStatusData initial = CollectLocalFallback();

            Application app = new Application();
            Window win = new Window();
            win.WindowStyle = WindowStyle.None;
            win.AllowsTransparency = true;
            win.Background = Brushes.Transparent;
            win.Topmost = true;
            win.ShowInTaskbar = false;
            win.ShowActivated = false;
            win.ResizeMode = ResizeMode.NoResize;
            win.Left = 0;
            win.Top = 0;
            win.Width = SystemParameters.PrimaryScreenWidth;
            win.Height = SystemParameters.PrimaryScreenHeight;

            HudCanvas canvas = new HudCanvas(initial, wavPath, voiceEnv);
            win.Content = canvas;
            win.KeyDown += delegate(object s, KeyEventArgs e)
            {
                if (e.Key == Key.Escape)
                {
                    canvas.SkipOrDismiss();
                }
            };

            Thread bgFetch = new Thread(delegate()
            {
                BootStatusData live = TryFetchBootStatus();
                if (live != null)
                {
                    canvas.SetLiveStatus(live);
                }
            });
            bgFetch.IsBackground = true;
            bgFetch.Start();

            app.Run(win);
            GC.KeepAlive(mutex);
        }
    }
}
