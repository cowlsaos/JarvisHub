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

    public class HudDiagLine
    {
        public string Label;
        public Func<BootStatusData, string> StatusFn;
        public Func<BootStatusData, Color> AccentFn;
        public bool IsSummary;

        public HudDiagLine(string label, Func<BootStatusData, string> statusFn, Color accent, bool isSummary)
        {
            Label = label;
            StatusFn = statusFn;
            AccentFn = delegate(BootStatusData s) { return accent; };
            IsSummary = isSummary;
        }

        public HudDiagLine(string label, Func<BootStatusData, string> statusFn, Func<BootStatusData, Color> accentFn, bool isSummary)
        {
            Label = label;
            StatusFn = statusFn;
            AccentFn = accentFn;
            IsSummary = isSummary;
        }
    }

    public class HudCanvas : FrameworkElement
    {
        private const double T_DOCK_START = 6.85;
        private const double T_DOCK_END = 7.65;
        private const double T_FADE_START = 10.60;
        private const double T_EXIT = 11.45;

        private readonly Stopwatch _sw = new Stopwatch();
        private readonly SoundPlayer _player;
        private readonly CultureInfo _koCulture = CultureInfo.GetCultureInfo("ko-KR");
        private readonly Typeface _uiFont = new Typeface(new FontFamily("Malgun Gothic, Segoe UI"), FontStyles.Normal, FontWeights.Normal, FontStretches.Normal);
        private readonly Typeface _uiBold = new Typeface(new FontFamily("Malgun Gothic, Segoe UI"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
        private readonly Typeface _monoFont = new Typeface(new FontFamily("Consolas, Malgun Gothic"), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal);
        private readonly Typeface _clockFont = new Typeface(new FontFamily("Segoe UI Light, Segoe UI"), FontStyles.Normal, FontWeights.Light, FontStretches.Normal);

        private volatile BootStatusData _status;
        private double _timeOffset = 0.0;
        private bool _closingStarted = false;
        private Rect _pillRect = Rect.Empty;
        private readonly HudDiagLine[] _lines;

        public HudCanvas(BootStatusData initialStatus, string wavPath)
        {
            _status = initialStatus;
            _lines = new HudDiagLine[]
            {
                new HudDiagLine("음성 · LIVE API 엔진", delegate(BootStatusData s) { return "ONLINE"; }, Color.FromRgb(56, 189, 248), false),
                new HudDiagLine("FASTER-WHISPER · GEMINI", delegate(BootStatusData s) { return s.Whisper; }, Color.FromRgb(52, 211, 153), false),
                new HudDiagLine("HERMES 자비스 코어", delegate(BootStatusData s) { return s.Hermes; }, Color.FromRgb(56, 189, 248), false),
                new HudDiagLine("CLAUDE 링크", delegate(BootStatusData s) { return s.ClaudeLabel; }, Color.FromRgb(125, 211, 252), false),
                new HudDiagLine("네트워크 드라이브 연결", delegate(BootStatusData s) { return s.Nas; }, delegate(BootStatusData s) { return s.Nas == "CONNECTED" ? Color.FromRgb(52, 211, 153) : Color.FromRgb(251, 191, 36); }, false),
                new HudDiagLine("메모리", delegate(BootStatusData s) { return string.Format(CultureInfo.InvariantCulture, "{0:0.0} / {1:0.0} GB   OK", s.MemUsedGb, s.MemTotalGb); }, Color.FromRgb(148, 226, 255), false),
                new HudDiagLine("디스크 여유", delegate(BootStatusData s) { return string.Format(CultureInfo.InvariantCulture, "{0} GB   OK", s.DiskFreeGb); }, Color.FromRgb(148, 226, 255), false),
                new HudDiagLine("모든 시스템 정상 가동", delegate(BootStatusData s) { return ""; }, Color.FromRgb(110, 231, 183), true)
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

        private FormattedText MakeText(string text, Typeface tf, double size, Color color, double alphaFactor)
        {
            Brush b = new SolidColorBrush(Color.FromArgb(ScaleAlpha(color.A, alphaFactor), color.R, color.G, color.B));
            b.Freeze();
            double dpi = 1.0;
            try
            {
                dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;
            }
            catch { dpi = 1.0; }
            return new FormattedText(text, _koCulture, FlowDirection.LeftToRight, tf, size, b, dpi);
        }

        protected override void OnRender(DrawingContext dc)
        {
            double w = ActualWidth;
            double h = ActualHeight;
            if (w <= 0 || h <= 0) return;

            double t = ElapsedSeconds;
            BootStatusData st = _status;

            double bgFadeIn = EaseOutCubic(t / 0.45);
            double dockProgress = t <= T_DOCK_START ? 0.0 : EaseInOutCubic((t - T_DOCK_START) / (T_DOCK_END - T_DOCK_START));
            double fullAlpha = bgFadeIn * (1.0 - dockProgress);
            double pillAlpha = dockProgress * (t >= T_FADE_START ? (1.0 - Clamp01((t - T_FADE_START) / (T_EXIT - T_FADE_START))) : 1.0);

            // Fullscreen translucent overlay + ambient radial spotlight
            byte backdropAlpha = ScaleAlpha(196, fullAlpha);
            if (backdropAlpha > 0)
            {
                SolidColorBrush dimBrush = new SolidColorBrush(Color.FromArgb(backdropAlpha, 4, 10, 20));
                dimBrush.Freeze();
                dc.DrawRectangle(dimBrush, null, new Rect(0, 0, w, h));

                RadialGradientBrush centerGlow = new RadialGradientBrush(
                    Color.FromArgb(ScaleAlpha(64, fullAlpha), 14, 116, 144),
                    Color.FromArgb(0, 4, 10, 20)
                );
                centerGlow.GradientOrigin = new Point(0.5, 0.44);
                centerGlow.Center = new Point(0.5, 0.44);
                centerGlow.RadiusX = 0.45;
                centerGlow.RadiusY = 0.45;
                centerGlow.Freeze();
                dc.DrawRectangle(centerGlow, null, new Rect(0, 0, w, h));
            }

            // Compute Arc Reactor target geometry (interpolates from screen center into bottom-right mini HUD pill)
            Rect work = SystemParameters.WorkArea;
            double pillW = 352.0;
            double pillH = 66.0;
            double pillX = Math.Max(16.0, work.Right - pillW - 18.0);
            double pillY = Math.Max(16.0, work.Bottom - pillH - 16.0);
            _pillRect = new Rect(pillX, pillY, pillW, pillH);

            double startCx = w * 0.5;
            double startCy = h * 0.43;
            double startRadius = Math.Min(w, h) * 0.165;
            if (startRadius < 130.0) startRadius = 130.0;
            if (startRadius > 195.0) startRadius = 195.0;

            double endCx = pillX + pillW - 34.0;
            double endCy = pillY + pillH * 0.5;
            double endRadius = 21.0;

            double curCx = startCx + (endCx - startCx) * dockProgress;
            double curCy = startCy + (endCy - startCy) * dockProgress;
            double curRadius = startRadius + (endRadius - startRadius) * dockProgress;
            double reactorAlpha = bgFadeIn * (t >= T_FADE_START ? (1.0 - Clamp01((t - T_FADE_START) / (T_EXIT - T_FADE_START))) : 1.0);

            // Top-Left Diagnostic Checklist
            if (fullAlpha > 0.01)
            {
                DrawTopLeftDiagnostics(dc, t, fullAlpha, st);
                DrawTopRightClock(dc, w, t, fullAlpha, st);
            }

            // Bottom-Right Mini HUD Pill during and after dock transition
            if (pillAlpha > 0.01)
            {
                DrawMiniHudPill(dc, _pillRect, pillAlpha, st);
            }

            // Arc Reactor (always renders smoothly during both fullscreen & docked mini-HUD)
            if (reactorAlpha > 0.01)
            {
                DrawArcReactor(dc, curCx, curCy, curRadius, t, reactorAlpha);
            }

            // Center Typography (J A R V I S + greeting)
            if (fullAlpha > 0.01)
            {
                DrawCenterBranding(dc, startCx, startCy + startRadius + 24.0, t, fullAlpha, st);
            }
        }

        private void DrawTopLeftDiagnostics(DrawingContext dc, double t, double fullAlpha, BootStatusData st)
        {
            double x = 58.0;
            double y = 72.0;

            double hdrAlpha = fullAlpha * Clamp01(t / 0.35);
            if (hdrAlpha > 0.01)
            {
                FormattedText hdr = MakeText("JARVIS  ·  BOOT SEQUENCE", _monoFont, 13.5, Color.FromRgb(148, 226, 255), hdrAlpha * 0.92);
                dc.DrawText(hdr, new Point(x, y));

                double lineW = 360.0 * EaseOutCubic(t / 0.45);
                Pen divPen = new Pen(new SolidColorBrush(Color.FromArgb(ScaleAlpha(130, hdrAlpha), 56, 189, 248)), 1.0);
                divPen.Freeze();
                dc.DrawLine(divPen, new Point(x, y + 25.0), new Point(x + lineW, y + 25.0));
            }

            double rowY = y + 40.0;
            for (int i = 0; i < _lines.Length; i++)
            {
                double startSec = 0.32 + i * 0.25;
                if (t < startSec) continue;
                double p = EaseOutCubic((t - startSec) / 0.22);
                double a = fullAlpha * p;
                double slideX = (1.0 - p) * -10.0;

                HudDiagLine line = _lines[i];
                string statusText = line.StatusFn(st);
                string prefix = line.IsSummary ? "> " : "> ";
                string leftText = prefix + line.Label;

                if (line.IsSummary)
                {
                    FormattedText ft = MakeText(leftText, _monoFont, 13.5, Color.FromRgb(167, 243, 208), a);
                    dc.DrawText(ft, new Point(x + slideX, rowY + 4.0));
                }
                else
                {
                    string dots = "  ....................................";
                    string combinedLeft = leftText + dots;
                    if (combinedLeft.Length > 34) combinedLeft = combinedLeft.Substring(0, 34);
                    FormattedText ftLeft = MakeText(combinedLeft + " ", _monoFont, 12.5, Color.FromRgb(203, 213, 225), a * 0.88);
                    dc.DrawText(ftLeft, new Point(x + slideX, rowY));

                    FormattedText ftStatus = MakeText(statusText, _monoFont, 12.5, line.AccentFn(st), a);
                    dc.DrawText(ftStatus, new Point(x + slideX + 270.0, rowY));
                }
                rowY += 23.0;
            }
        }

        private void DrawTopRightClock(DrawingContext dc, double w, double t, double fullAlpha, BootStatusData st)
        {
            double a = fullAlpha * EaseOutCubic((t - 0.15) / 0.45);
            if (a <= 0.01) return;

            DateTime now = DateTime.Now;
            string timeStr = now.ToString("HH:mm", _koCulture);
            string dateStr = now.ToString("yyyy.MM.dd  dddd", _koCulture);

            double rightMargin = w - 60.0;
            double topY = 54.0;

            FormattedText ftTime = MakeText(timeStr, _clockFont, 64.0, Color.FromRgb(241, 245, 249), a * 0.96);
            dc.DrawText(ftTime, new Point(rightMargin - ftTime.Width, topY));

            FormattedText ftDate = MakeText(dateStr, _uiFont, 14.0, Color.FromRgb(148, 226, 255), a * 0.88);
            dc.DrawText(ftDate, new Point(rightMargin - ftDate.Width, topY + 76.0));

            if (t >= 2.20)
            {
                double nomA = a * EaseOutCubic((t - 2.20) / 0.30);
                FormattedText ftNom = MakeText("● ALL SYSTEMS NOMINAL", _monoFont, 12.0, Color.FromRgb(52, 211, 153), nomA);
                dc.DrawText(ftNom, new Point(rightMargin - ftNom.Width, topY + 100.0));
            }
        }

        private void DrawCenterBranding(DrawingContext dc, double cx, double topY, double t, double fullAlpha, BootStatusData st)
        {
            double titleA = fullAlpha * EaseOutCubic((t - 0.45) / 0.55);
            if (titleA > 0.01)
            {
                FormattedText glowTitle = MakeText("J   A   R   V   I   S", _uiBold, 34.0, Color.FromRgb(56, 189, 248), titleA * 0.45);
                dc.DrawText(glowTitle, new Point(cx - glowTitle.Width * 0.5, topY + 1.5));

                FormattedText mainTitle = MakeText("J   A   R   V   I   S", _uiBold, 34.0, Color.FromRgb(165, 243, 252), titleA);
                dc.DrawText(mainTitle, new Point(cx - mainTitle.Width * 0.5, topY));

                FormattedText sub = MakeText(st.Subtitle, _uiFont, 13.0, Color.FromRgb(148, 163, 184), titleA * 0.90);
                dc.DrawText(sub, new Point(cx - sub.Width * 0.5, topY + 46.0));
            }

            if (t >= 2.40)
            {
                double p = EaseOutCubic((t - 2.40) / 0.50);
                double greetA = fullAlpha * p;
                double slideY = (1.0 - p) * 10.0;
                string greet = string.Format("어서 오십시오, {0}", st.OwnerTitle);
                FormattedText ftGreet = MakeText(greet, _uiBold, 26.0, Color.FromRgb(248, 250, 252), greetA);
                dc.DrawText(ftGreet, new Point(cx - ftGreet.Width * 0.5, topY + 76.0 + slideY));

                if (t >= 2.85)
                {
                    double infoP = EaseOutCubic((t - 2.85) / 0.45);
                    string brief = string.Format("오늘 일정 {0}건  ·  진행 할 일 {1}건  ·  미확인 통화결산 {2}건", st.TodayEvents, st.ActiveTodos, st.PendingCalls);
                    FormattedText ftBrief = MakeText(brief, _uiFont, 13.0, Color.FromRgb(125, 211, 252), fullAlpha * infoP * 0.90);
                    dc.DrawText(ftBrief, new Point(cx - ftBrief.Width * 0.5, topY + 116.0 + slideY * 0.5));
                }
            }
        }

        private void DrawMiniHudPill(DrawingContext dc, Rect pill, double alpha, BootStatusData st)
        {
            SolidColorBrush fill = new SolidColorBrush(Color.FromArgb(ScaleAlpha(226, alpha), 7, 17, 31));
            fill.Freeze();
            Pen border = new Pen(new SolidColorBrush(Color.FromArgb(ScaleAlpha(160, alpha), 56, 189, 248)), 1.25);
            border.Freeze();
            dc.DrawRoundedRectangle(fill, border, pill, 14.0, 14.0);

            FormattedText topLine = MakeText("● AI 대기중  ·  ALL SYSTEMS NOMINAL", _monoFont, 10.5, Color.FromRgb(52, 211, 153), alpha * 0.95);
            dc.DrawText(topLine, new Point(pill.X + 16.0, pill.Y + 13.0));

            string greet = string.Format("어서 오십시오, {0}", st.OwnerTitle);
            FormattedText bottomLine = MakeText(greet, _uiBold, 14.5, Color.FromRgb(241, 245, 249), alpha);
            dc.DrawText(bottomLine, new Point(pill.X + 16.0, pill.Y + 32.0));
        }

        private void DrawArcReactor(DrawingContext dc, double cx, double cy, double r, double t, double alpha)
        {
            double appear = EaseOutCubic(t / 0.65);
            double curR = r * (0.72 + 0.28 * appear);
            double a = alpha * appear;

            // Core ambient glow
            double pulse = 0.88 + 0.12 * Math.Sin(t * 4.2);
            RadialGradientBrush coreGlow = new RadialGradientBrush(
                Color.FromArgb(ScaleAlpha(235, a * pulse), 224, 247, 255),
                Color.FromArgb(0, 6, 182, 212)
            );
            coreGlow.GradientStops.Add(new GradientStop(Color.FromArgb(ScaleAlpha(235, a * pulse), 224, 247, 255), 0.0));
            coreGlow.GradientStops.Add(new GradientStop(Color.FromArgb(ScaleAlpha(190, a * pulse), 56, 189, 248), 0.34));
            coreGlow.GradientStops.Add(new GradientStop(Color.FromArgb(ScaleAlpha(55, a * pulse), 6, 182, 212), 0.72));
            coreGlow.GradientStops.Add(new GradientStop(Color.FromArgb(0, 6, 182, 212), 1.0));
            coreGlow.Freeze();
            dc.DrawEllipse(coreGlow, null, new Point(cx, cy), curR * 0.42, curR * 0.42);

            // Bright crisp center orb
            RadialGradientBrush orb = new RadialGradientBrush(
                Color.FromArgb(ScaleAlpha(255, a), 255, 255, 255),
                Color.FromArgb(ScaleAlpha(210, a), 34, 211, 238)
            );
            orb.Freeze();
            dc.DrawEllipse(orb, null, new Point(cx, cy), curR * 0.135, curR * 0.135);

            // Ring 1: Outer Hairline Circle + 72 rotating ticks
            Pen thinCyan = new Pen(new SolidColorBrush(Color.FromArgb(ScaleAlpha(115, a), 56, 189, 248)), Math.Max(0.8, curR * 0.008));
            thinCyan.Freeze();
            dc.DrawEllipse(null, thinCyan, new Point(cx, cy), curR * 0.98, curR * 0.98);

            double rot1 = t * 18.0;
            DrawTickRing(dc, cx, cy, curR * 0.90, curR * 0.96, 72, rot1, Color.FromArgb(ScaleAlpha(145, a), 103, 232, 249), Math.Max(0.8, curR * 0.009));

            // Ring 2: Dashed segmented ring rotating counter-clockwise
            double rot2 = -t * 28.0;
            DrawArcSegments(dc, cx, cy, curR * 0.78, 24, 9.0, rot2, Color.FromArgb(ScaleAlpha(210, a), 34, 211, 238), Math.Max(1.6, curR * 0.036));

            // Ring 3: 3 thick glowing power arcs
            double rot3 = t * 42.0;
            DrawArcSegments(dc, cx, cy, curR * 0.61, 3, 72.0, rot3, Color.FromArgb(ScaleAlpha(65, a), 56, 189, 248), Math.Max(3.5, curR * 0.095));
            DrawArcSegments(dc, cx, cy, curR * 0.61, 3, 72.0, rot3, Color.FromArgb(ScaleAlpha(220, a), 103, 232, 249), Math.Max(2.2, curR * 0.048));

            // Ring 4: 90 fine telemetry micro-ticks
            double rot4 = -t * 14.0;
            DrawTickRing(dc, cx, cy, curR * 0.45, curR * 0.495, 60, rot4, Color.FromArgb(ScaleAlpha(170, a), 165, 243, 252), Math.Max(0.8, curR * 0.008));

            // Ring 5: Inner containment ring with 6 glowing nodes
            Pen innerRingPen = new Pen(new SolidColorBrush(Color.FromArgb(ScaleAlpha(185, a), 56, 189, 248)), Math.Max(1.1, curR * 0.015));
            innerRingPen.Freeze();
            dc.DrawEllipse(null, innerRingPen, new Point(cx, cy), curR * 0.34, curR * 0.34);

            SolidColorBrush nodeBrush = new SolidColorBrush(Color.FromArgb(ScaleAlpha(235, a), 224, 247, 255));
            nodeBrush.Freeze();
            double rot5 = t * 55.0;
            double nodeR = Math.Max(1.5, curR * 0.024);
            for (int i = 0; i < 6; i++)
            {
                double rad = (rot5 + i * 60.0) * Math.PI / 180.0;
                double nx = cx + Math.Cos(rad) * curR * 0.34;
                double ny = cy + Math.Sin(rad) * curR * 0.34;
                dc.DrawEllipse(nodeBrush, null, new Point(nx, ny), nodeR, nodeR);
            }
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
                dc.DrawLine(p, new Point(cx + cos * rIn, cy + sin * rIn), new Point(cx + cos * rOut, cy + sin * rOut));
            }
        }

        private static void DrawArcSegments(DrawingContext dc, double cx, double cy, double r, int count, double sweepDeg, double offsetDeg, Color color, double thickness)
        {
            Pen p = new Pen(new SolidColorBrush(color), thickness);
            p.StartLineCap = PenLineCap.Flat;
            p.EndLineCap = PenLineCap.Flat;
            p.Freeze();

            double step = 360.0 / count;
            for (int i = 0; i < count; i++)
            {
                double a1 = (offsetDeg + i * step) * Math.PI / 180.0;
                double a2 = (offsetDeg + i * step + sweepDeg) * Math.PI / 180.0;
                Point startPt = new Point(cx + Math.Cos(a1) * r, cy + Math.Sin(a1) * r);
                Point endPt = new Point(cx + Math.Cos(a2) * r, cy + Math.Sin(a2) * r);

                PathGeometry geom = new PathGeometry();
                PathFigure fig = new PathFigure();
                fig.StartPoint = startPt;
                fig.IsClosed = false;
                fig.IsFilled = false;
                ArcSegment seg = new ArcSegment(endPt, new Size(r, r), 0.0, sweepDeg > 180.0, SweepDirection.Clockwise, true);
                fig.Segments.Add(seg);
                geom.Figures.Add(fig);
                geom.Freeze();
                dc.DrawGeometry(null, p, geom);
            }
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

            HudCanvas canvas = new HudCanvas(initial, wavPath);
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
