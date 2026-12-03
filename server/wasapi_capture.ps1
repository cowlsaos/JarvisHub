param(
  [Parameter(Mandatory)][string]$OutDir,
  [Parameter(Mandatory)][string]$StopFlag
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$cs = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class WasapiOmniRecorder
{
    private const int CLSCTX_ALL = 23;
    private const int AUDCLNT_SHAREMODE_SHARED = 0;
    private const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
    private const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
    private const int AUDCLNT_S_BUFFER_EMPTY = 0x08890001;
    private const int AUDCLNT_E_DEVICE_INVALIDATED = unchecked((int)0x88890004);
    private const int DEVICE_STATE_ACTIVE = 1;
    private const int TARGET_RATE = 48000;

    private static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
    private static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
    private static readonly Guid SUBTYPE_PCM = new Guid("00000001-0000-0010-8000-00aa00389b71");
    private static readonly Guid SUBTYPE_IEEE_FLOAT = new Guid("00000003-0000-0010-8000-00aa00389b71");
    private static readonly Guid PKEY_FMTID_FRIENDLY = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0");

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumeratorComObject { }

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IMMDeviceCollection ppDevices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
    }

    [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out uint pcDevices);
        [PreserveSig] int Item(uint nDevice, out IMMDevice ppDevice);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
        [PreserveSig] int OpenPropertyStore(int stgmAccess, out IPropertyStore ppProperties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
        [PreserveSig] int GetState(out int pdwState);
    }

    [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        [PreserveSig] int GetCount(out uint cProps);
        [PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
        [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROPERTYKEY { public Guid fmtid; public uint pid; }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROPVARIANT
    {
        public ushort vt;
        public ushort r1, r2, r3;
        public IntPtr p;
        public int p2;
    }

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PROPVARIANT pvar);

    [Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr audioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint pNumBufferFrames);
        [PreserveSig] int GetStreamLatency(out long phnsLatency);
        [PreserveSig] int GetCurrentPadding(out uint pNumPaddingFrames);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
        [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
        [PreserveSig] int ReleaseBuffer(uint numFramesRead);
        [PreserveSig] int GetNextPacketSize(out uint pNumFramesInNextPacket);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WAVEFORMATEX
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    private sealed class RenderTap
    {
        public readonly string Id;
        public readonly string FriendlyName;
        public readonly object Sync = new object();
        public readonly List<float> Queue = new List<float>(4800);
        public volatile bool Running = true;
        public long LastPacketMs = -1;
        public double LastRms = 0;
        public bool Draining = false;

        public RenderTap(string id, string friendlyName)
        {
            Id = id;
            FriendlyName = friendlyName;
        }

        public void Push(float[] samples, double rms, long nowMs)
        {
            lock (Sync)
            {
                if (Queue.Count > 24000)
                {
                    Queue.RemoveRange(0, Queue.Count - 24000);
                }
                Queue.AddRange(samples);
                LastPacketMs = nowMs;
                LastRms = rms;
            }
        }

        public void MarkSilent(long nowMs)
        {
            lock (Sync)
            {
                LastRms = 0;
                if (LastPacketMs < 0) LastPacketMs = nowMs;
            }
        }

        public void PopInto(float[] acc, int count, long nowMs)
        {
            lock (Sync)
            {
                bool stale = (LastPacketMs >= 0 && (nowMs - LastPacketMs) > 80);
                if (!Draining)
                {
                    if (Queue.Count >= 1440 || (stale && Queue.Count > 0))
                    {
                        Draining = true;
                    }
                    else
                    {
                        return;
                    }
                }
                int n = Math.Min(count, Queue.Count);
                for (int i = 0; i < n; i++) acc[i] += Queue[i];
                if (n > 0) Queue.RemoveRange(0, n);
                if (Queue.Count == 0 && stale) Draining = false;
            }
        }
    }

    private static volatile bool _stop = false;
    private static volatile int _sysLevel = 0;
    private static volatile int _micLevel = 0;
    private static volatile string _sysStatus = "init";
    private static volatile string _micStatus = "init";
    private static volatile string _activeSysDev = "auto";
    private static volatile string _activeMicDev = "auto";
    private static volatile int _renderCount = 0;

    private static Stopwatch _sw;
    private static string _logPath;
    private static readonly object _logLock = new object();
    private static readonly object _tapsLock = new object();
    private static readonly Dictionary<string, RenderTap> _taps = new Dictionary<string, RenderTap>();

    private static void LogEvent(string msg)
    {
        try
        {
            if (string.IsNullOrEmpty(_logPath)) return;
            long ms = _sw != null ? _sw.ElapsedMilliseconds : 0;
            int totalSec = (int)(ms / 1000);
            string line = string.Format("[{0:D2}:{1:D2}] {2}", totalSec / 60, totalSec % 60, msg);
            lock (_logLock)
            {
                File.AppendAllText(_logPath, line + Environment.NewLine, Encoding.UTF8);
            }
        }
        catch { }
    }

    private static string GetFriendlyName(IMMDevice dev)
    {
        if (dev == null) return "알 수 없는 장치";
        IPropertyStore ps = null;
        try
        {
            if (dev.OpenPropertyStore(0, out ps) == 0 && ps != null)
            {
                var pk = new PROPERTYKEY { fmtid = PKEY_FMTID_FRIENDLY, pid = 14 };
                PROPVARIANT pv;
                if (ps.GetValue(ref pk, out pv) == 0)
                {
                    try
                    {
                        if (pv.vt == 31 && pv.p != IntPtr.Zero)
                        {
                            string s = Marshal.PtrToStringUni(pv.p);
                            if (!string.IsNullOrEmpty(s)) return s;
                        }
                    }
                    finally
                    {
                        PropVariantClear(ref pv);
                    }
                }
            }
        }
        catch { }
        finally
        {
            if (ps != null) try { Marshal.ReleaseComObject(ps); } catch { }
        }
        return "오디오 장치";
    }

    private static void ParseMixFormat(IntPtr pFormat, out int srcRate, out int srcCh, out int srcBits, out int blockAlign, out bool isFloat)
    {
        WAVEFORMATEX fmt = Marshal.PtrToStructure<WAVEFORMATEX>(pFormat);
        srcRate = (int)fmt.nSamplesPerSec;
        srcCh = (int)fmt.nChannels;
        srcBits = (int)fmt.wBitsPerSample;
        blockAlign = (int)fmt.nBlockAlign;
        isFloat = (fmt.wFormatTag == 3);
        if (fmt.wFormatTag == 0xFFFE && fmt.cbSize >= 22)
        {
            byte[] gb = new byte[16];
            Marshal.Copy(IntPtr.Add(pFormat, 24), gb, 0, 16);
            Guid sub = new Guid(gb);
            if (sub == SUBTYPE_IEEE_FLOAT) isFloat = true;
            else if (sub == SUBTYPE_PCM) isFloat = false;
            else isFloat = (srcBits == 32);
        }
    }

    private static float[] DecodeAndResampleMono48k(IntPtr pData, uint frames, int srcRate, int srcCh, int srcBits, int blockAlign, bool isFloat, float gain, ref double frac, out double rms)
    {
        float[] mono = new float[frames];
        int byteCount = (int)(frames * blockAlign);
        byte[] raw = new byte[byteCount];
        Marshal.Copy(pData, raw, 0, byteCount);

        double sumSq = 0;
        int bytesPerSample = Math.Max(1, srcBits / 8);
        for (int i = 0; i < frames; i++)
        {
            int frameOff = i * blockAlign;
            float sample = 0f;
            for (int c = 0; c < srcCh; c++)
            {
                int off = frameOff + c * bytesPerSample;
                if (isFloat && srcBits == 32)
                {
                    sample += BitConverter.ToSingle(raw, off);
                }
                else if (srcBits == 16)
                {
                    sample += BitConverter.ToInt16(raw, off) / 32768f;
                }
                else if (srcBits == 24)
                {
                    int val = raw[off] | (raw[off + 1] << 8) | ((sbyte)raw[off + 2] << 16);
                    sample += val / 8388608f;
                }
                else if (!isFloat && srcBits == 32)
                {
                    sample += BitConverter.ToInt32(raw, off) / 2147483648f;
                }
            }
            if (srcCh > 0) sample /= srcCh;
            sample *= gain;
            if (sample > 1f) sample = 1f; else if (sample < -1f) sample = -1f;
            mono[i] = sample;
            sumSq += sample * sample;
        }
        rms = frames > 0 ? Math.Sqrt(sumSq / frames) : 0;

        double ratio = (double)TARGET_RATE / Math.Max(1, srcRate);
        int outCount = (int)Math.Floor(frames * ratio + frac);
        if (outCount <= 0) return new float[0];
        float[] resampled = new float[outCount];
        for (int o = 0; o < outCount; o++)
        {
            double srcPos = o / ratio;
            int i0 = Math.Min((int)frames - 1, (int)srcPos);
            int i1 = Math.Min((int)frames - 1, i0 + 1);
            float t = (float)(srcPos - i0);
            resampled[o] = mono[i0] * (1f - t) + mono[i1] * t;
        }
        frac = (frames * ratio + frac) - outCount;
        return resampled;
    }

    private static void WriteWavHeader(BinaryWriter bw, int sampleRate, short channels, short bitsPerSample, int dataBytes)
    {
        bw.Seek(0, SeekOrigin.Begin);
        bw.Write(new char[] { 'R', 'I', 'F', 'F' });
        bw.Write(36 + dataBytes);
        bw.Write(new char[] { 'W', 'A', 'V', 'E' });
        bw.Write(new char[] { 'f', 'm', 't', ' ' });
        bw.Write(16);
        bw.Write((short)1);
        bw.Write(channels);
        bw.Write(sampleRate);
        bw.Write(sampleRate * channels * (bitsPerSample / 8));
        bw.Write((short)(channels * (bitsPerSample / 8)));
        bw.Write(bitsPerSample);
        bw.Write(new char[] { 'd', 'a', 't', 'a' });
        bw.Write(dataBytes);
    }

    private static void RunRenderTap(RenderTap tap)
    {
        try
        {
            for (int attempt = 0; attempt < 4 && !_stop; attempt++)
            {
                if (attempt > 0) Thread.Sleep(250);

                IMMDeviceEnumerator enumerator = null;
                IMMDevice device = null;
                IAudioClient audioClient = null;
                IAudioCaptureClient captureClient = null;
                IntPtr pFormat = IntPtr.Zero;
                bool keepRetrying = false;

                try
                {
                    enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                    int hr = enumerator.GetDevice(tap.Id, out device);
                    if (hr != 0 || device == null) break;

                    int devState = 0;
                    if (device.GetState(out devState) != 0 || devState != DEVICE_STATE_ACTIVE) break;

                    Guid iidAc = IID_IAudioClient;
                    object objClient;
                    hr = device.Activate(ref iidAc, CLSCTX_ALL, IntPtr.Zero, out objClient);
                    if (hr != 0 || objClient == null) { keepRetrying = true; continue; }
                    audioClient = (IAudioClient)objClient;

                    hr = audioClient.GetMixFormat(out pFormat);
                    if (hr != 0 || pFormat == null) { keepRetrying = true; continue; }

                    int srcRate, srcCh, srcBits, blockAlign;
                    bool isFloat;
                    ParseMixFormat(pFormat, out srcRate, out srcCh, out srcBits, out blockAlign, out isFloat);

                    hr = audioClient.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 10000000, 0, pFormat, IntPtr.Zero);
                    if (hr != 0) { keepRetrying = true; continue; }

                    Guid iidCap = IID_IAudioCaptureClient;
                    object objCap;
                    hr = audioClient.GetService(ref iidCap, out objCap);
                    if (hr != 0 || objCap == null) { keepRetrying = true; continue; }
                    captureClient = (IAudioCaptureClient)objCap;

                    hr = audioClient.Start();
                    if (hr != 0) { keepRetrying = true; continue; }

                    double frac = 0.0;
                    while (!_stop)
                    {
                        uint packetLen = 0;
                        hr = captureClient.GetNextPacketSize(out packetLen);
                        if (hr == AUDCLNT_E_DEVICE_INVALIDATED || hr != 0)
                        {
                            keepRetrying = true;
                            break;
                        }

                        if (packetLen == 0)
                        {
                            Thread.Sleep(8);
                            continue;
                        }

                        while (packetLen > 0 && !_stop)
                        {
                            IntPtr pData;
                            uint frames, bufFlags;
                            ulong devPos, qpcPos;
                            hr = captureClient.GetBuffer(out pData, out frames, out bufFlags, out devPos, out qpcPos);
                            if (hr == AUDCLNT_S_BUFFER_EMPTY)
                            {
                                captureClient.ReleaseBuffer(0);
                                hr = 0;
                                break;
                            }
                            if (hr != 0)
                            {
                                keepRetrying = true;
                                break;
                            }

                            try
                            {
                                bool silent = (bufFlags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
                                long nowMs = _sw.ElapsedMilliseconds;
                                if (!silent && frames > 0)
                                {
                                    double rms;
                                    float[] resampled = DecodeAndResampleMono48k(pData, frames, srcRate, srcCh, srcBits, blockAlign, isFloat, 1.0f, ref frac, out rms);
                                    if (resampled.Length > 0) tap.Push(resampled, rms, nowMs);
                                }
                                else
                                {
                                    tap.MarkSilent(nowMs);
                                }
                            }
                            finally
                            {
                                captureClient.ReleaseBuffer(frames);
                            }

                            hr = captureClient.GetNextPacketSize(out packetLen);
                            if (hr != 0)
                            {
                                keepRetrying = true;
                                break;
                            }
                        }

                        if (keepRetrying) break;
                    }

                    try { audioClient.Stop(); } catch { }
                    if (!keepRetrying) break;
                }
                catch
                {
                    keepRetrying = true;
                }
                finally
                {
                    if (pFormat != IntPtr.Zero) Marshal.FreeCoTaskMem(pFormat);
                    if (captureClient != null) try { Marshal.ReleaseComObject(captureClient); } catch { }
                    if (audioClient != null) try { Marshal.ReleaseComObject(audioClient); } catch { }
                    if (device != null) try { Marshal.ReleaseComObject(device); } catch { }
                    if (enumerator != null) try { Marshal.ReleaseComObject(enumerator); } catch { }
                }

                if (!keepRetrying) break;
            }
        }
        finally
        {
            tap.Running = false;
            LogEvent("출력 감시 종료: " + tap.FriendlyName);
        }
    }

    private static void ScanRenderEndpointsLoop()
    {
        IMMDeviceEnumerator en = null;
        try { en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject()); } catch { }

        while (!_stop)
        {
            if (en == null)
            {
                try { en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject()); } catch { Thread.Sleep(500); continue; }
            }

            IMMDeviceCollection col = null;
            try
            {
                if (en.EnumAudioEndpoints(0, DEVICE_STATE_ACTIVE, out col) == 0 && col != null)
                {
                    uint cnt = 0;
                    col.GetCount(out cnt);
                    int activeAlive = 0;
                    for (uint i = 0; i < cnt; i++)
                    {
                        IMMDevice dev = null;
                        try
                        {
                            if (col.Item(i, out dev) != 0 || dev == null) continue;
                            string id = null;
                            if (dev.GetId(out id) != 0 || string.IsNullOrEmpty(id)) continue;
                            string fname = GetFriendlyName(dev);

                            lock (_tapsLock)
                            {
                                RenderTap existing;
                                if (!_taps.TryGetValue(id, out existing) || !existing.Running)
                                {
                                    var tap = new RenderTap(id, fname);
                                    _taps[id] = tap;
                                    LogEvent("출력 장치 동시감시 연결: " + fname);
                                    var t = new Thread(() => RunRenderTap(tap)) { IsBackground = true };
                                    t.SetApartmentState(ApartmentState.MTA);
                                    t.Start();
                                }
                                activeAlive++;
                            }
                        }
                        catch { }
                        finally
                        {
                            if (dev != null) try { Marshal.ReleaseComObject(dev); } catch { }
                        }
                    }
                    _renderCount = activeAlive;
                }
            }
            catch
            {
                if (en != null) try { Marshal.ReleaseComObject(en); } catch { }
                en = null;
            }
            finally
            {
                if (col != null) try { Marshal.ReleaseComObject(col); } catch { }
            }

            for (int w = 0; w < 10 && !_stop; w++) Thread.Sleep(100);
        }

        if (en != null) try { Marshal.ReleaseComObject(en); } catch { }
    }

    private static string QueryDefaultRenderFriendlyName(IMMDeviceEnumerator en)
    {
        if (en == null) return "PC 스피커";
        IMMDevice d = null;
        try
        {
            if (en.GetDefaultAudioEndpoint(0, 2, out d) != 0 || d == null)
                en.GetDefaultAudioEndpoint(0, 0, out d);
            if (d != null) return GetFriendlyName(d);
        }
        catch { }
        finally
        {
            if (d != null) try { Marshal.ReleaseComObject(d); } catch { }
        }
        return "PC 스피커";
    }

    private static void WriteSysMixLoop(string wavPath)
    {
        int totalDataBytes = 0;
        const int blockSamples = 480; // 10ms @ 48kHz
        float[] acc = new float[blockSamples];
        byte[] pcmBuf = new byte[blockSamples * 2];
        IMMDeviceEnumerator defEn = null;
        try { defEn = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject()); } catch { }
        long lastDefNameMs = -2000;
        long lastHeaderFlushMs = 0;
        string lastFallbackDev = "PC 스피커";

        using (var fs = new FileStream(wavPath, FileMode.Create, FileAccess.Write, FileShare.Read))
        using (var bw = new BinaryWriter(fs))
        {
            WriteWavHeader(bw, TARGET_RATE, 1, 16, 0);
            _sysStatus = "live_omni_48000";

            while (!_stop)
            {
                long nowMs = _sw.ElapsedMilliseconds;
                long expectedSamples = (nowMs * TARGET_RATE) / 1000;
                long writtenSamples = totalDataBytes / 2;

                if (expectedSamples - writtenSamples >= blockSamples)
                {
                    RenderTap[] snapshot;
                    lock (_tapsLock)
                    {
                        snapshot = new RenderTap[_taps.Count];
                        _taps.Values.CopyTo(snapshot, 0);
                    }

                    int loops = 0;
                    while (expectedSamples - writtenSamples >= blockSamples && loops < 10 && !_stop)
                    {
                        Array.Clear(acc, 0, blockSamples);
                        for (int t = 0; t < snapshot.Length; t++)
                        {
                            snapshot[t].PopInto(acc, blockSamples, nowMs);
                        }

                        double sumSq = 0;
                        for (int i = 0; i < blockSamples; i++)
                        {
                            float s = acc[i];
                            if (s > 1f) s = 1f; else if (s < -1f) s = -1f;
                            sumSq += s * s;
                            short pcm = (short)(s * 32767f);
                            pcmBuf[i * 2] = (byte)(pcm & 0xFF);
                            pcmBuf[i * 2 + 1] = (byte)((pcm >> 8) & 0xFF);
                        }
                        bw.Write(pcmBuf);
                        totalDataBytes += pcmBuf.Length;
                        writtenSamples += blockSamples;
                        loops++;

                        double rms = Math.Sqrt(sumSq / blockSamples);
                        _sysLevel = (int)Math.Min(100, Math.Round(rms * 350));
                    }

                    string loudestName = null;
                    double bestRms = 0.0005;
                    for (int t = 0; t < snapshot.Length; t++)
                    {
                        var tap = snapshot[t];
                        if (tap.Running && tap.LastPacketMs >= 0 && (nowMs - tap.LastPacketMs) <= 600 && tap.LastRms > bestRms)
                        {
                            bestRms = tap.LastRms;
                            loudestName = tap.FriendlyName;
                        }
                    }
                    if (loudestName != null)
                    {
                        _activeSysDev = loudestName;
                    }
                    else if (nowMs - lastDefNameMs >= 1000)
                    {
                        lastDefNameMs = nowMs;
                        lastFallbackDev = QueryDefaultRenderFriendlyName(defEn);
                        _activeSysDev = lastFallbackDev;
                    }
                    if (totalDataBytes > 0 && nowMs - lastHeaderFlushMs >= 10000)
                    {
                        lastHeaderFlushMs = nowMs;
                        WriteWavHeader(bw, TARGET_RATE, 1, 16, totalDataBytes);
                        bw.Seek(0, SeekOrigin.End);
                        bw.Flush();
                    }
                }
                else
                {
                    Thread.Sleep(8);
                }
            }

            WriteWavHeader(bw, TARGET_RATE, 1, 16, totalDataBytes);
            bw.Flush();
        }

        if (defEn != null) try { Marshal.ReleaseComObject(defEn); } catch { }
    }

    private static void PadSilenceToWallClock(BinaryWriter bw, ref int totalDataBytes)
    {
        long expectedSamples = (_sw.ElapsedMilliseconds * TARGET_RATE) / 1000;
        long writtenSamples = totalDataBytes / 2;
        long deficit = expectedSamples - writtenSamples;
        while (deficit > TARGET_RATE / 25) // >40ms
        {
            int padSamples = (int)Math.Min(deficit, TARGET_RATE / 10);
            byte[] zeros = new byte[padSamples * 2];
            bw.Write(zeros);
            totalDataBytes += zeros.Length;
            deficit -= padSamples;
            _micLevel = 0;
        }
    }

    private static string GetDefaultMicId(IMMDeviceEnumerator en)
    {
        IMMDevice d = null;
        try
        {
            if (en.GetDefaultAudioEndpoint(1, 2, out d) != 0 || d == null)
                en.GetDefaultAudioEndpoint(1, 0, out d);
            if (d != null)
            {
                string id;
                if (d.GetId(out id) == 0) return id;
            }
        }
        catch { }
        finally
        {
            if (d != null) try { Marshal.ReleaseComObject(d); } catch { }
        }
        return null;
    }

    private static void CaptureMicLoop(string wavPath)
    {
        int totalDataBytes = 0;

        using (var fs = new FileStream(wavPath, FileMode.Create, FileAccess.Write, FileShare.Read))
        using (var bw = new BinaryWriter(fs))
        {
            WriteWavHeader(bw, TARGET_RATE, 1, 16, 0);

            while (!_stop)
            {
                IMMDeviceEnumerator enumerator = null;
                IMMDevice device = null;
                IAudioClient audioClient = null;
                IAudioCaptureClient captureClient = null;
                IntPtr pFormat = IntPtr.Zero;

                try
                {
                    PadSilenceToWallClock(bw, ref totalDataBytes);

                    enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                    int hr = enumerator.GetDefaultAudioEndpoint(1, 2, out device);
                    if (hr != 0 || device == null) hr = enumerator.GetDefaultAudioEndpoint(1, 0, out device);
                    if (hr != 0 || device == null)
                    {
                        _micStatus = "no_device";
                        _activeMicDev = "마이크 없음";
                        Thread.Sleep(300);
                        continue;
                    }

                    string currentMicId = null;
                    device.GetId(out currentMicId);
                    string micName = GetFriendlyName(device);
                    _activeMicDev = micName;

                    Guid iidAc = IID_IAudioClient;
                    object objClient;
                    hr = device.Activate(ref iidAc, CLSCTX_ALL, IntPtr.Zero, out objClient);
                    if (hr != 0) throw new COMException("Mic Activate failed", hr);
                    audioClient = (IAudioClient)objClient;

                    hr = audioClient.GetMixFormat(out pFormat);
                    if (hr != 0) throw new COMException("Mic GetMixFormat failed", hr);
                    int srcRate, srcCh, srcBits, blockAlign;
                    bool isFloat;
                    ParseMixFormat(pFormat, out srcRate, out srcCh, out srcBits, out blockAlign, out isFloat);

                    hr = audioClient.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 10000000, 0, pFormat, IntPtr.Zero);
                    if (hr != 0) throw new COMException("Mic Initialize failed", hr);

                    Guid iidCap = IID_IAudioCaptureClient;
                    object objCap;
                    hr = audioClient.GetService(ref iidCap, out objCap);
                    if (hr != 0) throw new COMException("Mic GetService failed", hr);
                    captureClient = (IAudioCaptureClient)objCap;

                    hr = audioClient.Start();
                    if (hr != 0) throw new COMException("Mic Start failed", hr);

                    _micStatus = "live_" + srcRate;
                    LogEvent(string.Format("마이크 연결: {0} ({1}Hz)", micName, srcRate));

                    double frac = 0.0;
                    long lastDefCheckMs = _sw.ElapsedMilliseconds;
                    long lastHeaderFlushMs = _sw.ElapsedMilliseconds;

                    while (!_stop)
                    {
                        long nowMs = _sw.ElapsedMilliseconds;
                        if (totalDataBytes > 0 && nowMs - lastHeaderFlushMs >= 10000)
                        {
                            lastHeaderFlushMs = nowMs;
                            WriteWavHeader(bw, TARGET_RATE, 1, 16, totalDataBytes);
                            bw.Seek(0, SeekOrigin.End);
                            bw.Flush();
                        }
                        if (nowMs - lastDefCheckMs >= 500)
                        {
                            lastDefCheckMs = nowMs;
                            string checkId = GetDefaultMicId(enumerator);
                            if (!string.IsNullOrEmpty(checkId) && !string.IsNullOrEmpty(currentMicId) && checkId != currentMicId)
                            {
                                LogEvent("마이크 기본 장치 변경 감지 → 자동 재연결");
                                break;
                            }
                        }

                        uint packetLen = 0;
                        hr = captureClient.GetNextPacketSize(out packetLen);
                        if (hr == AUDCLNT_E_DEVICE_INVALIDATED || hr != 0) break;

                        if (packetLen == 0)
                        {
                            PadSilenceToWallClock(bw, ref totalDataBytes);
                            Thread.Sleep(10);
                            continue;
                        }

                        while (packetLen > 0 && !_stop)
                        {
                            IntPtr pData;
                            uint frames, bufFlags;
                            ulong devPos, qpcPos;
                            hr = captureClient.GetBuffer(out pData, out frames, out bufFlags, out devPos, out qpcPos);
                            if (hr == AUDCLNT_S_BUFFER_EMPTY)
                            {
                                captureClient.ReleaseBuffer(0);
                                hr = 0;
                                break;
                            }
                            if (hr != 0) break;

                            try
                            {
                                bool silent = (bufFlags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
                                if (!silent && frames > 0)
                                {
                                    double rms;
                                    float[] resampled = DecodeAndResampleMono48k(pData, frames, srcRate, srcCh, srcBits, blockAlign, isFloat, 1.3f, ref frac, out rms);
                                    _micLevel = (int)Math.Min(100, Math.Round(rms * 350));
                                    if (resampled.Length > 0)
                                    {
                                        byte[] outBuf = new byte[resampled.Length * 2];
                                        for (int o = 0; o < resampled.Length; o++)
                                        {
                                            short pcm = (short)(resampled[o] * 32767f);
                                            outBuf[o * 2] = (byte)(pcm & 0xFF);
                                            outBuf[o * 2 + 1] = (byte)((pcm >> 8) & 0xFF);
                                        }
                                        bw.Write(outBuf);
                                        totalDataBytes += outBuf.Length;
                                    }
                                }
                                else
                                {
                                    double ratio = (double)TARGET_RATE / Math.Max(1, srcRate);
                                    int outCount = (int)Math.Floor(frames * ratio + frac);
                                    frac = (frames * ratio + frac) - outCount;
                                    if (outCount > 0)
                                    {
                                        byte[] zeros = new byte[outCount * 2];
                                        bw.Write(zeros);
                                        totalDataBytes += zeros.Length;
                                    }
                                    _micLevel = 0;
                                }
                            }
                            finally
                            {
                                captureClient.ReleaseBuffer(frames);
                            }

                            hr = captureClient.GetNextPacketSize(out packetLen);
                            if (hr != 0) break;
                        }
                    }

                    try { audioClient.Stop(); } catch { }
                }
                catch
                {
                    _micStatus = "reconnecting";
                    Thread.Sleep(300);
                }
                finally
                {
                    if (pFormat != IntPtr.Zero) Marshal.FreeCoTaskMem(pFormat);
                    if (captureClient != null) try { Marshal.ReleaseComObject(captureClient); } catch { }
                    if (audioClient != null) try { Marshal.ReleaseComObject(audioClient); } catch { }
                    if (device != null) try { Marshal.ReleaseComObject(device); } catch { }
                    if (enumerator != null) try { Marshal.ReleaseComObject(enumerator); } catch { }
                }
            }

            WriteWavHeader(bw, TARGET_RATE, 1, 16, totalDataBytes);
            bw.Flush();
        }
    }

    private static string JsonEscape(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length + 8);
        for (int i = 0; i < s.Length; i++)
        {
            char c = s[i];
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 32) sb.Append(' ');
            else sb.Append(c);
        }
        return sb.ToString();
    }

    public static void Run(string outDir, string stopFlagPath)
    {
        _stop = false;
        _sw = Stopwatch.StartNew();
        _logPath = Path.Combine(outDir, "audio_events.log");
        try { File.WriteAllText(_logPath, "", Encoding.UTF8); } catch { }

        string sysWav = Path.Combine(outDir, "sys_audio.wav");
        string micWav = Path.Combine(outDir, "mic_audio.wav");
        string lvlPath = Path.Combine(outDir, "levels.json");

        var tScan = new Thread(ScanRenderEndpointsLoop) { IsBackground = true };
        var tSysMix = new Thread(() => WriteSysMixLoop(sysWav)) { IsBackground = true };
        var tMic = new Thread(() => CaptureMicLoop(micWav)) { IsBackground = true };
        tScan.SetApartmentState(ApartmentState.MTA);
        tSysMix.SetApartmentState(ApartmentState.MTA);
        tMic.SetApartmentState(ApartmentState.MTA);
        tScan.Start();
        tSysMix.Start();
        tMic.Start();

        while (!File.Exists(stopFlagPath))
        {
            try
            {
                string json = string.Format(
                    "{{\"sys\":{0},\"mic\":{1},\"sysStatus\":\"{2}\",\"micStatus\":\"{3}\",\"sysDev\":\"{4}\",\"micDev\":\"{5}\",\"renderCount\":{6}}}",
                    _sysLevel, _micLevel,
                    JsonEscape(_sysStatus), JsonEscape(_micStatus),
                    JsonEscape(_activeSysDev), JsonEscape(_activeMicDev),
                    _renderCount);
                File.WriteAllText(lvlPath, json, Encoding.UTF8);
            }
            catch { }
            Thread.Sleep(200);
        }

        _stop = true;
        tScan.Join(2000);
        tSysMix.Join(3000);
        tMic.Join(3000);
    }
}
'@

Add-Type -TypeDefinition $cs -Language CSharp
[WasapiOmniRecorder]::Run($OutDir, $StopFlag)
