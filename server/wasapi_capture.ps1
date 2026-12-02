param(
  [Parameter(Mandatory)][string]$OutDir,
  [Parameter(Mandatory)][string]$StopFlag
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$cs = @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class WasapiDualRecorder
{
    private const int CLSCTX_ALL = 23;
    private const int AUDCLNT_SHAREMODE_SHARED = 0;
    private const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
    private const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
    private const int AUDCLNT_E_DEVICE_INVALIDATED = unchecked((int)0x88890004);

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumeratorComObject { }

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
        int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);
        int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
        int GetState(out int pdwState);
    }

    [Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioClient
    {
        int Initialize(int shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr audioSessionGuid);
        int GetBufferSize(out uint pNumBufferFrames);
        int GetStreamLatency(out long phnsLatency);
        int GetCurrentPadding(out uint pNumPaddingFrames);
        int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        int GetMixFormat(out IntPtr ppDeviceFormat);
        int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        int Start();
        int Stop();
        int Reset();
        int SetEventHandle(IntPtr eventHandle);
        int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioCaptureClient
    {
        int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
        int ReleaseBuffer(uint numFramesRead);
        int GetNextPacketSize(out uint pNumFramesInNextPacket);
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

    private static volatile bool _stop = false;
    private static volatile int _sysLevel = 0;
    private static volatile int _micLevel = 0;
    private static volatile string _sysStatus = "init";
    private static volatile string _micStatus = "init";

    private static void WriteWavHeader(BinaryWriter bw, int sampleRate, short channels, short bitsPerSample, int dataBytes)
    {
        bw.Seek(0, SeekOrigin.Begin);
        bw.Write(new char[] { 'R', 'I', 'F', 'F' });
        bw.Write(36 + dataBytes);
        bw.Write(new char[] { 'W', 'A', 'V', 'E' });
        bw.Write(new char[] { 'f', 'm', 't', ' ' });
        bw.Write(16);
        bw.Write((short)1); // PCM
        bw.Write(channels);
        bw.Write(sampleRate);
        bw.Write(sampleRate * channels * (bitsPerSample / 8));
        bw.Write((short)(channels * (bitsPerSample / 8)));
        bw.Write(bitsPerSample);
        bw.Write(new char[] { 'd', 'a', 't', 'a' });
        bw.Write(dataBytes);
    }

    private static void CaptureLoop(bool isLoopback, int rolePref, string wavPath)
    {
        // Always output 16-bit PCM mono 48000Hz (or native sample rate mono 16-bit)
        int targetRate = 48000;
        int totalDataBytes = 0;
        var sw = System.Diagnostics.Stopwatch.StartNew();

        using (var fs = new FileStream(wavPath, FileMode.Create, FileAccess.Write, FileShare.Read))
        using (var bw = new BinaryWriter(fs))
        {
            WriteWavHeader(bw, targetRate, 1, 16, 0);

            while (!_stop)
            {
                IMMDeviceEnumerator enumerator = null;
                IMMDevice device = null;
                IAudioClient audioClient = null;
                IAudioCaptureClient captureClient = null;
                IntPtr pFormat = IntPtr.Zero;

                try
                {
                    enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                    int dataFlow = isLoopback ? 0 : 1; // eRender=0, eCapture=1
                    int hr = enumerator.GetDefaultAudioEndpoint(dataFlow, rolePref, out device);
                    if (hr != 0) hr = enumerator.GetDefaultAudioEndpoint(dataFlow, 0, out device);
                    if (hr != 0 || device == null)
                    {
                        if (isLoopback) _sysStatus = "no_device"; else _micStatus = "no_device";
                        Thread.Sleep(500);
                        continue;
                    }

                    Guid iidAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
                    object objClient;
                    hr = device.Activate(ref iidAudioClient, CLSCTX_ALL, IntPtr.Zero, out objClient);
                    if (hr != 0) throw new COMException("Activate failed", hr);
                    audioClient = (IAudioClient)objClient;

                    hr = audioClient.GetMixFormat(out pFormat);
                    if (hr != 0) throw new COMException("GetMixFormat failed", hr);
                    WAVEFORMATEX fmt = Marshal.PtrToStructure<WAVEFORMATEX>(pFormat);
                    int srcRate = (int)fmt.nSamplesPerSec;
                    int srcCh = (int)fmt.nChannels;
                    int srcBits = (int)fmt.wBitsPerSample;
                    bool isFloat = (fmt.wFormatTag == 3) || (fmt.wFormatTag == 0xFFFE && srcBits == 32);

                    uint flags = isLoopback ? AUDCLNT_STREAMFLAGS_LOOPBACK : 0;
                    hr = audioClient.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 10000000, 0, pFormat, IntPtr.Zero);
                    if (hr != 0) throw new COMException("Initialize failed", hr);

                    Guid iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
                    object objCap;
                    hr = audioClient.GetService(ref iidCapture, out objCap);
                    if (hr != 0) throw new COMException("GetService failed", hr);
                    captureClient = (IAudioCaptureClient)objCap;

                    hr = audioClient.Start();
                    if (hr != 0) throw new COMException("Start failed", hr);

                    if (isLoopback) _sysStatus = "live_" + srcRate; else _micStatus = "live_" + srcRate;

                    double ratio = (double)targetRate / srcRate;
                    double frac = 0.0;
                    long lastWriteMs = sw.ElapsedMilliseconds;

                    while (!_stop)
                    {
                        uint packetLen = 0;
                        hr = captureClient.GetNextPacketSize(out packetLen);
                        if (hr == AUDCLNT_E_DEVICE_INVALIDATED) break; // Device changed -> reconnect!
                        if (hr != 0) break;

                        if (packetLen == 0)
                        {
                            // For loopback, Windows stops delivering packets when PC is totally silent.
                            // Pad wall-clock silence so sys_audio.wav stays 100% synced with mic_audio.wav and video!
                            long nowMs = sw.ElapsedMilliseconds;
                            long expectedSamples = (nowMs * targetRate) / 1000;
                            long writtenSamples = totalDataBytes / 2;
                            long deficit = expectedSamples - writtenSamples;
                            if (deficit > targetRate / 20) // >50ms behind
                            {
                                int padSamples = (int)Math.Min(deficit, targetRate / 10);
                                byte[] zeros = new byte[padSamples * 2];
                                bw.Write(zeros);
                                totalDataBytes += zeros.Length;
                                if (isLoopback) _sysLevel = 0; else _micLevel = 0;
                            }
                            Thread.Sleep(10);
                            continue;
                        }

                        while (packetLen > 0 && !_stop)
                        {
                            IntPtr pData;
                            uint frames;
                            uint bufFlags;
                            ulong devPos, qpcPos;
                            hr = captureClient.GetBuffer(out pData, out frames, out bufFlags, out devPos, out qpcPos);
                            if (hr != 0) break;

                            try
                            {
                                bool silent = (bufFlags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
                                float[] mono = new float[frames];
                                double sumSq = 0;

                                if (!silent && frames > 0)
                                {
                                    int byteCount = (int)(frames * fmt.nBlockAlign);
                                    byte[] raw = new byte[byteCount];
                                    Marshal.Copy(pData, raw, 0, byteCount);

                                    for (int i = 0; i < frames; i++)
                                    {
                                        float sample = 0f;
                                        if (isFloat && srcBits == 32)
                                        {
                                            for (int c = 0; c < srcCh; c++)
                                                sample += BitConverter.ToSingle(raw, (i * srcCh + c) * 4);
                                            sample /= srcCh;
                                        }
                                        else if (srcBits == 16)
                                        {
                                            for (int c = 0; c < srcCh; c++)
                                                sample += BitConverter.ToInt16(raw, (i * srcCh + c) * 2) / 32768f;
                                            sample /= srcCh;
                                        }
                                        mono[i] = sample;
                                        sumSq += sample * sample;
                                    }
                                }

                                double rms = frames > 0 ? Math.Sqrt(sumSq / frames) : 0;
                                int lvl = (int)Math.Min(100, Math.Round(rms * 350));
                                if (isLoopback) _sysLevel = lvl; else _micLevel = lvl;

                                // Linear resample to targetRate (48000 Hz)
                                int outCount = (int)Math.Floor(frames * ratio + frac);
                                if (outCount > 0)
                                {
                                    byte[] outBuf = new byte[outCount * 2];
                                    for (int o = 0; o < outCount; o++)
                                    {
                                        double srcIdx = o / ratio;
                                        int i0 = Math.Min((int)frames - 1, (int)srcIdx);
                                        float s = mono[i0];
                                        if (!isLoopback) s *= 1.3f; // slight mic boost
                                        if (s > 1f) s = 1f; else if (s < -1f) s = -1f;
                                        short pcm = (short)(s * 32767f);
                                        outBuf[o * 2] = (byte)(pcm & 0xFF);
                                        outBuf[o * 2 + 1] = (byte)((pcm >> 8) & 0xFF);
                                    }
                                    bw.Write(outBuf);
                                    totalDataBytes += outBuf.Length;
                                    frac = (frames * ratio + frac) - outCount;
                                }
                                lastWriteMs = sw.ElapsedMilliseconds;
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
                    if (isLoopback) _sysStatus = "reconnecting"; else _micStatus = "reconnecting";
                    Thread.Sleep(400);
                }
                finally
                {
                    if (pFormat != IntPtr.Zero) Marshal.FreeCoTaskMem(pFormat);
                    if (captureClient != null) Marshal.ReleaseComObject(captureClient);
                    if (audioClient != null) Marshal.ReleaseComObject(audioClient);
                    if (device != null) Marshal.ReleaseComObject(device);
                    if (enumerator != null) Marshal.ReleaseComObject(enumerator);
                }
            }

            // Finalize WAV header with exact byte count
            WriteWavHeader(bw, targetRate, 1, 16, totalDataBytes);
            bw.Flush();
        }
    }

    public static void Run(string outDir, string stopFlagPath)
    {
        _stop = false;
        string sysWav = Path.Combine(outDir, "sys_audio.wav");
        string commWav = Path.Combine(outDir, "comm_audio.wav");
        string micWav = Path.Combine(outDir, "mic_audio.wav");
        string lvlPath = Path.Combine(outDir, "levels.json");

        // Check if Bluetooth/Zoom has a separate eCommunications render device (e.g. Bluetooth Headset Hands-Free)
        bool hasSeparateComm = false;
        try
        {
            var en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
            IMMDevice d0 = null, d1 = null;
            string id0 = null, id1 = null;
            if (en.GetDefaultAudioEndpoint(0, 0, out d0) == 0 && d0 != null) d0.GetId(out id0);
            if (en.GetDefaultAudioEndpoint(0, 2, out d1) == 0 && d1 != null) d1.GetId(out id1);
            if (!string.IsNullOrEmpty(id0) && !string.IsNullOrEmpty(id1) && id0 != id1) hasSeparateComm = true;
            if (d0 != null) Marshal.ReleaseComObject(d0);
            if (d1 != null) Marshal.ReleaseComObject(d1);
            Marshal.ReleaseComObject(en);
        }
        catch { }

        var tSys = new Thread(() => CaptureLoop(true, 0, sysWav)) { IsBackground = true };
        var tMic = new Thread(() => CaptureLoop(false, 2, micWav)) { IsBackground = true };
        Thread tComm = null;
        tSys.SetApartmentState(ApartmentState.MTA);
        tMic.SetApartmentState(ApartmentState.MTA);
        tSys.Start();
        tMic.Start();
        if (hasSeparateComm)
        {
            tComm = new Thread(() => CaptureLoop(true, 2, commWav)) { IsBackground = true };
            tComm.SetApartmentState(ApartmentState.MTA);
            tComm.Start();
        }

        while (!File.Exists(stopFlagPath))
        {
            try
            {
                string json = string.Format("{{\"sys\":{0},\"mic\":{1},\"sysStatus\":\"{2}\",\"micStatus\":\"{3}\"}}",
                    _sysLevel, _micLevel, _sysStatus, _micStatus);
                File.WriteAllText(lvlPath, json);
            }
            catch { }
            Thread.Sleep(200);
        }

        _stop = true;
        tSys.Join(3000);
        tMic.Join(3000);
        if (tComm != null) tComm.Join(3000);
    }
}
'@

Add-Type -TypeDefinition $cs -Language CSharp
[WasapiDualRecorder]::Run($OutDir, $StopFlag)
