import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SR = 48000;

function parseArgs(argv) {
  const out = {
    text: '어서 오십시오. 모든 시스템이 정상 가동 중입니다.',
    out: path.join(__dirname, 'public', 'jarvis_boot_mix.wav'),
    envOut: '',
    voice: 'Orus',
    envOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--text' && argv[i + 1]) out.text = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) out.out = argv[++i];
    else if (argv[i] === '--env-out' && argv[i + 1]) out.envOut = argv[++i];
    else if (argv[i] === '--voice' && argv[i + 1]) out.voice = argv[++i];
    else if (argv[i] === '--env-only') out.envOnly = true;
  }
  if (!out.envOut) {
    out.envOut = path.join(path.dirname(out.out), 'jarvis_boot_env.json');
  }
  return out;
}

function readGeminiApiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const envPath = path.join(localAppData, 'hermes', '.env');
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    const m = raw.match(/^GEMINI_API_KEY\s*=\s*(.+)$/m);
    if (m) return m[1].trim().replace(/^["']|["']$/g, '');
  }
  return '';
}

function decodeAudioBufferToMonoFloat(buf) {
  // Check RIFF WAV header
  if (buf.length >= 44 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    let offset = 12;
    let sampleRate = 24000;
    let numChannels = 1;
    let bitsPerSample = 16;
    let audioFormat = 1;
    let dataOffset = -1;
    let dataSize = 0;
    while (offset + 8 <= buf.length) {
      const id = buf.toString('ascii', offset, offset + 4);
      const sz = buf.readUInt32LE(offset + 4);
      const chunkStart = offset + 8;
      if (id === 'fmt ' && sz >= 16 && chunkStart + 16 <= buf.length) {
        audioFormat = buf.readUInt16LE(chunkStart);
        numChannels = buf.readUInt16LE(chunkStart + 2);
        sampleRate = buf.readUInt32LE(chunkStart + 4);
        bitsPerSample = buf.readUInt16LE(chunkStart + 14);
      } else if (id === 'data') {
        dataOffset = chunkStart;
        dataSize = Math.min(sz, Math.max(0, buf.length - chunkStart));
        break;
      }
      offset = chunkStart + sz + (sz % 2);
    }
    if (dataOffset > 0 && dataSize > 0) {
      return pcmBytesToMonoFloat(buf.subarray(dataOffset, dataOffset + dataSize), sampleRate, numChannels, bitsPerSample, audioFormat);
    }
  }
  // Raw 24kHz 16-bit mono PCM fallback
  return pcmBytesToMonoFloat(buf, 24000, 1, 16, 1);
}

function pcmBytesToMonoFloat(bytes, sampleRate, numChannels, bitsPerSample, audioFormat) {
  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameSize = bytesPerSample * numChannels;
  const frameCount = Math.floor(bytes.length / frameSize);
  const mono = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const pos = i * frameSize + ch * bytesPerSample;
      let sample = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sample = bytes.readFloatLE(pos);
      } else if (bitsPerSample === 16) {
        sample = bytes.readInt16LE(pos) / 32768;
      } else if (bitsPerSample === 24) {
        const b0 = bytes[pos];
        const b1 = bytes[pos + 1];
        const b2 = bytes[pos + 2];
        let val = b0 | (b1 << 8) | (b2 << 16);
        if (val & 0x800000) val |= ~0xFFFFFF;
        sample = val / 8388608;
      } else if (bitsPerSample === 8) {
        sample = (bytes[pos] - 128) / 128;
      }
      sum += sample;
    }
    mono[i] = sum / numChannels;
  }
  return resampleLinear(mono, sampleRate, SR);
}

function resampleLinear(src, srcRate, dstRate) {
  if (!src.length || srcRate === dstRate) return src;
  const outLen = Math.max(1, Math.round(src.length * (dstRate / srcRate)));
  const out = new Float32Array(outLen);
  const ratio = srcRate / dstRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(src.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = src[i0] * (1 - frac) + src[i1] * frac;
  }
  return out;
}

function normalizePeak(samples, targetPeak = 0.82) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  if (peak < 1e-5) return samples;
  const gain = targetPeak / peak;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;
  return out;
}

async function fetchGeminiTtsMono(text, voice) {
  const apiKey = readGeminiApiKey();
  if (!apiKey) throw new Error('GEMINI_API_KEY missing');
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-tts',
      store: false,
      input: [{
        type: 'user_input',
        content: [{
          type: 'text',
          text,
          annotations: [{
            type: 'speech_metadata',
            style: 'calm, refined, confident futuristic AI butler speaking clear polite Korean',
          }],
        }],
      }],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [{ voice }],
      },
    }),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${JSON.stringify(json).slice(0, 400)}`);
  }
  const steps = Array.isArray(json.steps) ? json.steps : [];
  let audioB64 = '';
  for (const step of steps) {
    if (step?.type === 'model_output' && Array.isArray(step.content)) {
      for (const part of step.content) {
        if (part?.type === 'audio' && part.data) audioB64 = part.data;
      }
    }
  }
  if (!audioB64 && json.output_audio?.data) audioB64 = json.output_audio.data;
  if (!audioB64) throw new Error('No audio data returned in Gemini TTS response');
  const buf = Buffer.from(audioB64, 'base64');
  return decodeAudioBufferToMonoFloat(buf);
}

function fallbackWindowsSpeechMono(text) {
  const tmpWav = path.join(os.tmpdir(), `jarvis_tts_fb_${Date.now()}.wav`);
  try {
    const psCmd = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SetOutputToWaveFile('${tmpWav.replace(/'/g, "''")}')
$s.Rate = 0
$s.Speak('${text.replace(/'/g, "''")}')
$s.Dispose()
`;
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], { stdio: 'ignore' });
    const buf = fs.readFileSync(tmpWav);
    return decodeAudioBufferToMonoFloat(buf);
  } finally {
    try { fs.unlinkSync(tmpWav); } catch {}
  }
}

function mixSciFiBootSoundtrack(voiceMono) {
  const voiceSec = voiceMono.length / SR;
  const totalSec = Math.max(6.4, 2.45 + voiceSec + 0.45);
  const totalSamples = Math.ceil(totalSec * SR);
  const L = new Float32Array(totalSamples);
  const R = new Float32Array(totalSamples);

  // 1a. Left-to-Right Horizon Laser Sweep (0.06s .. 0.56s) with true stereo panning
  const beamStart = Math.round(0.06 * SR);
  const beamLen = Math.round(0.50 * SR);
  let pBeam = 0, pShim = 0;
  for (let j = 0; j < beamLen && beamStart + j < totalSamples; j++) {
    const norm = j / beamLen;
    const freq = norm < 0.45
      ? (180 + (1400 - 180) * (norm / 0.45))
      : (1400 - (1400 - 520) * ((norm - 0.45) / 0.55));
    pBeam += (2 * Math.PI * freq) / SR;
    pShim += (2 * Math.PI * (freq * 2.01)) / SR;
    const env = Math.sin(Math.PI * Math.pow(norm, 0.65)) * 0.24;
    const fm = Math.sin(pBeam + 0.4 * Math.sin(pShim)) * 0.7 + Math.sin(pShim) * 0.3;
    const s = fm * env;
    const pan = -0.95 + 1.90 * norm; // -0.95 left -> +0.95 right
    L[beamStart + j] += s * Math.cos((pan + 1) * Math.PI * 0.25);
    R[beamStart + j] += s * Math.sin((pan + 1) * Math.PI * 0.25);
  }

  // 1b. Singularity Gravitational Ignition Boom & Accretion Spin-Up (0.34s .. 1.45s)
  const boomStart = Math.round(0.34 * SR);
  const boomLen = Math.round(1.11 * SR);
  let pSub = 0, pChoir1 = 0, pChoir2 = 0, pChoir3 = 0;
  for (let j = 0; j < boomLen && boomStart + j < totalSamples; j++) {
    const dt = j / SR;
    const norm = j / boomLen;
    const subFreq = 42 + 53 * Math.exp(-dt / 0.16); // 95Hz -> 42Hz deep sub drop
    pSub += (2 * Math.PI * subFreq) / SR;
    const subEnv = Math.min(1, dt / 0.015) * Math.exp(-dt / 0.36) * 0.32;
    const riseFreq = 220 + 220 * Math.pow(norm, 0.75); // 220Hz -> 440Hz harmonic choir
    pChoir1 += (2 * Math.PI * riseFreq) / SR;
    pChoir2 += (2 * Math.PI * (riseFreq * 1.5)) / SR;
    pChoir3 += (2 * Math.PI * (riseFreq * 2.0)) / SR;
    const choirEnv = Math.sin(Math.PI * Math.pow(norm, 0.6)) * 0.14;
    const spinPan = Math.sin(2 * Math.PI * 2.8 * dt) * 0.22;
    const boomSig = Math.sin(pSub) * subEnv;
    const choirSig = (Math.sin(pChoir1) * 0.55 + Math.sin(pChoir2) * 0.30 + Math.sin(pChoir3) * 0.15) * choirEnv;
    L[boomStart + j] += boomSig + choirSig * (1 - spinPan);
    R[boomStart + j] += boomSig + choirSig * (1 + spinPan);
  }

  // 2. Aerospace UI panel unfold telemetry ticks (0.68s .. 2.00s)
  const tickTimes = [0.68, 0.90, 1.12, 1.34, 1.56, 1.78, 2.00];
  const tickSamples = Math.round(0.05 * SR);
  for (let idx = 0; idx < tickTimes.length; idx++) {
    const start = Math.round(tickTimes[idx] * SR);
    const panLeft = (idx % 2 === 0);
    for (let j = 0; j < tickSamples && start + j < totalSamples; j++) {
      const dt = j / SR;
      const env = (dt < 0.002 ? dt / 0.002 : 1) * Math.exp(-dt / 0.013);
      const s = (Math.sin(2 * Math.PI * 2400 * dt) * 0.65 + Math.sin(2 * Math.PI * 3600 * dt) * 0.35) * env;
      L[start + j] += s * (panLeft ? 0.13 : 0.06);
      R[start + j] += s * (panLeft ? 0.06 : 0.13);
    }
  }

  // 3. Clean two-note confirmation bell (2.22s: 587.33Hz -> 880Hz)
  const chimeNotes = [
    { startSec: 2.22, freq: 587.33, dur: 0.28 },
    { startSec: 2.31, freq: 880.0, dur: 0.42 },
  ];
  for (const note of chimeNotes) {
    const start = Math.round(note.startSec * SR);
    const len = Math.round(note.dur * SR);
    for (let j = 0; j < len && start + j < totalSamples; j++) {
      const dt = j / SR;
      const env = Math.min(1, dt / 0.006) * Math.exp(-dt / 0.11);
      const s = (Math.sin(2 * Math.PI * note.freq * dt) * 0.78 + Math.sin(2 * Math.PI * note.freq * 2 * dt) * 0.15) * env * 0.16;
      L[start + j] += s * 0.94;
      R[start + j] += s * 1.02;
    }
  }

  // 4. Neural Voice overlay at 2.45s (+ 18ms Haas stereo warmth)
  const voiceStart = Math.round(2.45 * SR);
  const haasDelay = Math.round(0.018 * SR);
  for (let i = 0; i < voiceMono.length; i++) {
    const idx = voiceStart + i;
    if (idx < totalSamples) {
      L[idx] += voiceMono[i] * 0.85;
      R[idx] += voiceMono[i] * 0.85;
    }
    const hIdx = idx + haasDelay;
    if (hIdx < totalSamples) {
      L[hIdx] -= voiceMono[i] * 0.05;
      R[hIdx] += voiceMono[i] * 0.08;
    }
  }

  // 5. Soft sci-fi dock sweep (5.60s .. 6.15s: 880Hz -> 240Hz glide)
  const dockStartSec = Math.max(5.6, totalSec - 0.8);
  const dockStart = Math.round(dockStartSec * SR);
  const dockLen = Math.round(0.55 * SR);
  let pDock = 0;
  for (let j = 0; j < dockLen && dockStart + j < totalSamples; j++) {
    const norm = j / dockLen;
    const freq = 880 * Math.pow(240 / 880, norm);
    pDock += (2 * Math.PI * freq) / SR;
    const env = Math.sin(Math.PI * norm) * (1 - 0.35 * norm);
    const tri = (2 / Math.PI) * Math.asin(Math.sin(pDock));
    const s = (Math.sin(pDock) * 0.7 + tri * 0.3) * env;
    L[dockStart + j] += s * 0.06;
    R[dockStart + j] += s * 0.13;
  }

  return encodeStereoWav16(L, R);
}

function encodeStereoWav16(L, R) {
  const n = L.length;
  const dataBytes = n * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // Stereo
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);

  let pos = 44;
  for (let i = 0; i < n; i++) {
    const sl = Math.tanh(L[i]);
    const sr = Math.tanh(R[i]);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(sl * 32767))), pos);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(sr * 32767))), pos + 2);
    pos += 4;
  }
  return buf;
}

function computeWavEnvelope60fps(wavBuf) {
  if (!wavBuf || wavBuf.length <= 44) return [];
  const dataBytes = wavBuf.length - 44;
  const totalFrames = Math.floor(dataBytes / 4);
  const bucketFrames = 800; // 48000 / 60 = 800 frames per 1/60s bucket
  const raw = [];
  let maxRms = 0.001;
  for (let start = 0; start < totalFrames; start += bucketFrames) {
    const end = Math.min(totalFrames, start + bucketFrames);
    let sumSq = 0;
    const count = Math.max(1, end - start);
    for (let f = start; f < end; f++) {
      const pos = 44 + f * 4;
      const l = wavBuf.readInt16LE(pos) / 32768;
      const r = wavBuf.readInt16LE(pos + 2) / 32768;
      const m = (l + r) * 0.5;
      sumSq += m * m;
    }
    const rms = Math.sqrt(sumSq / count);
    if (rms > maxRms) maxRms = rms;
    raw.push(rms);
  }
  return raw.map(v => Math.min(100, Math.round(Math.pow(v / maxRms, 0.72) * 100)));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let wavBuf;
  let voiceSource = 'existing';
  let voiceDurStr = '0.00';
  if (opts.envOnly) {
    if (!fs.existsSync(opts.out)) throw new Error(`Missing WAV for --env-only: ${opts.out}`);
    wavBuf = fs.readFileSync(opts.out);
  } else {
    voiceSource = 'gemini-3.8-flash-tts';
    let voiceMono;
    try {
      voiceMono = await fetchGeminiTtsMono(opts.text, opts.voice);
    } catch (err) {
      console.warn(`[TTS Fallback] gemini-3.8-flash-tts failed (${err.message}); using local SpeechSynthesizer.`);
      voiceSource = 'System.Speech';
      voiceMono = fallbackWindowsSpeechMono(opts.text);
    }
    voiceMono = normalizePeak(voiceMono, 0.82);
    voiceDurStr = (voiceMono.length / SR).toFixed(2);
    wavBuf = mixSciFiBootSoundtrack(voiceMono);
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, wavBuf);
  }

  const envBuckets = computeWavEnvelope60fps(wavBuf);
  fs.mkdirSync(path.dirname(opts.envOut), { recursive: true });
  fs.writeFileSync(opts.envOut, JSON.stringify({ fps: 60, buckets: envBuckets }), 'utf8');

  const durSec = ((wavBuf.length - 44) / (SR * 4)).toFixed(2);
  console.log(`BOOT_AUDIO_OK source=${voiceSource} voiceDur=${voiceDurStr}s totalDur=${durSec}s bytes=${wavBuf.length} envBuckets=${envBuckets.length} out=${opts.out} envOut=${opts.envOut}`);
}

main().catch((err) => {
  console.error('BOOT_AUDIO_FAIL:', err);
  process.exit(1);
});
