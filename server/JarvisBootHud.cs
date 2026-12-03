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
        public string Name;
        public Func<BootStatusData, string> BadgeFn;
        public Func<BootStatusData, double> RatioFn;
        public bool IsGold;

        public TelemetryMod(string name, Func<BootStatusData, string> badgeFn, Func<BootStatusData, double> ratioFn, bool isGold)
        {
            Name = name;
            BadgeFn = badgeFn;
            RatioFn = ratioFn;
            IsGold = isGold;
        }
    }

    public class SparkParticle
    {
        public double Angle0;
        public double RadiusNorm;
        public double Speed;
        public double Size;
        public bool IsGold;
    }

    public class HudCanvas : FrameworkElement
    {
        private const double T_BEAM_START = 0.08;
        private const double T_BEAM_CROSS = 0.54;
        private const double T_BIRTH = 0.30;
        private const double T_WINGS = 0.62;
        private const double T_DOCK_START = 7.90;
        private const double T_DOCK_END = 8.70;
        private const double T_FADE_START = 11.40;
        private const double T_EXIT = 12.20;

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
        private readonly SparkParticle[] _sparks;

        // Singularity Horizon + Golden-Cyan Cockpit Palette
        private static readonly Color ColVoid = Color.FromRgb(1, 3, 8);
        private static readonly Color ColCyan = Color.FromRgb(56, 189, 248);
        private static readonly Color ColCyanBright = Color.FromRgb(165, 243, 252);
        private static readonly Color ColElectric = Color.FromRgb(0, 229, 255);
        private static readonly Color ColGold = Color.FromRgb(251, 191, 36);
        private static readonly Color ColGoldSoft = Color.FromRgb(253, 230, 138);
        private static readonly Color ColIndigo = Color.FromRgb(129, 140, 248);
        private static readonly Color ColEmerald = Color.FromRgb(52, 211, 153);
        private static readonly Color ColSlateText = Color.FromRgb(226, 232, 240);
        private static readonly Color ColMuted = Color.FromRgb(148, 163, 184);

        public HudCanvas(BootStatusData initialStatus, string wavPath, float[] voiceEnv)
        {
            _status = initialStatus;
            _voiceEnv = voiceEnv ?? new float[0];
            _mods = new TelemetryMod[]
            {
                new TelemetryMod("GEMINI LIVE", delegate(BootStatusData s) { return "ONLINE"; }, delegate(BootStatusData s) { return 1.0; }, false),
                new TelemetryMod("WHISPER STT", delegate(BootStatusData s) { return s.Whisper; }, delegate(BootStatusData s) { return 0.96; }, true),
                new TelemetryMod("HERMES CORE", delegate(BootStatusData s) { return s.Hermes; }, delegate(BootStatusData s) { return 1.0; }, false),
                new TelemetryMod("CLAUDE MESH", delegate(BootStatusData s) { return s.ClaudeLabel; }, delegate(BootStatusData s) { return 0.94; }, false),
                new TelemetryMod("NETWORK NAS (Z:)", delegate(BootStatusData s) { return s.Nas; }, delegate(BootStatusData s) { return s.Nas == "CONNECTED" ? 1.0 : 0.45; }, true)
            };

            Random rng = new Random(20261203);
            _sparks = new SparkParticle[55];
            for (int i = 0; i < _sparks.Length; i++)
            {
                SparkParticle sp = new SparkParticle();
                sp.Angle0 = rng.NextDouble() * Math.PI * 2.0;
                sp.RadiusNorm = 0.56 + rng.NextDouble() * 0.92;
                sp.Speed = 1.6 + rng.NextDouble() * 3.1;
                sp.Size = 1.0 + rng.NextDouble() * 2.1;
                sp.IsGold = (i % 3 != 0);
                _sparks[i] = sp;
            }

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

        private static double EaseOutQuart(double t)
        {
            double u = 1.0 - Clamp01(t);
            return 1.0 - u * u * u * u;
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

            double bgFadeIn = EaseOutCubic(t / 0.25);
            double dockProgress = t <= T_DOCK_START ? 0.0 : EaseInOutCubic((t - T_DOCK_START) / (T_DOCK_END - T_DOCK_START));
            double fullAlpha = bgFadeIn * (1.0 - dockProgress);
            double pillAlpha = dockProgress * (t >= T_FADE_START ? (1.0 - Clamp01((t - T_FADE_START) / (T_EXIT - T_FADE_START))) : 1.0);
            float env = GetEnvelopeAt(t);

            Rect work = SystemParameters.WorkArea;
            double pillW = 368.0;
            double pillH = 68.0;
            double pillX = Math.Max(16.0, work.Right - pillW - 18.0);
            double pillY = Math.Max(16.0, work.Bottom - pillH - 16.0);
            _pillRect = new Rect(pillX, pillY, pillW, pillH);

            double startCx = w * 0.5;
            double startCy = h * 0.43;
            double startRadius = Math.Min(w, h) * 0.17;
            if (startRadius < 132.0) startRadius = 132.0;
            if (startRadius > 192.0) startRadius = 192.0;

            double endCx = pillX + pillW - 36.0;
            double endCy = pillY + pillH * 0.5;
            double endRadius = 21.0;

            double curCx = startCx + (endCx - startCx) * dockProgress;
            double curCy = startCy + (endCy - startCy) * dockProgress;
            double curRadius = startRadius + (endRadius - startRadius) * dockProgress;
            double coreAlpha = bgFadeIn * (t >= T_FADE_START ? (1.0 - Clamp01((t - T_FADE_START) / (T_EXIT - T_FADE_START))) : 1.0);

            // 1. Translucent obsidian desktop dim + subtle aerospace reticles
            byte backdropAlpha = ScaleAlpha(206, fullAlpha);
            if (backdropAlpha > 0)
            {
                SolidColorBrush dimBrush = new SolidColorBrush(Color.FromArgb(backdropAlpha, 3, 7, 15));
                dimBrush.Freeze();
                dc.DrawRectangle(dimBrush, null, new Rect(0, 0, w, h));

                RadialGradientBrush aura = new RadialGradientBrush(
                    Color.FromArgb(ScaleAlpha(58, fullAlpha), 14, 116, 144),
                    Color.FromArgb(0, 3, 7, 15)
                );
                aura.GradientOrigin = new Point(0.5, 0.43);
                aura.Center = new Point(0.5, 0.43);
                aura.RadiusX = 0.5;
                aura.RadiusY = 0.5;
                aura.Freeze();
                dc.DrawRectangle(aura, null, new Rect(0, 0, w, h));

                if (t >= T_WINGS)
                {
                    DrawAerospaceReticles(dc, w, h, startCx, startCy, startRadius, t, fullAlpha);
                }
            }

            // 2. Act 1: Left-to-Right Ignition Beam (0.08s .. 1.15s) across startCy
            if (fullAlpha > 0.01 && t >= T_BEAM_START && t <= 1.25)
            {
                DrawIgnitionSweepBeam(dc, w, startCx, startCy, startRadius, t, fullAlpha);
            }

            // 3. Docked Pill Background (Phase 3/4)
            if (pillAlpha > 0.01)
            {
                DrawDockedTacticalPill(dc, _pillRect, pillAlpha, st);
            }

            // 4. Act 2: Singularity Event Horizon Core (rip open at t = 0.30s directly from beam)
            if (t >= T_BIRTH && coreAlpha > 0.01)
            {
                DrawSingularityCore(dc, curCx, curCy, curRadius, t, coreAlpha, dockProgress, env);
            }

            // 5. Act 3: Unfolding Golden-Spined Side Telemetry Wings + Center Commandplate
            if (fullAlpha > 0.01 && t >= T_WINGS)
            {
                DrawUnfoldingWings(dc, w, h, startCx, startCy, startRadius, t, fullAlpha, st, env);
                DrawCenterCommandplate(dc, startCx, startCy + startRadius + 24.0, t, fullAlpha, st, env);
            }
        }

        private void DrawIgnitionSweepBeam(DrawingContext dc, double w, double cx, double cy, double r, double t, double fullAlpha)
        {
            double shootP = EaseOutQuart((t - T_BEAM_START) / (T_BEAM_CROSS - T_BEAM_START));
            double headX = w * shootP;
            double contractP = t <= T_BEAM_CROSS ? 0.0 : EaseInOutCubic((t - T_BEAM_CROSS) / 0.58);
            double x1 = (cx - r * 2.35) * contractP;
            double x2 = headX - (headX - (cx + r * 2.35)) * contractP;
            double beamAlpha = fullAlpha * (t <= 0.90 ? 1.0 : (1.0 - Clamp01((t - 0.90) / 0.35)));
            if (x2 <= x1 || beamAlpha <= 0.01) return;

            // Soft wide cyan outer bloom
            LinearGradientBrush bloom = new LinearGradientBrush();
            bloom.StartPoint = new Point(0, 0);
            bloom.EndPoint = new Point(1, 0);
            bloom.GradientStops.Add(new GradientStop(Color.FromArgb(0, 56, 189, 248), 0.0));
            bloom.GradientStops.Add(new GradientStop(WithAlpha(ColCyan, 125, beamAlpha), 0.3));
            bloom.GradientStops.Add(new GradientStop(WithAlpha(ColCyanBright, 160, beamAlpha), 0.75));
            bloom.GradientStops.Add(new GradientStop(Color.FromArgb(0, 56, 189, 248), 1.0));
            bloom.Freeze();
            dc.DrawRectangle(bloom, null, new Rect(x1, cy - 12.0, x2 - x1, 24.0));

            // Razor-sharp cyan-white core beam + gold streak
            Pen corePen = new Pen(new SolidColorBrush(WithAlpha(Color.FromRgb(235, 252, 255), 245, beamAlpha)), 2.8);
            corePen.Freeze();
            dc.DrawLine(corePen, new Point(x1, cy), new Point(x2, cy));

            Pen goldStreak = new Pen(new SolidColorBrush(WithAlpha(ColGold, 165, beamAlpha)), 1.2);
            goldStreak.Freeze();
            dc.DrawLine(goldStreak, new Point(x1 + (x2 - x1) * 0.15, cy + 1.5), new Point(x2, cy + 1.5));

            // Blazing leading head orb during sweep (0.08s .. 0.54s)
            if (t <= T_BEAM_CROSS + 0.12)
            {
                double orbA = beamAlpha * (1.0 - Clamp01((t - T_BEAM_CROSS) / 0.12));
                RadialGradientBrush orb = new RadialGradientBrush(
                    WithAlpha(Color.FromRgb(255, 255, 255), 255, orbA),
                    Color.FromArgb(0, 56, 189, 248)
                );
                orb.GradientStops.Add(new GradientStop(WithAlpha(Color.FromRgb(255, 255, 255), 255, orbA), 0.0));
                orb.GradientStops.Add(new GradientStop(WithAlpha(ColGoldSoft, 210, orbA), 0.35));
                orb.GradientStops.Add(new GradientStop(WithAlpha(ColCyan, 90, orbA), 0.7));
                orb.GradientStops.Add(new GradientStop(Color.FromArgb(0, 56, 189, 248), 1.0));
                orb.Freeze();
                dc.DrawEllipse(orb, null, new Point(headX, cy), 42.0, 20.0);
            }
        }

        private void DrawAerospaceReticles(DrawingContext dc, double w, double h, double cx, double cy, double r, double t, double fullAlpha)
        {
            double a = fullAlpha * EaseOutCubic((t - T_WINGS) / 0.45);
            if (a <= 0.01) return;

            // Subtle corner coordinate markers
            double m = 30.0;
            double arm = 30.0;
            Pen cornerPen = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 130, a)), 1.3);
            cornerPen.Freeze();
            dc.DrawLine(cornerPen, new Point(m, m + arm), new Point(m, m));
            dc.DrawLine(cornerPen, new Point(m, m), new Point(m + arm, m));
            dc.DrawLine(cornerPen, new Point(w - m - arm, m), new Point(w - m, m));
            dc.DrawLine(cornerPen, new Point(w - m, m), new Point(w - m, m + arm));
            dc.DrawLine(cornerPen, new Point(m, h - m - arm), new Point(m, h - m));
            dc.DrawLine(cornerPen, new Point(m, h - m), new Point(m + arm, h - m));
            dc.DrawLine(cornerPen, new Point(w - m - arm, h - m), new Point(w - m, h - m));
            dc.DrawLine(cornerPen, new Point(w - m, h - m - arm), new Point(w - m, h - m));

            // Top Heading Compass Scale (-60  -30   0   30   60)
            double compY = Math.Max(46.0, cy - r * 1.62);
            double compW = 340.0;
            Pen scalePen = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 120, a)), 1.0);
            scalePen.Freeze();
            dc.DrawLine(scalePen, new Point(cx - compW * 0.5, compY), new Point(cx + compW * 0.5, compY));
            string[] hdgs = { "-60", "-30", "0", "+30", "+60" };
            for (int i = -12; i <= 12; i++)
            {
                double tx = cx + i * (compW / 24.0);
                bool major = (i % 6 == 0);
                dc.DrawLine(scalePen, new Point(tx, compY), new Point(tx, compY - (major ? 9.0 : 5.0)));
                if (major)
                {
                    int hIdx = (i + 12) / 6;
                    FormattedText ft = MakeText(hdgs[hIdx], _monoSmall, 9.5, ColMuted, a * 0.88);
                    dc.DrawText(ft, new Point(tx - ft.Width * 0.5, compY - 24.0));
                }
            }
            // Gold center heading caret
            SolidColorBrush goldCaret = new SolidColorBrush(WithAlpha(ColGold, 230, a));
            goldCaret.Freeze();
            StreamGeometry cg = new StreamGeometry();
            using (StreamGeometryContext ctx = cg.Open())
            {
                ctx.BeginFigure(new Point(cx - 5, compY + 3), true, true);
                ctx.LineTo(new Point(cx + 5, compY + 3), true, false);
                ctx.LineTo(new Point(cx, compY + 10), true, false);
            }
            cg.Freeze();
            dc.DrawGeometry(goldCaret, null, cg);

            // Outer polar coordinate circle + degree callouts around Singularity
            double polarR = r * 1.42;
            Pen tickPen = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 90, a)), 1.0);
            tickPen.Freeze();
            for (int i = 0; i < 60; i++)
            {
                double ang = (i * 6.0) * Math.PI / 180.0;
                if (Math.Abs(Math.Sin(ang)) < 0.25) continue; // leave horizontal flare gap clean
                double r1 = (i % 5 == 0) ? polarR * 0.965 : polarR * 0.985;
                dc.DrawLine(tickPen,
                    new Point(cx + Math.Cos(ang) * r1, cy + Math.Sin(ang) * r1),
                    new Point(cx + Math.Cos(ang) * polarR, cy + Math.Sin(ang) * polarR));
            }
            FormattedText d1 = MakeText("260°", _monoSmall, 9.5, ColGold, a * 0.72);
            dc.DrawText(d1, new Point(cx - polarR * 1.08 - d1.Width, cy - polarR * 0.65));
            FormattedText d2 = MakeText("060°", _monoSmall, 9.5, ColCyan, a * 0.72);
            dc.DrawText(d2, new Point(cx + polarR * 1.08, cy - polarR * 0.65));
            FormattedText d3 = MakeText("210°", _monoSmall, 9.5, ColCyan, a * 0.72);
            dc.DrawText(d3, new Point(cx - polarR * 1.08 - d3.Width, cy + polarR * 0.58));
            FormattedText d4 = MakeText("140°", _monoSmall, 9.5, ColGold, a * 0.72);
            dc.DrawText(d4, new Point(cx + polarR * 1.08, cy + polarR * 0.58));

            // Pitch ladders flanking center
            double lx = cx - r * 1.56;
            double rx = cx + r * 1.56;
            for (int row = -4; row <= 4; row++)
            {
                double py = cy + row * 24.0;
                double tw = (row % 2 == 0) ? 10.0 : 5.0;
                dc.DrawLine(scalePen, new Point(lx - tw, py), new Point(lx, py));
                dc.DrawLine(scalePen, new Point(rx, py), new Point(rx + tw, py));
            }
        }

        private void DrawSingularityCore(DrawingContext dc, double cx, double cy, double r, double t, double alpha, double dockProgress, float env)
        {
            double birth = EaseOutCubic((t - T_BIRTH) / 0.62);
            double curR = r * (0.25 + 0.75 * birth);
            double a = alpha * birth;

            // Birth Shockwave Ring
            if (t >= T_BIRTH && t <= T_BIRTH + 0.65 && dockProgress < 0.2)
            {
                double wp = (t - T_BIRTH) / 0.65;
                double wr = r * (0.45 + 1.25 * EaseOutCubic(wp));
                Pen wavePen = new Pen(new SolidColorBrush(WithAlpha(ColGold, 190, a * (1.0 - wp))), 2.4);
                wavePen.Freeze();
                dc.DrawEllipse(null, wavePen, new Point(cx, cy), wr, wr);
            }

            // Voice-Reactive Gravitational Ripples while JARVIS speaks
            if (env > 0.12f && dockProgress < 0.25)
            {
                double rp = (t * 1.6) % 1.0;
                double rr = curR * (0.65 + 0.85 * rp);
                Pen ripPen = new Pen(new SolidColorBrush(WithAlpha(ColCyanBright, 110, a * env * (1.0 - rp))), 1.4);
                ripPen.Freeze();
                dc.DrawEllipse(null, ripPen, new Point(cx, cy), rr, rr);
            }

            // Soft Lensing Ambient Glow behind event horizon
            double glowR = curR * (1.28 + env * 0.22);
            RadialGradientBrush haloBg = new RadialGradientBrush(
                WithAlpha(ColGold, 105, a),
                Color.FromArgb(0, 56, 189, 248)
            );
            haloBg.GradientStops.Add(new GradientStop(WithAlpha(ColGoldSoft, 125, a), 0.38));
            haloBg.GradientStops.Add(new GradientStop(WithAlpha(ColCyan, 95, a), 0.65));
            haloBg.GradientStops.Add(new GradientStop(Color.FromArgb(0, 56, 189, 248), 1.0));
            haloBg.Freeze();
            dc.DrawEllipse(haloBg, null, new Point(cx, cy), glowR, glowR);

            // Back Gravitationally Lensed Top & Bottom Gargantua Arc Strands (24 swirling strands)
            for (int i = 0; i < 24; i++)
            {
                double strandNorm = i / 23.0;
                double sr = curR * (0.50 + 0.44 * strandNorm);
                bool gold = (i % 3 == 1 || i % 5 == 0);
                double speed = (gold ? 95.0 : 125.0) * (1.15 - 0.35 * strandNorm);
                double sweep = 115.0 + (i % 4) * 32.0;
                double startDeg = t * speed + i * 47.0;
                Color sc = gold ? (i % 2 == 0 ? ColGold : ColGoldSoft) : (i % 2 == 0 ? ColCyan : ColElectric);
                int baseAlpha = (int)(110 + (1.0 - strandNorm) * 125 + env * 40.0);
                if (baseAlpha > 255) baseAlpha = 255;
                Pen spPen = new Pen(new SolidColorBrush(WithAlpha(sc, baseAlpha, a)), Math.Max(1.0, curR * (0.012 + (1.0 - strandNorm) * 0.018)));
                spPen.StartLineCap = PenLineCap.Round;
                spPen.EndLineCap = PenLineCap.Round;
                spPen.Freeze();
                DrawArcSegment(dc, cx, cy, sr, startDeg, startDeg + sweep, spPen);
            }

            // Tilted Swirling Relativistic Accretion Disk (-13 deg tilt)
            dc.PushTransform(new RotateTransform(-13.0, cx, cy));
            for (int i = 0; i < 16; i++)
            {
                double dn = i / 15.0;
                double rx = curR * (0.98 + dn * 0.62);
                double ry = curR * (0.20 + dn * 0.19);
                bool gold = (i % 3 == 0);
                Color dcCol = gold ? ColGold : ColCyanBright;
                Pen dp = new Pen(new SolidColorBrush(WithAlpha(dcCol, (int)(145 - dn * 80), a)), Math.Max(0.9, curR * 0.015));
                dp.Freeze();
                dc.DrawEllipse(null, dp, new Point(cx, cy), rx, ry);
            }
            if (curR > 40.0)
            {
                for (int i = 0; i < _sparks.Length; i++)
                {
                    SparkParticle sp = _sparks[i];
                    double ang = sp.Angle0 + t * sp.Speed;
                    double px = cx + Math.Cos(ang) * (curR * sp.RadiusNorm);
                    double py = cy + Math.Sin(ang) * (curR * sp.RadiusNorm * 0.30);
                    SolidColorBrush sb = new SolidColorBrush(WithAlpha(sp.IsGold ? ColGoldSoft : ColCyanBright, 225, a));
                    sb.Freeze();
                    dc.DrawEllipse(sb, null, new Point(px, py), sp.Size, sp.Size);
                }
            }
            dc.Pop();

            // Pure Pitch-Black Event Horizon Void + Blazing Photon Ring
            double voidR = curR * 0.455;
            SolidColorBrush voidBrush = new SolidColorBrush(WithAlpha(ColVoid, 255, a));
            voidBrush.Freeze();
            dc.DrawEllipse(voidBrush, null, new Point(cx, cy), voidR, voidR);

            Pen photonRing = new Pen(new SolidColorBrush(WithAlpha(Color.FromRgb(255, 248, 225), 235, a)), Math.Max(1.3, curR * (0.018 + env * 0.016)));
            photonRing.Freeze();
            dc.DrawEllipse(null, photonRing, new Point(cx, cy), voidR * 1.03, voidR * 1.03);

            Pen cyanRim = new Pen(new SolidColorBrush(WithAlpha(ColElectric, 190, a)), Math.Max(1.0, curR * 0.012));
            cyanRim.Freeze();
            dc.DrawEllipse(null, cyanRim, new Point(cx, cy), voidR * 1.08, voidR * 1.08);

            // Equatorial Anamorphic Horizontal Lens Flare slicing through Event Horizon
            double flareHalfW = curR * (2.25 + env * 0.80);
            double flareH = Math.Max(4.0, curR * (0.065 + env * 0.03));
            LinearGradientBrush eqFlare = new LinearGradientBrush();
            eqFlare.StartPoint = new Point(0, 0);
            eqFlare.EndPoint = new Point(1, 0);
            eqFlare.GradientStops.Add(new GradientStop(Color.FromArgb(0, 56, 189, 248), 0.0));
            eqFlare.GradientStops.Add(new GradientStop(WithAlpha(ColCyan, 175, a), 0.25));
            eqFlare.GradientStops.Add(new GradientStop(WithAlpha(Color.FromRgb(240, 253, 255), 245, a), 0.5));
            eqFlare.GradientStops.Add(new GradientStop(WithAlpha(ColCyan, 175, a), 0.75));
            eqFlare.GradientStops.Add(new GradientStop(Color.FromArgb(0, 56, 189, 248), 1.0));
            eqFlare.Freeze();
            dc.DrawRectangle(eqFlare, null, new Rect(cx - flareHalfW, cy - flareH * 0.5, flareHalfW * 2.0, flareH));

            Pen thinEq = new Pen(new SolidColorBrush(WithAlpha(Color.FromRgb(255, 255, 255), 220, a)), Math.Max(1.0, curR * 0.012));
            thinEq.Freeze();
            dc.DrawLine(thinEq, new Point(cx - flareHalfW * 0.92, cy), new Point(cx + flareHalfW * 0.92, cy));

            // Left & Right Equatorial Relativistic Pinch Hotspots
            double pinchX = voidR * 1.08;
            RadialGradientBrush pinch = new RadialGradientBrush(
                WithAlpha(Color.FromRgb(255, 255, 255), 255, a),
                Color.FromArgb(0, 251, 191, 36)
            );
            pinch.GradientStops.Add(new GradientStop(WithAlpha(Color.FromRgb(255, 255, 255), 255, a), 0.0));
            pinch.GradientStops.Add(new GradientStop(WithAlpha(ColGoldSoft, 220, a), 0.35));
            pinch.GradientStops.Add(new GradientStop(WithAlpha(ColCyan, 110, a), 0.7));
            pinch.GradientStops.Add(new GradientStop(Color.FromArgb(0, 251, 191, 36), 1.0));
            pinch.Freeze();
            dc.DrawEllipse(pinch, null, new Point(cx - pinchX, cy), curR * 0.16, curR * 0.10);
            dc.DrawEllipse(pinch, null, new Point(cx + pinchX, cy), curR * 0.16, curR * 0.10);
        }

        private void DrawUnfoldingWings(DrawingContext dc, double w, double h, double cx, double cy, double r, double t, double fullAlpha, BootStatusData st, float env)
        {
            double unfold = EaseOutCubic((t - T_WINGS) / 0.52);
            double a = fullAlpha * unfold;
            if (a <= 0.01) return;

            double wingW = Math.Min(330.0, w * 0.24);
            double wingH = 382.0;
            double wingTop = cy - wingH * 0.5;
            double clipH = wingH * unfold;
            double clipTop = cy - clipH * 0.5;

            double lx = 48.0;
            double rx = w - 48.0 - wingW;

            // Clip region expands vertically outward from centerY
            dc.PushClip(new RectangleGeometry(new Rect(0, clipTop - 10.0, w, clipH + 20.0)));

            // Warm Golden Arc Spines framing Singularity (Concept 1 color accent)
            double spineR = r * 1.68;
            Pen goldSpine = new Pen(new SolidColorBrush(WithAlpha(ColGold, 195, a)), 1.8);
            goldSpine.Freeze();
            DrawArcSegment(dc, cx, cy, spineR, 146.0, 214.0, goldSpine);
            DrawArcSegment(dc, cx, cy, spineR, -34.0, 34.0, goldSpine);

            // LEFT WING: CORE TELEMETRY
            Rect leftRect = new Rect(lx, wingTop, wingW, wingH);
            SolidColorBrush panelFill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(178, a), 6, 13, 26));
            panelFill.Freeze();
            Pen panelBorder = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 125, a)), 1.1);
            panelBorder.Freeze();
            DrawChamferRect(dc, leftRect, 12.0, panelFill, panelBorder);

            DrawPanelHeader(dc, leftRect, "CORE TELEMETRY", a);

            double rowY = leftRect.Top + 44.0;
            for (int i = 0; i < _mods.Length; i++)
            {
                double mp = EaseOutCubic((t - (T_WINGS + 0.08 + i * 0.14)) / 0.48);
                TelemetryMod mod = _mods[i];
                Color barCol = mod.IsGold ? ColGold : ColCyan;
                double pctVal = mod.RatioFn(st) * mp;
                int pctNum = (int)Math.Round(pctVal * 100.0);

                FormattedText ftName = MakeText(mod.Name, _monoSmall, 10.5, ColSlateText, a * 0.92);
                dc.DrawText(ftName, new Point(leftRect.Left + 16.0, rowY));

                string rightLbl = string.Format(CultureInfo.InvariantCulture, "{0} · {1}%", mod.BadgeFn(st), pctNum);
                FormattedText ftBadge = MakeText(rightLbl, _monoSmall, 10.0, barCol, a);
                dc.DrawText(ftBadge, new Point(leftRect.Right - 16.0 - ftBadge.Width, rowY));

                double barW = leftRect.Width - 32.0;
                SolidColorBrush track = new SolidColorBrush(Color.FromArgb(ScaleAlpha(110, a), 30, 41, 59));
                track.Freeze();
                dc.DrawRectangle(track, null, new Rect(leftRect.Left + 16.0, rowY + 17.0, barW, 5.0));

                SolidColorBrush fillB = new SolidColorBrush(WithAlpha(barCol, 235, a));
                fillB.Freeze();
                dc.DrawRectangle(fillB, null, new Rect(leftRect.Left + 16.0, rowY + 17.0, Math.Max(3.0, barW * pctVal), 5.0));
                rowY += 36.0;
            }

            // Left Wing: 24-Bar Acoustic Matrix Equalizer
            double eqY = rowY + 6.0;
            FormattedText ftEq = MakeText("ACOUSTIC MATRIX", _monoSmall, 9.5, ColMuted, a * 0.85);
            dc.DrawText(ftEq, new Point(leftRect.Left + 16.0, eqY));
            double eqBaseY = eqY + 52.0;
            double eqBarW = (leftRect.Width - 32.0) / 24.0;
            for (int b = 0; b < 24; b++)
            {
                double idle = 0.14 + 0.12 * Math.Sin(t * 5.0 + b * 0.6);
                double voiceBar = env * (0.45 + 0.55 * Math.Abs(Math.Sin(b * 0.85 + t * 13.0)));
                double bh = Math.Max(3.0, 32.0 * Math.Min(1.0, idle + voiceBar));
                SolidColorBrush eqB = new SolidColorBrush(WithAlpha(b % 4 == 0 ? ColGold : ColCyanBright, 215, a));
                eqB.Freeze();
                dc.DrawRectangle(eqB, null, new Rect(leftRect.Left + 16.0 + b * eqBarW, eqBaseY - bh, Math.Max(2.0, eqBarW - 2.5), bh));
            }

            // Left Wing: Host Memory / Disk Big Readout
            double memY = eqBaseY + 14.0;
            FormattedText ftMemHdr = MakeText("MEMORY · STORAGE", _monoSmall, 9.5, ColMuted, a * 0.85);
            dc.DrawText(ftMemHdr, new Point(leftRect.Left + 16.0, memY));
            string memVal = string.Format(CultureInfo.InvariantCulture, "{0:0.0} / {1:0.0} GB", st.MemUsedGb, st.MemTotalGb);
            FormattedText ftMemVal = MakeText(memVal, _uiBold, 22.0, ColGold, a);
            dc.DrawText(ftMemVal, new Point(leftRect.Left + 16.0, memY + 16.0));
            string diskVal = string.Format(CultureInfo.InvariantCulture, "FREE {0} GB", st.DiskFreeGb);
            FormattedText ftDisk = MakeText(diskVal, _monoFont, 11.5, ColCyanBright, a * 0.90);
            dc.DrawText(ftDisk, new Point(leftRect.Right - 16.0 - ftDisk.Width, memY + 24.0));

            // RIGHT WING: SYSTEM CLOCK & MISSIONS
            Rect rightRect = new Rect(rx, wingTop, wingW, wingH);
            DrawChamferRect(dc, rightRect, 12.0, panelFill, panelBorder);
            DrawPanelHeader(dc, rightRect, "SYSTEM CLOCK", a);

            DateTime now = DateTime.Now;
            string timeMain = now.ToString("HH:mm:ss", _koCulture);
            string msStr = now.ToString(".ff", _koCulture);
            string dateStr = now.ToString("yyyy.MM.dd (ddd) // \\K\\S\\T", _koCulture);

            FormattedText ftTime = MakeText(timeMain, _chronoFont, 34.0, Color.FromRgb(248, 250, 252), a);
            dc.DrawText(ftTime, new Point(rightRect.Left + 16.0, rightRect.Top + 42.0));
            FormattedText ftMs = MakeText(msStr, _monoFont, 15.0, ColGold, a);
            dc.DrawText(ftMs, new Point(rightRect.Left + 18.0 + ftTime.Width, rightRect.Top + 57.0));
            FormattedText ftDate = MakeText(dateStr, _monoSmall, 10.5, ColCyanBright, a * 0.88);
            dc.DrawText(ftDate, new Point(rightRect.Left + 16.0, rightRect.Top + 86.0));

            // Right Wing: Live Signal Wave Curve
            double waveTop = rightRect.Top + 114.0;
            FormattedText ftSig = MakeText("SIGNAL WAVE // TELEMETRY", _monoSmall, 9.5, ColMuted, a * 0.85);
            dc.DrawText(ftSig, new Point(rightRect.Left + 16.0, waveTop));
            DrawSignalWave(dc, rightRect.Left + 16.0, waveTop + 34.0, rightRect.Width - 32.0, 14.0, t, env, a);

            // Right Wing: 3 Mission Stat Rows (Concept 1 gold/cyan contrast)
            string[] mTags = { "TODAY SCHEDULE", "ACTIVE MISSIONS", "CALL REVIEW QUEUE" };
            string[] mLabels = { "오늘 구글 일정", "진행 중인 할 일", "미확인 통화 결산" };
            int[] mCounts = { st.TodayEvents, st.ActiveTodos, st.PendingCalls };
            Color[] mCols = { ColCyan, ColGold, st.PendingCalls > 0 ? ColGold : ColEmerald };

            double my = waveTop + 62.0;
            for (int i = 0; i < 3; i++)
            {
                Rect mr = new Rect(rightRect.Left + 14.0, my + i * 62.0, rightRect.Width - 28.0, 54.0);
                SolidColorBrush mFill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(140, a), 11, 21, 40));
                mFill.Freeze();
                Pen mBorder = new Pen(new SolidColorBrush(WithAlpha(mCols[i], 115, a)), 1.0);
                mBorder.Freeze();
                DrawChamferRect(dc, mr, 7.0, mFill, mBorder);

                FormattedText mt = MakeText(mTags[i], _monoSmall, 9.0, ColMuted, a * 0.88);
                dc.DrawText(mt, new Point(mr.Left + 12.0, mr.Top + 8.0));
                FormattedText ml = MakeText(mLabels[i], _uiBold, 13.0, ColSlateText, a);
                dc.DrawText(ml, new Point(mr.Left + 12.0, mr.Top + 23.0));

                string valTxt = string.Format(CultureInfo.InvariantCulture, "{0:00}", mCounts[i]);
                FormattedText mv = MakeText(valTxt, _uiBold, 22.0, mCols[i], a);
                dc.DrawText(mv, new Point(mr.Right - 14.0 - mv.Width, mr.Top + 12.0));
            }

            dc.Pop();
        }

        private void DrawPanelHeader(DrawingContext dc, Rect panel, string title, double a)
        {
            FormattedText ft = MakeText(title, _monoSmall, 10.5, ColCyanBright, a * 0.92);
            dc.DrawText(ft, new Point(panel.Left + 16.0, panel.Top + 13.0));

            SolidColorBrush pipCyan = new SolidColorBrush(WithAlpha(ColCyan, 240, a));
            pipCyan.Freeze();
            SolidColorBrush pipGold = new SolidColorBrush(WithAlpha(ColGold, 240, a));
            pipGold.Freeze();
            dc.DrawEllipse(pipCyan, null, new Point(panel.Right - 30.0, panel.Top + 19.0), 3.0, 3.0);
            dc.DrawEllipse(pipGold, null, new Point(panel.Right - 18.0, panel.Top + 19.0), 3.0, 3.0);

            Pen div = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 75, a)), 1.0);
            div.Freeze();
            dc.DrawLine(div, new Point(panel.Left + 14.0, panel.Top + 33.0), new Point(panel.Right - 14.0, panel.Top + 33.0));
        }

        private static void DrawSignalWave(DrawingContext dc, double x, double midY, double width, double amp, double t, float env, double a)
        {
            StreamGeometry sg = new StreamGeometry();
            using (StreamGeometryContext ctx = sg.Open())
            {
                int steps = 48;
                for (int i = 0; i <= steps; i++)
                {
                    double nx = i / (double)steps;
                    double px = x + nx * width;
                    double envWindow = Math.Sin(Math.PI * nx);
                    double wave = Math.Sin(nx * 14.0 - t * 6.5) * 0.6 + Math.Sin(nx * 27.0 + t * 9.0) * 0.4;
                    double py = midY + wave * amp * envWindow * (0.45 + env * 0.95);
                    if (i == 0) ctx.BeginFigure(new Point(px, py), false, false);
                    else ctx.LineTo(new Point(px, py), true, false);
                }
            }
            sg.Freeze();
            Pen p = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 210, a)), 1.4);
            p.Freeze();
            dc.DrawGeometry(null, p, sg);
        }

        private void DrawCenterCommandplate(DrawingContext dc, double cx, double topY, double t, double alpha, BootStatusData st, float env)
        {
            double tp = EaseOutCubic((t - T_WINGS) / 0.45);
            double a = alpha * tp;
            if (a <= 0.01) return;

            FormattedText glowTitle = MakeText("J . A . R . V . I . S .", _uiBold, 34.0, ColCyan, a * 0.45);
            dc.DrawText(glowTitle, new Point(cx - glowTitle.Width * 0.5, topY + 1.5));

            FormattedText mainTitle = MakeText("J . A . R . V . I . S .", _uiBold, 34.0, Color.FromRgb(240, 249, 255), a);
            dc.DrawText(mainTitle, new Point(cx - mainTitle.Width * 0.5, topY));

            // Horizontal reflection flare bar below J.A.R.V.I.S.
            double lineW = 310.0;
            LinearGradientBrush refFlare = new LinearGradientBrush();
            refFlare.StartPoint = new Point(0, 0);
            refFlare.EndPoint = new Point(1, 0);
            refFlare.GradientStops.Add(new GradientStop(Color.FromArgb(0, 56, 189, 248), 0.0));
            refFlare.GradientStops.Add(new GradientStop(WithAlpha(ColCyanBright, 210, a), 0.5));
            refFlare.GradientStops.Add(new GradientStop(Color.FromArgb(0, 56, 189, 248), 1.0));
            refFlare.Freeze();
            dc.DrawRectangle(refFlare, null, new Rect(cx - lineW * 0.5, topY + 48.0, lineW, 2.0));

            if (t >= 1.55)
            {
                double gp = EaseOutCubic((t - 1.55) / 0.45);
                double ga = alpha * gp;
                double slideY = (1.0 - gp) * 10.0;

                string greet = string.Format("SYSTEMS ONLINE  //  어서 오십시오, {0}", st.OwnerTitle);
                FormattedText ftGreet = MakeText(greet, _uiBold, 17.5, Color.FromRgb(248, 250, 252), ga);
                double plateW = Math.Max(360.0, ftGreet.Width + 66.0);
                Rect plate = new Rect(cx - plateW * 0.5, topY + 62.0 + slideY, plateW, 44.0);

                SolidColorBrush pFill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(185, ga), 8, 17, 34));
                pFill.Freeze();
                Pen pPen = new Pen(new SolidColorBrush(WithAlpha(ColGold, 200, ga)), 1.25);
                pPen.Freeze();
                DrawChamferRect(dc, plate, 10.0, pFill, pPen);

                dc.DrawText(ftGreet, new Point(cx - ftGreet.Width * 0.5, plate.Top + (plate.Height - ftGreet.Height) * 0.5));
            }
        }

        private void DrawDockedTacticalPill(DrawingContext dc, Rect pill, double alpha, BootStatusData st)
        {
            SolidColorBrush fill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(232, alpha), 6, 13, 26));
            fill.Freeze();
            Pen border = new Pen(new SolidColorBrush(WithAlpha(ColCyan, 175, alpha)), 1.35);
            border.Freeze();
            DrawChamferRect(dc, pill, 10.0, fill, border);

            SolidColorBrush goldBar = new SolidColorBrush(WithAlpha(ColGold, 240, alpha));
            goldBar.Freeze();
            dc.DrawRectangle(goldBar, null, new Rect(pill.Left, pill.Top + 14.0, 3.5, pill.Height - 28.0));

            FormattedText topLine = MakeText("◆ J.A.R.V.I.S. SINGULARITY // NOMINAL", _monoSmall, 10.0, ColEmerald, alpha * 0.95);
            dc.DrawText(topLine, new Point(pill.Left + 16.0, pill.Top + 13.0));

            string greet = string.Format("어서 오십시오, {0}", st.OwnerTitle);
            FormattedText bottomLine = MakeText(greet, _uiBold, 14.5, Color.FromRgb(248, 250, 252), alpha);
            dc.DrawText(bottomLine, new Point(pill.Left + 16.0, pill.Top + 32.0));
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
