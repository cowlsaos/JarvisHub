import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyzeCallWithGemini } from './analyze_call_gemini.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Never crash the server on stray client disconnects or background promise rejections
const logFatal = (tag, err) => {
  try { fs.appendFileSync(path.join(__dirname, 'server_error.log'), `[${new Date().toISOString()}] ${tag}: ${err?.stack || err}\n`); } catch {}
};
process.on('uncaughtException', (err) => logFatal('uncaughtException', err));
process.on('unhandledRejection', (err) => logFatal('unhandledRejection', err));

const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.JARVIS_PORT) || 8787;
const HOST = process.env.JARVIS_HOST || '0.0.0.0';

const HOME = os.homedir();
const LOCAL_APPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const HERMES_EXE = path.join(LOCAL_APPDATA, 'hermes', 'bin', 'hermes.exe');
const RELAY_SCRIPT = path.join(LOCAL_APPDATA, 'hermes', 'tools', 'claude_peer_relay.mjs');
const HERMES_PY = path.join(LOCAL_APPDATA, 'hermes', 'tools', 'python-3.14.9+20261021-win32-x64', 'python.exe');
const CLAUDE_EXE = path.join(HOME, '.local', 'bin', 'claude.exe');
const SESSIONS_DIR = path.join(HOME, '.claude', 'sessions');
const PROJECTS_DIR = path.join(HOME, '.claude', 'projects');
const NAS_DIR = 'D:\\\\NAS_Search_Tools';
const OBSIDIAN_INDEX = 'D:\\\\Obsidian\\\\second-brain\\wiki\\index.md';
const OBSIDIAN_TODO = path.join(__dirname, 'todo.md');
const OBSIDIAN_TELOS = path.join(__dirname, 'TELOS.md');
const GDRIVE_CALL_AUDIO_DIR = 'G:\\내 드라이브\\통화기록\\원본';
const GDRIVE_CALL_TEXT_DIR = 'G:\\내 드라이브\\통화기록\\텍스트';
const GDRIVE_TODO_ACTIVE = 'G:\\내 드라이브\\통화기록\\할일목록.md';
const GDRIVE_TODO_DONE = 'G:\\내 드라이브\\통화기록\\완료한일.md';
const GDRIVE_TELOS = 'G:\\내 드라이브\\통화기록\\TELOS.md';
const WINDOW_HISTORY_DIR = path.join(__dirname, 'window_history');
const PROACTIVE_STATE_FILE = path.join(__dirname, 'proactive_state.json');
const CHAT_HISTORY_FILE = path.join(__dirname, 'chat_history.json');
const CHAT_UPLOADS_DIR = path.join(__dirname, 'chat_uploads');
const LIVE_USAGE_FILE = path.join(__dirname, 'live_usage.json');
const CONFIG_JSON = path.join(__dirname, 'jarvis_config.json');
const GLOSSARY_JSON = path.join(__dirname, 'custom_glossary.json');
const GDRIVE_GLOSSARY_JSON = 'G:\\내 드라이브\\통화기록\\용어사전.json';

function localDateStr(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function localMonthStr(d = new Date()) {
  return localDateStr(d).slice(0, 7);
}
let __prevCpuSnap = null;
function sampleCpuPct() {
  try {
    const cpus = os.cpus();
    let idle = 0, total = 0;
    for (const c of cpus) {
      const t = c.times;
      idle += t.idle;
      total += t.user + t.nice + t.sys + t.idle + t.irq;
    }
    if (!__prevCpuSnap) {
      __prevCpuSnap = { idle, total };
      return Math.max(1, Math.min(100, Math.round((1 - idle / Math.max(1, total)) * 100)));
    }
    const dIdle = idle - __prevCpuSnap.idle;
    const dTotal = total - __prevCpuSnap.total;
    __prevCpuSnap = { idle, total };
    if (dTotal <= 0) return 8;
    return Math.max(1, Math.min(100, Math.round((1 - dIdle / dTotal) * 100)));
  } catch {
    return 12;
  }
}
function readBridgeConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_JSON, 'utf8')); } catch { return {}; }
}
function readGlossary() {
  try {
    const p = fs.existsSync(GLOSSARY_JSON) ? GLOSSARY_JSON : GDRIVE_GLOSSARY_JSON;
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch {}
  return {};
}
function writeGlossary(items) {
  const txt = JSON.stringify(items, null, 2);
  fs.writeFileSync(GLOSSARY_JSON, txt, 'utf8');
  try {
    fs.mkdirSync(path.dirname(GDRIVE_GLOSSARY_JSON), { recursive: true });
    fs.writeFileSync(GDRIVE_GLOSSARY_JSON, txt, 'utf8');
  } catch {}
}
const CALL_DECISIONS_FILE = path.join(__dirname, 'call_action_decisions.json');
const GDRIVE_CALL_DECISIONS_FILE = 'G:\\내 드라이브\\통화기록\\통화할일결산상태.json';
function readCallDecisions() {
  try {
    const p = fs.existsSync(CALL_DECISIONS_FILE) ? CALL_DECISIONS_FILE : GDRIVE_CALL_DECISIONS_FILE;
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch {}
  return {};
}
const GCAL_CACHE_FILE = path.join(__dirname, 'gcal_cache.json');
function invalidateCallScanCache() { globalThis.__callScanCache = null; }
function getCallScanCache() {
  const now = Date.now();
  let dirMtime = 0;
  try { dirMtime = fs.statSync(GDRIVE_CALL_TEXT_DIR).mtimeMs; } catch {}
  if (globalThis.__callScanCache && globalThis.__callScanCache.dirMtime === dirMtime && now - globalThis.__callScanCache.ts < 15000) {
    return globalThis.__callScanCache;
  }
  globalThis.__callScanCache = { ts: now, dirMtime, rev7: null, recent72_5: null };
  return globalThis.__callScanCache;
}
function writeCallDecisions(obj) {
  const txt = JSON.stringify(obj, null, 2);
  try { fs.writeFileSync(CALL_DECISIONS_FILE, txt, 'utf8'); } catch {}
  try {
    fs.mkdirSync(path.dirname(GDRIVE_CALL_DECISIONS_FILE), { recursive: true });
    fs.writeFileSync(GDRIVE_CALL_DECISIONS_FILE, txt, 'utf8');
  } catch {}
  invalidateCallScanCache();
}
function normActionKey(s) {
  return String(s || '')
    .replace(/^\s*(?:[-*]|\d+\.)\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/\[기한:[^\]]+\]/g, '')
    .replace(/\*\([^)]+\)\*/g, '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .replace(/\s+/g, '')
    .toLowerCase()
    .slice(0, 60);
}
function extractCallActionItemsFromMd(md) {
  const m = String(md || '').match(/##\s*결정사항 및 할 일\r?\n([\s\S]*?)(?:\r?\n## |\r?\n---|\s*$)/);
  if (!m) return [];
  return m[1]
    .split(/\r?\n/)
    .map(l => l.replace(/^\s*(?:[-*]|\d+\.)\s*/, '').replace(/\*\*/g, '').replace(/\s*특이사항\s*없음\.?$/, '').trim())
    .filter(l => l
      && !/^(특이사항\s*없음|별도\s*조치\s*없음|없음)\.?$/.test(l)
      && !/^(합의\s*내용|수량|규격|참고|후속\s*조치\s*\(상대방\))\s*:/.test(l)
      && !/별도\s*조치는?\s*없/.test(l));
}
function loadAppConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_JSON, 'utf8')); } catch { return {}; }
}
function saveAppConfig(cfg) {
  fs.writeFileSync(CONFIG_JSON, JSON.stringify(cfg, null, 2), 'utf8');
}
function readEnvMap() {
  const envPath = path.join(LOCAL_APPDATA, 'hermes', '.env');
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || !t.includes('=')) continue;
    const idx = t.indexOf('=');
    out[t.slice(0, idx).trim()] = t.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
  }
  return out;
}
function readGeminiKeyFromEnv() {
  return readEnvMap().GEMINI_API_KEY || '';
}
function readTelosText() {
  try {
    if (fs.existsSync(OBSIDIAN_TELOS)) return fs.readFileSync(OBSIDIAN_TELOS, 'utf8').trim();
    if (fs.existsSync(GDRIVE_TELOS)) return fs.readFileSync(GDRIVE_TELOS, 'utf8').trim();
  } catch {}
  return '';
}
function readChatHistory() {
  try { return fs.existsSync(CHAT_HISTORY_FILE) ? JSON.parse(fs.readFileSync(CHAT_HISTORY_FILE, 'utf8') || '[]') : []; } catch { return []; }
}
function appendChatHistory(item) {
  try {
    const arr = readChatHistory();
    const rec = { role: item.role === 'user' ? 'user' : 'ai', text: String(item.text || ''), via: item.via || 'text', ts: Date.now() };
    if (Array.isArray(item.images) && item.images.length) rec.images = item.images;
    arr.push(rec);
    fs.writeFileSync(CHAT_HISTORY_FILE, JSON.stringify(arr.slice(-200), null, 2), 'utf8');
  } catch {}
}
function readProactiveState() {
  const def = { enabled: true, morningSentDate: '', noonCallReviewDate: '', eveningCallReviewDate: '', lastCallReviewHourKey: '', eveningSentDate: '', lastMailCheckAt: 0, lastSeenMailId: 0, notifiedCalls: [] };
  try {
    if (!fs.existsSync(PROACTIVE_STATE_FILE)) return def;
    return { ...def, ...JSON.parse(fs.readFileSync(PROACTIVE_STATE_FILE, 'utf8') || '{}') };
  } catch { return def; }
}
function writeProactiveState(st) {
  try {
    const clean = { ...st, notifiedCalls: Array.isArray(st.notifiedCalls) ? st.notifiedCalls.slice(-100) : [] };
    fs.writeFileSync(PROACTIVE_STATE_FILE, JSON.stringify(clean, null, 2), 'utf8');
  } catch {}
}
const NOTIF_QUEUE_FILE = path.join(__dirname, 'notifications_queue.json');
function readNotificationsQueue() {
  try {
    if (!fs.existsSync(NOTIF_QUEUE_FILE)) return [];
    const arr = JSON.parse(fs.readFileSync(NOTIF_QUEUE_FILE, 'utf8') || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function enqueueAppNotification({ title, body, tab = 'tools' }) {
  const queue = readNotificationsQueue();
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts: Date.now(),
    title: String(title || 'JarvisHub'),
    body: String(body || '').slice(0, 1200),
    tab: String(tab || 'tools'),
  };
  queue.push(item);
  try {
    fs.writeFileSync(NOTIF_QUEUE_FILE, JSON.stringify(queue.slice(-60), null, 2), 'utf8');
  } catch {}
  return item;
}
let gcalStore = { ts: 0, events: [] };
try {
  if (fs.existsSync(GCAL_CACHE_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(GCAL_CACHE_FILE, 'utf8'));
    if (loaded && Array.isArray(loaded.events)) gcalStore = loaded;
  }
} catch {}
let gcalRefreshing = null;
function refreshGCalWindowBg() {
  if (gcalRefreshing) return gcalRefreshing;
  const cfg = readBridgeConfig();
  if (!cfg.appsScriptUrl) return Promise.resolve(gcalStore);
  const now = Date.now();
  const startIso = localDateStr(new Date(now - 40 * 86400000)) + 'T00:00:00+09:00';
  const endIso = localDateStr(new Date(now + 80 * 86400000)) + 'T23:59:59+09:00';
  const u = new URL(cfg.appsScriptUrl);
  u.searchParams.set('action', 'calendar_events');
  u.searchParams.set('token', cfg.appsScriptToken || '');
  u.searchParams.set('start', startIso);
  u.searchParams.set('end', endIso);
  gcalRefreshing = fetch(u.toString(), { redirect: 'follow' })
    .then(r => r.json())
    .then(data => {
      if (data && data.ok && Array.isArray(data.events)) {
        gcalStore = { ts: Date.now(), events: data.events };
        try { fs.writeFileSync(GCAL_CACHE_FILE, JSON.stringify(gcalStore), 'utf8'); } catch {}
      }
      return gcalStore;
    })
    .catch(() => gcalStore)
    .finally(() => { gcalRefreshing = null; });
  return gcalRefreshing;
}
function filterOutJarvisMirrorEvents(events) {
  const existingNorms = getExistingTodoNormSet();
  return (events || []).filter(ev => {
    const rawTitle = String(ev?.title || '').trim();
    if (!rawTitle) return false;
    if (/^\[자비스\]/.test(rawTitle)) return false;
    const cleanNorm = normActionKey(rawTitle);
    if (cleanNorm && existingNorms.has(cleanNorm)) return false;
    return true;
  });
}
async function fetchCalendarEvents(startIso, endIso) {
  const cfg = readBridgeConfig();
  if (!cfg.appsScriptUrl) return { ok: false, events: [], error: 'No Apps Script URL' };
  const startDate = startIso ? localDateStr(new Date(startIso)) : '';
  const endDate = endIso ? localDateStr(new Date(endIso)) : '';
  const now = Date.now();
  const winMin = localDateStr(new Date(now - 38 * 86400000));
  const winMax = localDateStr(new Date(now + 78 * 86400000));
  const inRollingWindow = (!startDate || startDate >= winMin) && (!endDate || endDate <= winMax);
  if (inRollingWindow) {
    if (!gcalStore.ts) await refreshGCalWindowBg();
    else if (now - gcalStore.ts > 60000) refreshGCalWindowBg();
    const events = filterOutJarvisMirrorEvents(gcalStore.events).filter(ev => {
      const d = String(ev.date || '');
      if (startDate && d < startDate) return false;
      if (endDate && d > endDate) return false;
      return true;
    });
    return { ok: true, events };
  }
  const cacheKey = `${startIso}|${endIso}`;
  globalThis.__calCache = globalThis.__calCache || new Map();
  const cached = globalThis.__calCache.get(cacheKey);
  if (cached && now - cached.ts < 60000) return cached.data;
  try {
    const u = new URL(cfg.appsScriptUrl);
    u.searchParams.set('action', 'calendar_events');
    u.searchParams.set('token', cfg.appsScriptToken || '');
    if (startIso) u.searchParams.set('start', startIso);
    if (endIso) u.searchParams.set('end', endIso);
    const gRes = await fetch(u.toString(), { redirect: 'follow' });
    const rawData = await gRes.json();
    const data = rawData && rawData.ok ? { ...rawData, events: filterOutJarvisMirrorEvents(rawData.events) } : rawData;
    if (data.ok) globalThis.__calCache.set(cacheKey, { ts: Date.now(), data });
    return data;
  } catch (e) {
    return { ok: false, events: [], error: String(e.message || e) };
  }
}

// Find hermes venv python that has faster_whisper
function findWhisperPython() {
  const envRoot = path.join(LOCAL_APPDATA, 'hermes', 'installs');
  if (!fs.existsSync(envRoot)) return HERMES_PY;
  const stack = [envRoot];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'Scripts' && full.includes('environments') && fs.existsSync(path.join(full, 'python.exe'))) {
          return path.join(full, 'python.exe');
        }
        if (full.split(path.sep).length - envRoot.split(path.sep).length <= 5) {
          stack.push(full);
        }
      }
    }
  }
  return HERMES_PY;
}
const WHISPER_PY = findWhisperPython();

function jsonResponse(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, maxBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function runProcess(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd || process.cwd(),
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    if (opts.stdin !== undefined) {
      child.stdin.write(opts.stdin);
      child.stdin.end();
    }
    const timer = opts.timeoutMs ? setTimeout(() => {
      try { child.kill(); } catch {}
      resolve({ code: -1, stdout, stderr: stderr + '\n[Timed out]' });
    }, opts.timeoutMs) : null;

    child.on('close', code => {
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.on('error', err => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err) });
    });
  });
}

function parseKoreanNumberToken(tok) {
  if (!tok || !/^[일이삼사오육륙칠팔구십백천만]+$/.test(tok)) return null;
  const digits = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 륙: 6, 칠: 7, 팔: 8, 구: 9 };
  const smallUnits = { 십: 10, 백: 100, 천: 1000 };
  const parseSub = (s) => {
    if (!s) return 1;
    let total = 0, cur = 0, prevUnit = 100000;
    for (const ch of s) {
      if (digits[ch] !== undefined) {
        if (cur !== 0) return null;
        cur = digits[ch];
      } else if (smallUnits[ch] !== undefined) {
        const u = smallUnits[ch];
        if (u >= prevUnit) return null;
        prevUnit = u;
        total += (cur === 0 ? 1 : cur) * u;
        cur = 0;
      } else {
        return null;
      }
    }
    return total + cur;
  };
  const manParts = tok.split('만');
  if (manParts.length > 2) return null;
  if (manParts.length === 2) {
    const hi = manParts[0] ? parseSub(manParts[0]) : 1;
    const lo = manParts[1] ? parseSub(manParts[1]) : 0;
    if (hi === null || lo === null || hi <= 0) return null;
    return hi * 10000 + lo;
  }
  return parseSub(tok);
}

function normalizeKoreanDimensionText(text) {
  if (!text) return '';
  let s = String(text);
  s = s.replace(/(?:기대한|기리안|기리한)\s*만\s*정(?:도)?/g, '길이 10000 정도');
  s = s.replace(/(?:길이|기대|기리)\s*(?:한\s*)?만\s*정(?:도)?/g, '길이 10000 정도');
  s = s.replace(/(길이|길이가|폭|폭이|유효폭|높이|높이가|전장|스트로크|피치|파이|B\/F|BF)\s*만(?=\s*(?:정도|짜리|쯤|미리|밀리|mm|이상|이하|되는|에서|까지|$|[,.?!]))/gi, '$1 10000');
  s = s.replace(/(길이|길이가|폭|폭이|유효폭|높이|높이가|전장|스트로크)(만)(정도|짜리|쯤|미리|mm)/g, '$1 10000 $3');

  const hasDimCtx = /(길이|폭|B\/F|BF|높이|스트로크|전장|단|열|파이|mm|미리|밀리|미터|신축|텔레스코픽|컨베이어|벨트|롤러|풀리|드럼|샤프트|프레임|도면|규격|짜리|정도)/i.test(s);
  if (!hasDimCtx) return s;

  s = s.replace(/(길이|길이가|폭|폭이|유효폭|높이|높이가|전장|스트로크|파이|규격|약)\s+([일이삼사오육륙칠팔구십백천만]{1,10})(?=\s|$|[,.?!]|정도|짜리|쯤|미리|밀리|mm|되는)/g, (m, pfx, numTok) => {
    const val = parseKoreanNumberToken(numTok);
    return (val !== null && val >= 100) ? `${pfx} ${val}` : m;
  });
  s = s.replace(/(^|\s)([일이삼사오육륙칠팔구십백천만]{1,10})\s*(정도|짜리|쯤|미리|밀리|mm)(?=\s|$|[,.?!]|되는|이상|이하)/gi, (m, lead, numTok, sfx) => {
    const val = parseKoreanNumberToken(numTok);
    const minVal = /^(미리|밀리|mm)$/i.test(sfx) ? 10 : 100;
    return (val !== null && val >= minVal) ? `${lead}${val} ${sfx}` : m;
  });
  return s.replace(/\s+/g, ' ').trim();
}

const NAS_STOPWORDS = new Set([
  '길이', '길이가', '폭', '폭이', '높이', '높이가', '전장', '정도', '약', '한', '좀', '다',
  '뽑았을때', '뽑았을', '뽑으면', '폈을때', '늘렸을때', '접었을때', '접었을', '접으면', '때',
  '되는', '되는거', '되는것', '있는', '있는거', '있나', '찾아봐', '찾아줘', '찾아', '검색', '검색해',
  '알려줘', '보여줘', '나스에서', '나스', '도면', '도면에서', '파일', '자료', '컨베이어', '설비',
  '거', '것', '한번', '짜리', '쯤', '기대한', '만정', '기리안', 'mm', '미리', '밀리'
]);

async function runSmartNasSearch(rawQuery, rawMode = 'nas_path') {
  const pyExe = fs.existsSync(HERMES_PY) ? HERMES_PY : WHISPER_PY;
  const nasScript = path.join(NAS_DIR, 'tools', 'nas_search.py');
  if (!fs.existsSync(nasScript)) {
    return 'NAS 검색 도구(nas_search.py)를 찾을 수 없습니다.';
  }
  const runNas = (args, timeoutMs = 15000) => runProcess(pyExe, ['-I', nasScript, ...args], { cwd: NAS_DIR, timeoutMs });

  const qNorm = normalizeKoreanDimensionText(rawQuery);
  let qExpanded = qNorm.replace(/(\d+(?:\.\d+)?)\s*(?:m|미터)(?=\s|$|[,.?!]|정도|짜리)/gi, (_, num) => {
    const mm = Math.round(parseFloat(num) * 1000);
    return Number.isFinite(mm) && mm >= 500 ? String(mm) : _;
  });

  const rawTokens = qExpanded.split(/[\s,/?!]+/).map(t => t.replace(/(정도|짜리|쯤|에서|으로|로)$/g, '').trim()).filter(Boolean);
  const cleanTokens = rawTokens.filter(t => !NAS_STOPWORDS.has(t.toLowerCase()));
  const numTokens = cleanTokens.filter(t => /^\d{3,6}$/.test(t));
  const wordTokens = cleanTokens.filter(t => !/^\d+$/.test(t));
  const searchTokens = cleanTokens.length ? cleanTokens : rawTokens.slice(0, 3);

  const isTelescopic = searchTokens.some(t => /신축|텔레스|telescopic|^tb\d/i.test(t));
  const hasNasHint = /나스|nas|신축|텔레스|telescopic/i.test(qNorm) || rawMode.startsWith('nas');

  if ((rawMode === 'local_path' || rawMode === 'local_text') && !hasNasHint) {
    const filesTxt = path.join(__dirname, 'local_index', 'files.txt');
    const terms = searchTokens.map(t => t.toLowerCase());
    const hits = [];
    if (rawMode === 'local_path' && fs.existsSync(filesTxt) && terms.length) {
      const lines = fs.readFileSync(filesTxt, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const parts = line.split('\t');
        const p = parts[0] || '';
        const low = p.toLowerCase();
        if (p && terms.every(t => low.includes(t))) {
          hits.push(`- ${p}${parts[2] ? ` (${parts[2]})` : ''}`);
          if (hits.length >= 12) break;
        }
      }
      if (hits.length) return `내 PC 경로 검색 결과 (${hits.length}건):\n${hits.join('\n')}`;
    }
    const localQuery = searchTokens.join(' ');
    if (localQuery) {
      const lr = await runProcess(pyExe, ['-I', path.join(__dirname, 'local_search.py'), 'text', localQuery], { timeoutMs: 15000 });
      const lOut = (lr.stdout || lr.stderr || '').trim();
      if (lOut && !/결과 없음/.test(lOut)) return lOut.slice(0, 2500);
    }
  }

  if (isTelescopic) {
    const extraWords = wordTokens.filter(t => !/^신축$/i.test(t) && !/^텔레스코픽$/i.test(t) && !/^telescopic$/i.test(t));
    const sections = [];
    if (numTokens.length) {
      const dim = numTokens[0];
      const dimComma = dim.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      const [rTel, rTelEn, r004, r3d5m] = await Promise.all([
        runNas(['text', dim, ...extraWords, '--in', '텔레스코픽', '--max', '12']),
        runNas(['text', dim, 'Telescopic', ...extraWords, '--max', '8']),
        runNas(['text', dim, ...extraWords, '--in', '004.신축', '--max', '8']),
        (dim === '10000' || dim === '10,000')
          ? runNas(['path', '3단', '5m', ...extraWords, '--files', '--max', '10'])
          : Promise.resolve({ stdout: '' }),
      ]);
      const parseBlocks = (txt) => {
        const blocks = [];
        let cur = null;
        for (const l of (txt || '').split(/\r?\n/)) {
          if (l.startsWith('■ ')) {
            if (cur) blocks.push(cur);
            cur = { path: l.slice(2).trim(), lines: [] };
          } else if (cur && /^\s/.test(l)) {
            cur.lines.push(l.trim());
          }
        }
        if (cur) blocks.push(cur);
        const dimRe = new RegExp(`(?:^|\\D)${dim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|\\D)`);
        const seenNames = new Set();
        return blocks.filter(b => {
          const base = path.basename(b.path).toLowerCase();
          if (seenNames.has(base)) return false;
          const okLine = b.lines.some(s => dimRe.test(s) && !/물류창고 신축공사|신축설계|EL\+|SL EL|FL EL/i.test(s));
          if (!okLine) return false;
          seenNames.add(base);
          return true;
        }).slice(0, 4).map(b => `- ${b.path} [${b.lines.slice(0, 2).join(' | ')}]`);
      };
      const a = parseBlocks(rTel.stdout);
      const b = parseBlocks(rTelEn.stdout);
      const c = parseBlocks(r004.stdout);
      if (a.length) sections.push('[NAS 텔레스코픽 치수 일치 도면]\n' + a.join('\n'));
      if (b.length) sections.push('[NAS Telescopic 영문 치수 일치 도면]\n' + b.join('\n'));
      if (r3d5m.stdout) {
        const seen5m = new Set();
        const mLines = r3d5m.stdout.split(/\r?\n/).filter(l => l.startsWith('Z:\\') && !/\.bak$/i.test(l)).filter(l => {
          const base = path.basename(l.split('\t')[0]).toLowerCase();
          if (seen5m.has(base)) return false;
          seen5m.add(base);
          return /\.dwg$/i.test(base);
        }).slice(0, 5).map(l => `- ${l.split('\t')[0]}`);
        if (mLines.length) {
          sections.push('[3단 5M 신축 규격(TB3ST 5M: 본체 5000 + 인출 5000 = 총길이 10000mm)]\n' + mLines.join('\n'));
        }
      }
      if (c.length) sections.push('[NAS 004.신축 폴더 내 치수 일치]\n' + c.join('\n'));
      if (dimComma !== dim && !sections.length) {
        const rCom = await runNas(['text', dimComma, '--in', '004.신축', '--max', '6']);
        const dLines = parseBlocks(rCom.stdout);
        if (dLines.length) sections.push('[NAS 004.신축 콤마 치수]\n' + dLines.join('\n'));
      }
    } else {
      const [r004, rTel] = await Promise.all([
        runNas(['path', '004.신축', ...extraWords, '--files', '--max', '12']),
        runNas(['path', '텔레스코픽', ...extraWords, '--files', '--max', '8']),
      ]);
      const pLines = [...(r004.stdout || '').split(/\r?\n/), ...(rTel.stdout || '').split(/\r?\n/)].filter(l => l.startsWith('Z:\\'));
      if (pLines.length) sections.push('[NAS 004.신축 / 텔레스코픽 경로]\n' + [...new Set(pLines)].slice(0, 16).join('\n'));
    }
    if (sections.length) return sections.join('\n\n').slice(0, 2600);
  }

  if (!searchTokens.length) return '검색 키워드를 파악하지 못했습니다. 현장명·설비명·규격을 다시 말씀해 주세요.';
  const pathRes = await runNas(['path', ...searchTokens, '--files', '--max', '15']);
  const pathOut = (pathRes.stdout || '').trim();
  const pathCount = Number((pathOut.match(/==\s*(\d+)건/) || [])[1] || 0);
  if (pathCount > 0) return pathOut.slice(0, 2500);

  const hasLongToken = searchTokens.some(t => t.length >= 3);
  if (rawMode === 'nas_text' || hasLongToken) {
    const textArgs = hasLongToken
      ? ['text', ...searchTokens, '--max', '12']
      : ['text', searchTokens[searchTokens.length - 1], '--in', searchTokens[0], '--max', '10'];
    const textRes = await runNas(textArgs, 15000);
    const textOut = (textRes.stdout || textRes.stderr || '').trim();
    if (textOut) return textOut.slice(0, 2500);
  }
  return `NAS 검색 결과 0건 (검색어: ${searchTokens.join(' ')}, 2026-11-17 색인 기준)`;
}

function listClaudeSessions() {
  if (!fs.existsSync(SESSIONS_DIR)) return [];
  const files = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.json'));
  const list = [];
  for (const f of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, f), 'utf8'));
      if (data.sessionId) {
        list.push({
          pid: data.pid,
          sessionId: data.sessionId,
          name: data.name || '(이름없음)',
          status: data.status || 'unknown',
          cwd: data.cwd || '',
          updatedAt: data.updatedAt || data.startedAt || 0,
          isFork: Boolean(data.name && data.name.includes('(fork)')),
        });
      }
    } catch {}
  }
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

function findJsonl(dir, filename) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findJsonl(full, filename);
      if (found) return found;
    } else if (entry.name === filename) {
      return full;
    }
  }
  return null;
}

function readClaudeHistory(sessionId, limit = 16) {
  const jsonl = findJsonl(PROJECTS_DIR, `${sessionId}.jsonl`);
  if (!jsonl) return [];
  const stat = fs.statSync(jsonl);
  const tailBytes = Math.min(stat.size, 512 * 1024);
  const fd = fs.openSync(jsonl, 'r');
  try {
    const buf = Buffer.alloc(tailBytes);
    fs.readSync(fd, buf, 0, tailBytes, stat.size - tailBytes);
    const raw = buf.toString('utf8');
    const lines = raw.split(/\r?\n/);
    if (tailBytes < stat.size) lines.shift(); // drop partial first line
    const msgs = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if ((e.type === 'user' || e.type === 'assistant') && e.message) {
          let text = '';
          if (typeof e.message.content === 'string') {
            text = e.message.content;
          } else if (Array.isArray(e.message.content)) {
            text = e.message.content
              .filter(b => b.type === 'text' && b.text)
              .map(b => b.text)
              .join('\n');
          }
          text = text.trim();
          if (text && !text.startsWith('<command-')) {
            msgs.push({
              role: e.type,
              text: text.length > 2000 ? text.slice(0, 2000) + '\n…(생략)' : text,
              timestamp: e.timestamp || '',
            });
          }
        }
      } catch {}
    }
    return msgs.slice(-limit);
  } finally {
    fs.closeSync(fd);
  }
}

function parseDueDate(text) {
  const m = String(text || '').match(/\[기한:\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)\]/);
  return m ? m[1] : '';
}
function readTodoLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const items = [];
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*-\s*\[( |x|X)\]\s*(.+)$/);
    if (m) items.push({ done: m[1].toLowerCase() === 'x', text: m[2].trim(), due: parseDueDate(m[2]) });
  }
  return items;
}
function writeActiveTodos(activeItems) {
  const sorted = [...activeItems].sort((a, b) => {
    if (a.due && b.due) return a.due.localeCompare(b.due);
    if (a.due) return -1;
    if (b.due) return 1;
    return 0;
  });
  const md = '# 진행 중인 할 일 (JarvisHub)\n\n' + sorted.map(it => `- [ ] ${it.text}`).join('\n') + '\n';
  fs.mkdirSync(path.dirname(GDRIVE_TODO_ACTIVE), { recursive: true });
  fs.writeFileSync(GDRIVE_TODO_ACTIVE, md, 'utf8');
  fs.mkdirSync(path.dirname(OBSIDIAN_TODO), { recursive: true });
  fs.writeFileSync(OBSIDIAN_TODO, md, 'utf8');
  invalidateCallScanCache();
  return sorted;
}
function appendDoneTodo(text) {
  const today = localDateStr();
  fs.mkdirSync(path.dirname(GDRIVE_TODO_DONE), { recursive: true });
  const existing = fs.existsSync(GDRIVE_TODO_DONE) ? fs.readFileSync(GDRIVE_TODO_DONE, 'utf8') : '# 완료한 할 일 (JarvisHub)\n\n';
  const next = existing.trimEnd() + `\n- [x] ${text} *(완료: ${today})*\n`;
  fs.writeFileSync(GDRIVE_TODO_DONE, next, 'utf8');
  invalidateCallScanCache();
}
function getExistingTodoNormSet() {
  const norms = new Set();
  for (const p of [GDRIVE_TODO_ACTIVE, GDRIVE_TODO_DONE, OBSIDIAN_TODO]) {
    for (const it of readTodoLines(p)) {
      const k = normActionKey(it.text);
      if (k) norms.add(k);
    }
  }
  return norms;
}
function getCallItemStatusMap(stem, md, existingNorms = getExistingTodoNormSet(), decisions = readCallDecisions()) {
  const map = {};
  const callDec = decisions[stem] || {};
  for (const raw of extractCallActionItemsFromMd(md)) {
    const key = normActionKey(raw);
    if (callDec[key]?.status === 'added' || existingNorms.has(key)) map[raw] = 'added';
    else if (callDec[key]?.status === 'skipped') map[raw] = 'skipped';
    else map[raw] = 'pending';
  }
  return map;
}
function scanCallActionsForReview(days = 7) {
  if (days === 7) {
    const c = getCallScanCache();
    if (c.rev7) return c.rev7;
  }
  const pendingCalls = [];
  let totalPendingCount = 0;
  if (!fs.existsSync(GDRIVE_CALL_TEXT_DIR)) return { pendingCalls, totalPendingCount };
  const cutoff = Date.now() - days * 86400 * 1000;
  const existingNorms = getExistingTodoNormSet();
  const decisions = readCallDecisions();
  const files = fs.readdirSync(GDRIVE_CALL_TEXT_DIR)
    .filter(f => f.endsWith('.md'))
    .map(f => ({ name: f, mtime: fs.statSync(path.join(GDRIVE_CALL_TEXT_DIR, f)).mtimeMs }))
    .filter(f => f.mtime >= cutoff)
    .sort((a, b) => b.mtime - a.mtime);
  for (const f of files) {
    const stem = f.name.replace(/\.md$/i, '');
    const md = fs.readFileSync(path.join(GDRIVE_CALL_TEXT_DIR, f.name), 'utf8');
    const statusMap = getCallItemStatusMap(stem, md, existingNorms, decisions);
    const pendingItems = extractCallActionItemsFromMd(md).filter(raw => statusMap[raw] === 'pending');
    if (!pendingItems.length) continue;
    const sumSec = (md.match(/##\s*핵심 요약\r?\n([\s\S]*?)(?:\r?\n## |\s*$)/) || ['', ''])[1];
    const sumBullets = sumSec.split(/\r?\n/)
      .map(l => l.trim().replace(/\*\*/g, ''))
      .filter(l => l.startsWith('- '))
      .map(l => l.slice(2).trim());
    const cleanBullets = sumBullets.filter(b => !b.startsWith('관련 현장/프로젝트:') && !/^통화\s*내용\s*:?$/.test(b));
    const summaryClean = (cleanBullets.length ? cleanBullets : sumBullets).slice(0, 2).join(' · ');
    totalPendingCount += pendingItems.length;
    pendingCalls.push({
      fileName: f.name,
      stem,
      mtime: f.mtime,
      summary: summaryClean,
      items: pendingItems.map(raw => ({ raw, key: normActionKey(raw), due: parseDueDate(raw) })),
    });
  }
  const resObj = { pendingCalls, totalPendingCount };
  if (days === 7) getCallScanCache().rev7 = resObj;
  return resObj;
}
let reviewDecideChain = Promise.resolve();
async function addItemsToTodosAndCalendar(items, source = '', rawItems = null, opts = {}) {
  const cleanItems = (items || []).map(s => String(s).trim()).filter(Boolean);
  if (!cleanItems.length) return { added: 0, calendarCount: 0 };
  const today = localDateStr();
  const current = getActiveTodos();
  const existingKeys = new Set(current.map(c => normActionKey(c.text)));
  let added = 0;
  for (const it of cleanItems) {
    const k = normActionKey(it);
    if (k && existingKeys.has(k)) continue;
    if (k) existingKeys.add(k);
    const text = `${it}${source ? ` *(출처: ${source}, ${today})*` : ` *(${today})*`}`;
    current.push({ done: false, text, due: parseDueDate(text) });
    added++;
  }
  if (added > 0) {
    writeActiveTodos(current);
    if (globalThis.__calCache) globalThis.__calCache.clear();
  }
  const stem = String(source || '').replace(/\.md$/i, '').trim();
  if (stem) {
    const decisions = readCallDecisions();
    if (!decisions[stem]) decisions[stem] = {};
    const recordList = Array.isArray(rawItems) && rawItems.length ? rawItems : cleanItems;
    for (const rItem of recordList) {
      const k = normActionKey(rItem);
      if (k) decisions[stem][k] = { status: 'added', raw: rItem, ts: Date.now() };
    }
    for (const cItem of cleanItems) {
      const k = normActionKey(cItem);
      if (k) decisions[stem][k] = { status: 'added', raw: cItem, ts: Date.now() };
    }
    writeCallDecisions(decisions);
  }
  let calendarCount = 0;
  const cfg = loadAppConfig();
  if (cfg.appsScriptUrl && added > 0) {
    const calItems = cleanItems.map(it => {
      const dm = it.match(/\[기한:\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)\]/);
      return { text: it.replace(/\[기한:[^\]]+\]/g, '').trim(), due: dm ? dm[1] : '' };
    }).filter(x => x.due);
    if (calItems.length) {
      const syncCalPromise = fetch(cfg.appsScriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: cfg.appsScriptToken || 'jarvis-jarvishub',
          action: 'add_todos',
          source,
          items: calItems,
        }),
      }).then(r => r.json()).then(gJson => {
        if (globalThis.__calCache) globalThis.__calCache.clear();
        refreshGCalWindowBg();
        return gJson.calendarCount || 0;
      }).catch(e => {
        console.error('[AppsScript Calendar Error]', e.message);
        return 0;
      });
      if (opts.asyncCalendar) {
        calendarCount = calItems.length;
      } else {
        calendarCount = await syncCalPromise;
      }
    }
  }
  return { added, calendarCount };
}
function getActiveTodos() {
  if (fs.existsSync(GDRIVE_TODO_ACTIVE)) {
    return readTodoLines(GDRIVE_TODO_ACTIVE).filter(it => !it.done);
  }
  if (fs.existsSync(OBSIDIAN_TODO)) {
    const active = readTodoLines(OBSIDIAN_TODO).filter(it => !it.done);
    if (active.length) return writeActiveTodos(active);
  }
  return [];
}
function getMonthlyLiveMinutes() {
  const ym = localMonthStr();
  try {
    if (fs.existsSync(LIVE_USAGE_FILE)) {
      const usage = JSON.parse(fs.readFileSync(LIVE_USAGE_FILE, 'utf8') || '{}');
      return Number(((usage[ym] || 0) / 60).toFixed(1));
    }
  } catch {}
  return 0;
}
function extractTelosPriorities() {
  const raw = readTelosText();
  if (!raw) return [];
  const sec = raw.match(/##\s*2\.[^\n]*\r?\n([\s\S]*?)(?:\r?\n##\s|$)/);
  const block = sec ? sec[1] : raw;
  return block.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('- ')).map(l => l.slice(2).trim());
}
function readRecentCallsList(hours = 72, maxItems = 5) {
  if (hours === 72 && maxItems === 5) {
    const c = getCallScanCache();
    if (c.recent72_5) return c.recent72_5;
  }
  const list = [];
  if (!fs.existsSync(GDRIVE_CALL_TEXT_DIR)) return list;
  const cutoff = Date.now() - hours * 3600 * 1000;
  const files = fs.readdirSync(GDRIVE_CALL_TEXT_DIR)
    .filter(f => f.endsWith('.md'))
    .map(f => ({ name: f, mtime: fs.statSync(path.join(GDRIVE_CALL_TEXT_DIR, f)).mtimeMs }))
    .filter(f => f.mtime >= cutoff)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, maxItems);
  for (const f of files) {
    const txt = fs.readFileSync(path.join(GDRIVE_CALL_TEXT_DIR, f.name), 'utf8');
    const sumMatch = txt.match(/## 핵심 요약\r?\n([\s\S]*?)(?:\r?\n## |\s*$)/);
    const actMatch = txt.match(/## 결정사항 및 할 일\r?\n([\s\S]*?)(?:\r?\n## |\s*$)/);
    list.push({
      fileName: f.name,
      stem: f.name.replace(/\.md$/, ''),
      mtime: f.mtime,
      summary: sumMatch ? sumMatch[1].trim() : '',
      actions: actMatch ? actMatch[1].trim() : '',
    });
  }
  if (hours === 72 && maxItems === 5) getCallScanCache().recent72_5 = list;
  return list;
}
function readRecentWindowsList(dateStr = localDateStr(), limit = 20) {
  const p = path.join(WINDOW_HISTORY_DIR, `${dateStr}.log`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(-limit);
}
async function buildProactiveBriefingText(type = 'morning') {
  const now = new Date();
  const todayStr = localDateStr(now);
  const todos = getActiveTodos();
  const priorities = extractTelosPriorities().slice(0, 3);
  if (type === 'evening') {
    const dueOrOverdue = todos.filter(t => t.due && t.due.slice(0, 10) <= todayStr);
    if (!dueOrOverdue.length) return '';
    return [
      `🌆 [자비스 퇴근 전 점검] (${todayStr})`,
      `아직 완료되지 않은 오늘/기한경과 할 일 ${dueOrOverdue.length}건:`,
      ...dueOrOverdue.slice(0, 6).map(t => `• ${t.text}`),
    ].join('\n');
  }
  const tmrStr = localDateStr(new Date(now.getTime() + 86400000));
  const calData = await fetchCalendarEvents(`${todayStr}T00:00:00+09:00`, `${tmrStr}T23:59:59+09:00`);
  const todayEvents = (calData.events || []).filter(e => e.date === todayStr);
  const dueOrOverdue = todos.filter(t => t.due && t.due.slice(0, 10) <= todayStr);
  const lines = [`☀️ [자비스 아침 브리핑] (${todayStr})`];
  if (todayEvents.length) {
    lines.push(`\n📅 오늘 일정 (${todayEvents.length}건)`);
    for (const ev of todayEvents.slice(0, 5)) lines.push(`• ${ev.startTime ? ev.startTime + ' ' : ''}${String(ev.title || '').replace(/^\[자비스\]\s*/, '')}`);
  } else {
    lines.push('\n📅 오늘 등록된 구글 캘린더 일정 없음');
  }
  if (dueOrOverdue.length) {
    lines.push(`\n⏰ 오늘 마감/기한 경과 (${dueOrOverdue.length}건)`);
    for (const t of dueOrOverdue.slice(0, 5)) lines.push(`• ${t.text}`);
  }
  if (priorities.length) {
    lines.push(`\n🎯 핵심 우선순위 (TELOS)`);
    for (const p of priorities) lines.push(`• ${p.replace(/\*\*/g, '')}`);
  }
  lines.push(`\n✅ 전체 미완료 할 일: ${todos.length}건`);
  return lines.join('\n');
}

function normCallStemServer(s) {
  return String(s || '')
    .normalize('NFC')
    .replace(/[\uFE0E\uFE0F]/g, '')
    .replace(/\.(md|txt|m4a|mp3|wav|ogg|amr|3gp)$/i, '')
    .trim();
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon',
  '.apk': 'application/vnd.android.package-archive',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    // API: Health
    if (pathname === '/api/health' && req.method === 'GET') {
      return jsonResponse(res, 200, { ok: true, host: os.hostname(), time: new Date().toISOString() });
    }

    // API: Sync bridge config (Tailnet-only) for phone standalone fallback
    if (pathname === '/api/config/bridge' && req.method === 'GET') {
      const cfg = loadAppConfig();
      return jsonResponse(res, 200, {
        ok: true,
        geminiApiKey: readGeminiKeyFromEnv(),
        appsScriptUrl: cfg.appsScriptUrl || '',
        appsScriptToken: cfg.appsScriptToken || 'jarvis-jarvishub',
        glossary: readGlossary(),
      });
    }

    // API: Serve 15s voice anchor audio for phone-direct speaker diarization
    if (pathname === '/api/voice-anchor' && req.method === 'GET') {
      const anchorPath = path.join(__dirname, 'my_voice_anchor.m4a');
      if (!fs.existsSync(anchorPath)) return jsonResponse(res, 404, { ok: false, error: 'no anchor' });
      const buf = fs.readFileSync(anchorPath);
      res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
      res.end(buf);
      return;
    }

    if (pathname === '/api/config/apps-script' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const cfg = loadAppConfig();
      cfg.appsScriptUrl = String(body.url || '').trim();
      if (body.token) cfg.appsScriptToken = String(body.token).trim();
      saveAppConfig(cfg);
      return jsonResponse(res, 200, { ok: true, appsScriptUrl: cfg.appsScriptUrl });
    }

    // API: List live Claude sessions
    if (pathname === '/api/claude/sessions' && req.method === 'GET') {
      return jsonResponse(res, 200, { sessions: listClaudeSessions() });
    }

    // API: Read Claude session recent history
    if (pathname === '/api/claude/history' && req.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      if (!/^[a-zA-Z0-9-]+$/.test(id)) return jsonResponse(res, 400, { error: 'Invalid session id' });
      return jsonResponse(res, 200, { messages: readClaudeHistory(id, 18) });
    }

    // API: Send message to live Claude session
    if (pathname === '/api/claude/send' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const { sessionName, message } = body;
      if (!sessionName || !message) return jsonResponse(res, 400, { error: 'sessionName and message required' });
      const r = await runProcess(process.execPath, [
        RELAY_SCRIPT,
        '--session', sessionName,
        '--message', message,
        '--timeout', '180',
      ], { timeoutMs: 210000 });

      const match = r.stdout.match(/=== LIVE SESSION REPLY ===\r?\n([\s\S]*?)\r?\n=== END REPLY ===/);
      const reply = match ? match[1].trim() : (r.stdout.trim() || r.stderr.trim() || '응답을 받지 못했습니다.');
      return jsonResponse(res, 200, { ok: Boolean(match), reply, raw: r.stdout });
    }

    // API: Hermes chat (GPT / Claude + Obsidian + NAS + Tools + Multimodal Images/PDF)
    if (pathname === '/api/hermes/chat' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req, 35 * 1024 * 1024)).toString('utf8'));
      const { message, attachments, sessionId, provider, model } = body;
      const rawAtts = Array.isArray(attachments) ? attachments.slice(0, 6) : [];
      const userText = String(message || '').trim() || (rawAtts.length ? '첨부한 이미지/파일 내용을 확인하고 핵심을 정리해 줘.' : '');
      if (!userText && !rawAtts.length) return jsonResponse(res, 400, { error: 'message or attachments required' });

      const savedAtts = [];
      if (rawAtts.length) {
        fs.mkdirSync(CHAT_UPLOADS_DIR, { recursive: true });
        const extMap = {
          'image/jpeg': '.jpg',
          'image/jpg': '.jpg',
          'image/png': '.png',
          'image/webp': '.webp',
          'image/gif': '.gif',
          'image/bmp': '.bmp',
          'application/pdf': '.pdf',
        };
        for (let idx = 0; idx < rawAtts.length; idx++) {
          const att = rawAtts[idx] || {};
          const b64 = String(att.base64 || '').replace(/^data:[^;]+;base64,/, '');
          if (!b64) continue;
          const mimeType = String(att.mimeType || 'image/png').toLowerCase();
          const origName = String(att.name || `upload_${idx + 1}`).trim();
          const origExt = path.extname(origName).toLowerCase();
          const ext = extMap[mimeType] || (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.pdf'].includes(origExt) ? origExt : '.png');
          const safeBase = (path.basename(origName, origExt).replace(/[^a-zA-Z0-9가-힣._-]/g, '_').slice(0, 40)) || `img_${idx + 1}`;
          const savedName = `${Date.now()}_${idx}_${safeBase}${ext}`;
          const localPath = path.join(CHAT_UPLOADS_DIR, savedName);
          fs.writeFileSync(localPath, Buffer.from(b64, 'base64'));
          savedAtts.push({
            localPath,
            url: `/chat_uploads/${encodeURIComponent(savedName)}`,
            name: origName || savedName,
            mimeType,
            base64: b64,
          });
        }
      }

      const imageAtts = savedAtts.filter(a => a.mimeType.startsWith('image/'));
      const pdfAtts = savedAtts.filter(a => a.mimeType === 'application/pdf' || a.localPath.endsWith('.pdf'));

      let multiVisionSummary = '';
      if (savedAtts.length > 1 || pdfAtts.length > 0) {
        try {
          const apiKey = readGeminiKeyFromEnv();
          if (apiKey) {
            const parts = savedAtts.map(a => ({ inline_data: { mime_type: a.mimeType, data: a.base64 } }));
            parts.push({ text: '첨부된 모든 이미지/문서의 텍스트, 수치, 화면 내용, 핵심 요소를 빠짐없이 정확히 판독해 요약해 주세요.' });
            const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.2 } }),
            });
            const gJson = await gRes.json();
            multiVisionSummary = (gJson.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
          }
        } catch {}
      }

      let fullQuery = userText;
      if (savedAtts.length) {
        fullQuery += '\n\n[첨부 파일 원본 경로]\n' + savedAtts.map((a, i) => `${i + 1}. ${a.name}: ${a.localPath}`).join('\n');
      }
      if (multiVisionSummary) {
        fullQuery += `\n\n[다중 첨부/문서 시각 판독 참고]\n${multiVisionSummary}`;
      }

      const tmpQueryFile = path.join(os.tmpdir(), `jarvis_q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.txt`);
      fs.writeFileSync(tmpQueryFile, fullQuery, 'utf8');

      let r = { code: -1, stdout: '', stderr: '' };
      let nextSessionId = sessionId || '';
      let reply = '';
      try {
        const runHermes = async (useSessionId) => {
          const args = ['chat', '--query-file', tmpQueryFile];
          if (imageAtts.length >= 1) args.push('--image', imageAtts[0].localPath);
          if (useSessionId) args.push('--resume', useSessionId);
          if (provider) args.push('--provider', provider);
          if (model) args.push('--model', model);
          return await runProcess(HERMES_EXE, args, { cwd: 'D:\\', timeoutMs: 240000 });
        };

        r = await runHermes(sessionId);
        const combinedCheck = `${r.stdout || ''}\n${r.stderr || ''}`;
        if (sessionId && /This chat is open in another Hermes window\/terminal/i.test(combinedCheck)) {
          // Session locked by another concurrent/stale turn -> auto-recover with a fresh session
          r = await runHermes('');
        }
        const rawOut = (r.stdout || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
        const sessMatch = rawOut.match(/Session:\s+(\S+)/);
        nextSessionId = sessMatch ? sessMatch[1].trim() : (sessionId || '');

        const markerIdx = rawOut.lastIndexOf('☤ Hermes');
        if (markerIdx !== -1) {
          let after = rawOut.slice(markerIdx + '☤ Hermes'.length).replace(/^\r?\n/, '');
          // Cut off trailing divider + session footer
          after = after.replace(/\r?\n─{10,}\r?\n[\s\S]*$/, '');
          after = after.replace(/\r?\nResume this session with:[\s\S]*$/, '');
          after = after.replace(/\r?\nSession:\s+[\s\S]*$/, '');
          reply = after.trim();
        }
        if (!reply) {
          reply = rawOut
            .replace(/^Query:.*\r?\n/gm, '')
            .replace(/\r?\nResume this session with:[\s\S]*$/, '')
            .trim() || r.stderr.trim() || '응답 없음';
        }
      } finally {
        try { fs.unlinkSync(tmpQueryFile); } catch {}
      }

      if (savedAtts.length > 0 && (r.code !== 0 || !reply || reply === '응답 없음')) {
        try {
          const apiKey = readGeminiKeyFromEnv();
          if (apiKey) {
            const parts = savedAtts.map(a => ({ inline_data: { mime_type: a.mimeType, data: a.base64 } }));
            parts.push({ text: userText });
            const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.2 } }),
            });
            const gJson = await gRes.json();
            const gReply = (gJson.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
            if (gRes.ok && gReply) {
              reply = gReply;
              r.code = 0;
            }
          }
        } catch {}
      }

      const publicImages = savedAtts.map(a => ({ url: a.url, name: a.name, mimeType: a.mimeType }));
      appendChatHistory({ role: 'user', text: userText, via: 'text', images: publicImages });
      appendChatHistory({ role: 'ai', text: reply, via: 'text' });
      return jsonResponse(res, 200, { ok: r.code === 0 || Boolean(reply && reply !== '응답 없음'), reply, sessionId: nextSessionId, images: publicImages });
    }

    // API: Persistent Chat History (PC <-> Phone synced KakaoTalk-style history)
    if (pathname === '/api/chat/history' && req.method === 'GET') {
      return jsonResponse(res, 200, { ok: true, messages: readChatHistory() });
    }
    if (pathname === '/api/chat/history/append' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (body.text) appendChatHistory(body);
      return jsonResponse(res, 200, { ok: true });
    }
    if (pathname === '/api/chat/history/clear' && req.method === 'POST') {
      try { fs.writeFileSync(CHAT_HISTORY_FILE, '[]', 'utf8'); } catch {}
      return jsonResponse(res, 200, { ok: true });
    }

    // API: TELOS Context Compass (read/write)
    if (pathname === '/api/telos' && req.method === 'GET') {
      return jsonResponse(res, 200, { ok: true, content: readTelosText() });
    }
    if (pathname === '/api/telos' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const content = String(body.content || '');
      fs.mkdirSync(path.dirname(OBSIDIAN_TELOS), { recursive: true });
      fs.writeFileSync(OBSIDIAN_TELOS, content, 'utf8');
      try {
        fs.mkdirSync(path.dirname(GDRIVE_TELOS), { recursive: true });
        fs.writeFileSync(GDRIVE_TELOS, content, 'utf8');
      } catch {}
      return jsonResponse(res, 200, { ok: true });
    }

    // API: Lightweight Window Activity Timeline
    if (pathname === '/api/activity/windows' && req.method === 'GET') {
      const dateStr = url.searchParams.get('date') || localDateStr();
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      let lines = readRecentWindowsList(dateStr, 200);
      if (q) lines = lines.filter(l => l.toLowerCase().includes(q));
      return jsonResponse(res, 200, { ok: true, date: dateStr, lines: lines.slice(-60) });
    }

    // API: LifeOS Pulse Dashboard (0-token unified status)
    if (pathname === '/api/pulse' && req.method === 'GET') {
      const now = new Date();
      const todayStr = localDateStr(now);
      const tmrStr = localDateStr(new Date(now.getTime() + 86400000));
      const todos = getActiveTodos().map((it, idx) => ({ idx, ...it }));
      const overdueCount = todos.filter(t => t.due && t.due.slice(0, 10) < todayStr).length;
      const todayDueCount = todos.filter(t => t.due && t.due.slice(0, 10) === todayStr).length;
      const calData = await fetchCalendarEvents(`${todayStr}T00:00:00+09:00`, `${tmrStr}T23:59:59+09:00`);
      const events = calData.events || [];
      const todayEvents = events.filter(e => e.date === todayStr);
      const tomorrowEvents = events.filter(e => e.date === tmrStr);
      const state = readProactiveState();
      const claudeSessionCount = listClaudeSessions().filter(s => !s.isFork).length;
      const rev = scanCallActionsForReview(7);
      return jsonResponse(res, 200, {
        ok: true,
        todayStr,
        telosPriorities: extractTelosPriorities(),
        todos,
        overdueCount,
        todayDueCount,
        todayEvents,
        tomorrowEvents,
        recentCalls: readRecentCallsList(72, 5),
        recentWindows: readRecentWindowsList(todayStr, 10),
        monthlyLiveMinutes: getMonthlyLiveMinutes(),
        claudeSessionCount,
        pendingCallActionsCount: rev.totalPendingCount,
        proactiveEnabled: state.enabled !== false,
      });
    }

    // API: Native JarvisHub App Notification Queue (PC Tray + Android App)
    if (pathname === '/api/notifications/pull' && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') || 0);
      const queue = readNotificationsQueue();
      const latestTs = queue.length ? queue[queue.length - 1].ts : Date.now();
      if (since <= 0) {
        return jsonResponse(res, 200, { ok: true, latestTs, items: [] });
      }
      const items = queue.filter(x => Number(x.ts || 0) > since);
      return jsonResponse(res, 200, { ok: true, latestTs, items });
    }

    // API: Proactive Chief-of-Staff Controls
    if (pathname === '/api/proactive/toggle' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const st = readProactiveState();
      st.enabled = typeof body.enabled === 'boolean' ? body.enabled : !st.enabled;
      writeProactiveState(st);
      return jsonResponse(res, 200, { ok: true, enabled: st.enabled });
    }
    if (pathname === '/api/proactive/trigger' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (body.type === 'call_review') {
        const rev = scanCallActionsForReview(7);
        const notif = buildCallReviewCountReminder(rev);
        const item = enqueueAppNotification({ title: notif.title, body: notif.body, tab: 'call_review' });
        return jsonResponse(res, 200, { ok: true, sent: true, item, preview: notif.body });
      }
      const type = body.type === 'evening' ? 'evening' : 'morning';
      let msg = await buildProactiveBriefingText(type);
      if (!msg && type === 'evening') {
        msg = `🌆 [자비스 퇴근 전 점검] (${localDateStr()})\n오늘 마감 미완료 할 일이 모두 처리되어 깨끗합니다!`;
      }
      const title = type === 'evening' ? '🌆 자비스 퇴근 전 점검' : `☀️ 자비스 아침 브리핑 (${localDateStr()})`;
      const item = enqueueAppNotification({ title, body: msg, tab: 'tools' });
      return jsonResponse(res, 200, { ok: true, sent: true, item, preview: msg });
    }

    if (pathname === '/api/boot-status' && req.method === 'GET') {
      const cfg = loadAppConfig();
      const totalMemGb = +(os.totalmem() / (1024 ** 3)).toFixed(1);
      const usedMemGb = +((os.totalmem() - os.freemem()) / (1024 ** 3)).toFixed(1);
      const cpuPct = sampleCpuPct();
      const memPct = Math.max(1, Math.min(100, Math.round((usedMemGb / Math.max(1, totalMemGb)) * 100)));
      let diskFreeGb = 0;
      try {
        const targetDrive = fs.existsSync('D:\\') ? 'D:\\' : 'C:\\';
        const st = fs.statfsSync(targetDrive);
        diskFreeGb = Math.round((st.bavail * st.bsize) / (1024 ** 3));
      } catch {}
      const claudeCount = listClaudeSessions().filter(s => !s.isFork).length;
      const nasOk = fs.existsSync('Z:\\');
      const whisperOk = fs.existsSync(WHISPER_PY);
      const hermesOk = fs.existsSync(HERMES_EXE);
      const pendingCalls = scanCallActionsForReview(7).totalPendingCount || 0;
      const activeTodos = getActiveTodos().length;
      const todayStr = localDateStr();
      const todayEvents = filterOutJarvisMirrorEvents(gcalStore.events || []).filter(ev => String(ev.date || '') === todayStr).length;
      return jsonResponse(res, 200, {
        ok: true,
        ownerTitle: cfg.ownerTitle || '보스',
        subtitle: cfg.orgSubtitle || '나만의 AI 비서',
        whisper: whisperOk ? 'READY' : 'CLOUD',
        hermes: hermesOk ? 'ONLINE' : 'STANDBY',
        claudeLabel: claudeCount > 0 ? `${claudeCount} ACTIVE` : 'READY',
        nas: nasOk ? 'CONNECTED' : 'STANDBY',
        memUsedGb: usedMemGb,
        memTotalGb: totalMemGb,
        cpuPct,
        memPct,
        diskFreeGb,
        pendingCalls,
        activeTodos,
        todayEvents,
        hostLine: `${os.hostname()} · Windows 11 · JarvisHub v2.5`,
      }, { 'Access-Control-Allow-Origin': '*' });
    }

    if (pathname === '/api/boot-sequence/trigger' && req.method === 'POST') {
      const exePath = path.join(__dirname, 'JarvisBootHud.exe');
      if (!fs.existsSync(exePath)) {
        return jsonResponse(res, 404, { ok: false, error: 'JarvisBootHud.exe not found' });
      }
      const child = spawn(exePath, [], { cwd: __dirname, detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      return jsonResponse(res, 200, { ok: true, launched: true });
    }

    // API: Unified Jarvis Live Voice (Gemini 2.5 Flash Native Audio + ALL 8 PC Tools!)
    if (pathname === '/api/live/usage' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const sec = Math.max(0, Number(body.seconds || 0));
      const ym = localMonthStr();
      let usage = {};
      try { if (fs.existsSync(LIVE_USAGE_FILE)) usage = JSON.parse(fs.readFileSync(LIVE_USAGE_FILE, 'utf8') || '{}'); } catch {}
      usage[ym] = Math.round((usage[ym] || 0) + sec);
      fs.writeFileSync(LIVE_USAGE_FILE, JSON.stringify(usage, null, 2), 'utf8');
      return jsonResponse(res, 200, { ok: true, month: ym, monthlyMinutes: Number((usage[ym] / 60).toFixed(1)) });
    }

    if (pathname === '/api/live/session-config' && req.method === 'GET') {
      const apiKey = readGeminiKeyFromEnv();
      if (!apiKey) return jsonResponse(res, 500, { ok: false, error: 'GEMINI_API_KEY가 없습니다.' });
      const monthlyMinutes = getMonthlyLiveMinutes();

      // Inject compact TELOS + recent context + active todos
      const telosSnap = readTelosText().slice(0, 1200);
      const recentHist = readChatHistory().slice(-6).map(m => `${m.role === 'user' ? 'YourName' : '자비스'}: ${m.text.slice(0, 180)}`).join('\n');
      const todoSnap = getActiveTodos().slice(0, 12).map(t => `- [ ] ${t.text}`).join('\n');

      const todayStr = new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
      const systemInstruction = `너는 MyCompany YourName 프로의 개인 AI 비서 '자비스'야.
호칭은 반드시 "프로님" 또는 "사용자님"으로 불러. (차장님·팀장님 금지)
오늘은 ${todayStr}이다.
지금은 YourName 프로와 실시간 음성 전화 통화 중이다.
규칙:
1. 한국어로 자연스럽고 친근한 구어체 존댓말로 대답해.
2. 전화 통화 중이므로 핵심만 2~3문장(5~10초)으로 아주 간결하게 말해. 길게 나열하지 마.
3. NAS 도면, 내 PC 도면, 슬랙, 회사 메일, 캘린더 일정, 할 일, 통화 기록, 방금 보던 PC 창/도면을 물어보면 반드시 제공된 도구를 호출해서 실제 데이터를 확인한 뒤 대답해. 절대 지어내지 마.
4. 도구가 필요한 질문이면 말로만 "찾아볼게요"라고 멈추지 말고, 반드시 즉시 해당 도구를 호출(function call)해서 결과를 받은 뒤 한 번에 구체적인 파일명·수치로 답해.
5. 복잡한 종합 보고서나 옵시디언 문서 정리가 필요하면 ask_hermes 도구를 호출해.
6. 설비 길이·폭(B/F)·높이(H)·스트로크·규격 문맥에서 한글 수사나 발음 오인식('만'/'길이만'/'기대한 만정'→10000, '천오백'→1500, '칠백일십'→710 등)이 나오면 반드시 아라비아 숫자(mm 단위)로 해석해서 search_nas에 넣어. NAS에서 신축 컨베이어(Telescopic C/V)는 '004.신축' 및 '텔레스코픽' 폴더에 있으며, 예컨대 3단 5M(TB3ST 5M)가 접었을 때 5000mm·다 뽑았을 때 총길이 10000mm 규격이다. NAS 질문이면 mode를 'nas_path' 또는 'nas_text'로 호출해.
${telosSnap ? `\n[나의 핵심 목표·우선순위 (TELOS)]\n${telosSnap}` : ''}
${todoSnap ? `\n[현재 미완료 할 일]\n${todoSnap}` : ''}
${recentHist ? `\n[직전 대화 맥락]\n${recentHist}` : ''}`;

      const tools = [{
        functionDeclarations: [
          {
            name: 'search_nas',
            description: '회사 설계 NAS(Z:) 또는 내 PC 바탕화면 도면(경로/DWG 글자DB)을 검색합니다.',
            behavior: 'BLOCKING',
            parameters: {
              type: 'OBJECT',
              properties: {
                query: { type: 'STRING', description: '검색할 현장명, 도면번호, 설비·치수 키워드 (예: 신축 10000, 물류센터, 프로젝트A)' },
                mode: { type: 'STRING', description: '검색 대상: nas_path(NAS 경로), nas_text(NAS 도면 글자DB), local_path(내PC 파일경로), local_text(내PC 도면 글자DB). NAS/신축 질문이면 nas_path 또는 nas_text 사용' }
              },
              required: ['query']
            }
          },
          {
            name: 'search_calls',
            description: '분석된 전화 통화 기록 본문과 최근 통화 목록에서 특정 사람 이름이나 키워드를 검색합니다.',
            behavior: 'BLOCKING',
            parameters: {
              type: 'OBJECT',
              properties: {
                query: { type: 'STRING', description: '검색할 사람 이름이나 대화 키워드 (예: 홍길동, 김철수, 말발굽)' }
              },
              required: ['query']
            }
          },
          {
            name: 'get_calendar_and_todos',
            description: '구글 캘린더 일정과 미완료 할 일 목록을 조회합니다.',
            behavior: 'BLOCKING',
            parameters: {
              type: 'OBJECT',
              properties: {
                days: { type: 'INTEGER', description: '오늘부터 며칠치 일정을 볼지 (기본 14)' }
              }
            }
          },
          {
            name: 'add_todo',
            description: '새로운 할 일을 할 일 체크리스트와 구글 캘린더에 등록합니다.',
            behavior: 'BLOCKING',
            parameters: {
              type: 'OBJECT',
              properties: {
                text: { type: 'STRING', description: '할 일 내용' },
                due: { type: 'STRING', description: '마감 날짜 YYYY-MM-DD 형식 (선택)' }
              },
              required: ['text']
            }
          },
          {
            name: 'read_slack',
            description: '회사 슬랙(your-workspace)의 채널 목록이나 최근 메시지, 검색 결과를 읽기 전용으로 조회합니다.',
            behavior: 'BLOCKING',
            parameters: {
              type: 'OBJECT',
              properties: {
                query: { type: 'STRING', description: '슬랙에서 검색할 키워드 또는 현장명' }
              },
              required: ['query']
            }
          },
          {
            name: 'read_mail',
            description: '하이웍스 회사 메일(your-work@company.com)의 최근 메일이나 특정 키워드 메일을 읽기 전용으로 조회합니다.',
            behavior: 'BLOCKING',
            parameters: {
              type: 'OBJECT',
              properties: {
                query: { type: 'STRING', description: '검색 키워드 (비우면 최근 메일 5건 조회)' }
              }
            }
          },
          {
            name: 'get_pc_activity',
            description: '내 PC에서 오늘 또는 특정 날짜/시간대에 열어봤던 프로그램·CAD 도면·웹페이지 활성 창 기록을 조회합니다.',
            behavior: 'BLOCKING',
            parameters: {
              type: 'OBJECT',
              properties: {
                date: { type: 'STRING', description: '조회할 날짜 YYYY-MM-DD (생략 시 오늘)' },
                query: { type: 'STRING', description: '시간대(예: 14:) 또는 창/도면 키워드 (선택)' }
              }
            }
          },
          {
            name: 'ask_hermes',
            description: '복잡한 다단계 종합 조사, 옵시디언 문서 작성/정리 등 고급 추론이 필요할 때 헤르메스(GPT-6)에게 작업을 위임합니다.',
            behavior: 'BLOCKING',
            parameters: {
              type: 'OBJECT',
              properties: {
                question: { type: 'STRING', description: '헤르메스에게 시킬 상세 요청' }
              },
              required: ['question']
            }
          }
        ]
      }];

      return jsonResponse(res, 200, {
        ok: true,
        wsUrl: `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`,
        model: 'models/gemini-3.8-live',
        monthlyMinutes,
        systemInstruction,
        tools,
      });
    }

    if (pathname === '/api/live/tool' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const name = String(body.name || '');
      const args = body.args || {};
      try {
        if (name === 'search_nas') {
          const q = String(args.query || '').trim();
          const mode = String(args.mode || 'nas_path');
          const out = await runSmartNasSearch(q, mode);
          return jsonResponse(res, 200, { ok: true, result: out });
        }
        if (name === 'search_calls') {
          const q = String(args.query || '').trim().toLowerCase();
          const hits = [];
          if (fs.existsSync(GDRIVE_CALL_TEXT_DIR)) {
            const files = fs.readdirSync(GDRIVE_CALL_TEXT_DIR).filter(f => f.endsWith('.md')).sort().reverse();
            for (const f of files) {
              const content = fs.readFileSync(path.join(GDRIVE_CALL_TEXT_DIR, f), 'utf8');
              if (!q || f.toLowerCase().includes(q) || content.toLowerCase().includes(q)) {
                const summary = (content.match(/##\s*핵심\s*요약[\s\S]*?(?=\n##|$)/) || [''])[0].slice(0, 350);
                hits.push(`[${f.replace(/\.md$/, '')}]\n${summary || content.slice(0, 250)}`);
                if (hits.length >= 4) break;
              }
            }
          }
          return jsonResponse(res, 200, { ok: true, result: hits.length ? hits.join('\n\n') : `'${q}' 관련 통화 기록을 찾지 못했습니다.` });
        }
        if (name === 'get_calendar_and_todos') {
          const days = Math.min(30, Math.max(1, Number(args.days || 14)));
          const parts = [];
          const todos = getActiveTodos().slice(0, 15).map(t => `- [ ] ${t.text}`);
          parts.push(`[미완료 할 일 ${todos.length}건]\n` + (todos.join('\n') || '없음'));
          const startIso = `${localDateStr()}T00:00:00+09:00`;
          const endIso = `${localDateStr(new Date(Date.now() + days * 86400000))}T23:59:59+09:00`;
          const cd = await fetchCalendarEvents(startIso, endIso);
          if (cd.ok && Array.isArray(cd.events)) {
            parts.push(`[구글 캘린더 ${cd.events.length}건]\n` + cd.events.slice(0, 15).map(e => `- ${e.date}${e.startTime ? ' ' + e.startTime : ''} ${e.title}`).join('\n'));
          }
          return jsonResponse(res, 200, { ok: true, result: parts.join('\n\n') || '조회된 일정과 할 일이 없습니다.' });
        }
        if (name === 'add_todo') {
          const text = String(args.text || '').trim();
          const due = String(args.due || '').trim();
          if (!text) return jsonResponse(res, 200, { ok: false, result: '할 일 내용이 비어 있습니다.' });
          const itemStr = due ? `${text} [기한: ${due}]` : text;
          const r = await fetch(`http://127.0.0.1:${PORT}/api/todos/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items: [itemStr] }),
          });
          const d = await r.json();
          return jsonResponse(res, 200, { ok: true, result: d.ok ? `할 일 등록 완료: "${text}"${due ? ` (마감: ${due})` : ''}` : '등록 실패' });
        }
        if (name === 'read_slack') {
          const q = String(args.query || '').trim();
          const slkArgs = q
            ? ['C:\\\\Users\\\\YOUR_USER\\AppData\\Local\\hermes\\tools\\slack_context.mjs', '--query', q]
            : ['C:\\\\Users\\\\YOUR_USER\\AppData\\Local\\hermes\\tools\\slack_context.mjs', '--channels'];
          const r = await runProcess('node', slkArgs, { timeoutMs: 60000 });
          return jsonResponse(res, 200, { ok: true, result: (r.stdout || r.stderr || '슬랙 결과 없음').slice(0, 2500) });
        }
        if (name === 'read_mail') {
          const q = String(args.query || '').trim();
          const pyArgs = q
            ? ['-I', 'C:\\\\Users\\\\YOUR_USER\\AppData\\Local\\hermes\\tools\\hiworks_mail.py', '--search', q, '--scan', '80']
            : ['-I', 'C:\\\\Users\\\\YOUR_USER\\AppData\\Local\\hermes\\tools\\hiworks_mail.py', '--recent', '8'];
          const r = await runProcess(HERMES_PY, pyArgs, { timeoutMs: 30000 });
          return jsonResponse(res, 200, { ok: true, result: (r.stdout || r.stderr || '메일 결과 없음').slice(0, 2500) });
        }
        if (name === 'get_pc_activity') {
          const dateStr = String(args.date || localDateStr()).trim();
          const q = String(args.query || '').trim().toLowerCase();
          let lines = readRecentWindowsList(dateStr, 250);
          if (q) lines = lines.filter(l => l.toLowerCase().includes(q));
          const tail = lines.slice(-30);
          return jsonResponse(res, 200, {
            ok: true,
            result: tail.length ? `[${dateStr} PC 활성 창 기록 ${tail.length}건]\n${tail.join('\n')}` : '해당 시간대 기록된 창 내역이 없습니다.',
          });
        }
        if (name === 'ask_hermes') {
          const q = String(args.question || '').trim();
          const r = await runProcess(HERMES_EXE, ['chat', '-q', q], { cwd: 'D:\\', timeoutMs: 120000 });
          const clean = (r.stdout || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').slice(-2000);
          return jsonResponse(res, 200, { ok: true, result: clean || '헤르메스 응답 없음' });
        }
        return jsonResponse(res, 200, { ok: false, result: `알 수 없는 도구: ${name}` });
      } catch (e) {
        return jsonResponse(res, 200, { ok: false, result: `도구 실행 오류: ${e.message}` });
      }
    }

    // API: Voice transcription via Gemini 3.8 Flash (fast, domain-aware Korean STT) with local fallback
    if (pathname === '/api/voice/transcribe' && req.method === 'POST') {
      const buf = await readBody(req, 20 * 1024 * 1024);
      const apiKey = readGeminiKeyFromEnv();
      if (apiKey) {
        try {
          const b64 = buf.toString('base64');
          const gEntries = Object.entries(readGlossary()).slice(0, 60).map(([w, r]) => `${w}→${r}`).join(', ');
          const gHint = gEntries ? `\n자주 틀리는 단어 교정(오인식→정확표기): ${gEntries}` : '';
          const sttPrompt = `이 한국어 음성을 정확하게 텍스트로 받아쓰세요. 군더더기 설명이나 따옴표 없이 받아쓴 문장만 출력하세요.
자주 나오는 용어: MyCompany, 오토캐드, 레이아웃스튜디오, 스큐컨베이어, 컨베이어, 신축, 텔레스코픽, 710폭, 도면, 가이드, 프레임, BOM, NAS, 옵시디언, 클로드, 제미나이, 헤르메스, 자비스, 프로젝트, 체크리스트.
설비 길이·폭(B/F)·높이·단수·파이 등 치수 문맥에서 들리는 수사(예: 길이 만 정도, 천오백, 칠백일십, 오천)는 반드시 아라비아 숫자(10000, 1500, 710, 5000)로 표기하세요. 예: '신축 길이 10000 정도'.${gHint}`;
          const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{
                parts: [
                  { inline_data: { mime_type: 'audio/webm', data: b64 } },
                  { text: sttPrompt },
                ],
              }],
              generationConfig: { temperature: 0.0 },
            }),
          });
          const gJson = await gRes.json();
          if (gRes.ok) {
            const text = (gJson.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
            if (text) return jsonResponse(res, 200, { ok: true, text: normalizeKoreanDimensionText(text) });
          }
        } catch (e) {
          console.error('[Gemini STT fallback]', e.message);
        }
      }
      const tmpFile = path.join(os.tmpdir(), `jarvis_voice_${Date.now()}.webm`);
      fs.writeFileSync(tmpFile, buf);
      try {
        const r = await runProcess(WHISPER_PY, [path.join(__dirname, 'transcribe.py'), tmpFile], { timeoutMs: 90000 });
        return jsonResponse(res, 200, { ok: r.code === 0, text: normalizeKoreanDimensionText((r.stdout || '').trim()), err: r.stderr });
      } finally {
        try { fs.unlinkSync(tmpFile); } catch {}
      }
    }

    // API: NAS & Local PC Drawing Search
    if (pathname === '/api/nas/search' && req.method === 'GET') {
      const mode = url.searchParams.get('mode') || 'path';
      const qRaw = (url.searchParams.get('q') || '').trim();
      const qNorm = normalizeKoreanDimensionText(qRaw);
      const qTokens = qNorm.split(/\s+/).filter(Boolean);
      const pyExe = fs.existsSync(HERMES_PY) ? HERMES_PY : WHISPER_PY;
      if (mode === 'local_path' || mode === 'local_text') {
        const sub = mode === 'local_path' ? 'path' : 'text';
        const pyArgs = ['-I', path.join(__dirname, 'local_search.py'), sub, qNorm];
        const r = await runProcess(pyExe, pyArgs, { cwd: __dirname, timeoutMs: 30000 });
        return jsonResponse(res, 200, { ok: r.code === 0, output: (r.stdout || r.stderr || '').trim() });
      }
      if (!['path', 'text', 'code', 'info'].includes(mode)) return jsonResponse(res, 400, { error: 'Invalid mode' });
      const pyArgs = ['-I', path.join(NAS_DIR, 'tools', 'nas_search.py'), mode];
      if (mode !== 'info' && qTokens.length) {
        if (mode === 'code') pyArgs.push(qTokens.join(' '));
        else pyArgs.push(...qTokens);
      }
      const r = await runProcess(pyExe, pyArgs, { cwd: NAS_DIR, timeoutMs: 30000 });
      return jsonResponse(res, 200, { ok: r.code === 0, output: (r.stdout || r.stderr || '').trim() });
    }

    // API: Google Calendar Events (Read via Apps Script Bridge, cached 60s)
    if (pathname === '/api/calendar/events' && req.method === 'GET') {
      const start = url.searchParams.get('start') || '';
      const end = url.searchParams.get('end') || '';
      const data = await fetchCalendarEvents(start, end);
      return jsonResponse(res, 200, data);
    }

    // API: Daily Briefing (for JarvisHub Android App notifications & Report tab)
    if (pathname === '/api/briefing/daily' && req.method === 'GET') {
      const now = new Date();
      const todayStr = localDateStr(now);
      const tmrStr = localDateStr(new Date(now.getTime() + 86400000));
      const todos = getActiveTodos();
      const todayTodos = todos.filter(t => t.due && t.due.startsWith(todayStr));
      const tmrTodos = todos.filter(t => t.due && t.due.startsWith(tmrStr));

      const calData = await fetchCalendarEvents(`${todayStr}T00:00:00+09:00`, `${tmrStr}T23:59:59+09:00`);
      const calEvents = calData.events || [];
      const todayCal = calEvents.filter(e => e.date === todayStr);
      const tmrCal = calEvents.filter(e => e.date === tmrStr);

      const lines = [];
      if (todayCal.length) {
        lines.push(`📅 오늘 일정 ${todayCal.length}건: ` + todayCal.slice(0, 3).map(e => (e.startTime ? `${e.startTime} ` : '') + e.title.replace(/^\[자비스\]\s*/, '')).join(' / '));
      } else {
        lines.push('📅 오늘 등록된 캘린더 일정 없음');
      }
      if (todayTodos.length) {
        lines.push(`⏰ 오늘 마감 할 일 ${todayTodos.length}건`);
      }
      if (tmrCal.length || tmrTodos.length) {
        lines.push(`🔔 내일 예정 ${Math.max(tmrCal.length, tmrTodos.length)}건`);
      }
      lines.push(`✅ 전체 미완료 할 일 ${todos.length}건`);

      const slot = url.searchParams.get('slot') || (now.getHours() < 12 ? 'morning' : 'evening');
      const title = slot === 'morning' ? `☀️ 자비스 아침 브리핑 (${todayStr})` : `🌆 자비스 퇴근 전 점검 (${todayStr})`;
      return jsonResponse(res, 200, {
        ok: true,
        date: todayStr,
        slot,
        title,
        summary: lines.join('\n'),
        todayCal,
        tmrCal,
        todayTodos,
        totalTodos: todos.length,
      });
    }

    // API: Obsidian Second Brain index
    if (pathname === '/api/obsidian/index' && req.method === 'GET') {
      const content = fs.existsSync(OBSIDIAN_INDEX) ? fs.readFileSync(OBSIDIAN_INDEX, 'utf8') : 'index.md를 찾을 수 없습니다.';
      return jsonResponse(res, 200, { ok: true, content });
    }

    // API: Get active & recent done To-Do list (Google Drive + Obsidian synced)
    if (pathname === '/api/todos' && req.method === 'GET') {
      const active = getActiveTodos().map((it, idx) => ({ idx, ...it }));
      const done = readTodoLines(GDRIVE_TODO_DONE).slice(-10).reverse().map((it, idx) => ({ idx, ...it }));
      return jsonResponse(res, 200, { ok: true, items: active, doneItems: done });
    }

    // API: Add selected checklist items to Google Drive + Obsidian To-Do
    if (pathname === '/api/todos/add' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const items = Array.isArray(body.items) ? body.items.map(s => String(s).trim()).filter(Boolean) : [];
      const source = String(body.source || '').trim();
      const rawItems = Array.isArray(body.rawItems) ? body.rawItems.map(s => String(s).trim()).filter(Boolean) : null;
      if (!items.length) return jsonResponse(res, 400, { error: '추가할 항목이 없습니다.' });

      const fast = Boolean(body.fast);
      const result = await (reviewDecideChain = reviewDecideChain.catch(() => {}).then(() =>
        addItemsToTodosAndCalendar(items, source, rawItems, { asyncCalendar: fast })
      ));
      return jsonResponse(res, 200, { ok: true, added: result.added, calendarCount: result.calendarCount, path: GDRIVE_TODO_ACTIVE });
    }

    // API: List unreviewed call checklist items (synced across phone & PC, 0 AI tokens)
    if (pathname === '/api/call/review-pending' && req.method === 'GET') {
      const days = Math.min(30, Math.max(1, Number(url.searchParams.get('days') || 7)));
      const rev = scanCallActionsForReview(days);
      return jsonResponse(res, 200, { ok: true, days, totalPendingCount: rev.totalPendingCount, calls: rev.pendingCalls });
    }

    // API: Decide on unreviewed call checklist items ('add' -> todo+calendar, 'skip' -> mark not needed)
    if (pathname === '/api/call/review-decide' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const list = Array.isArray(body.decisions) ? body.decisions : [];
      const fast = Boolean(body.fast);
      const result = await (reviewDecideChain = reviewDecideChain.catch(() => {}).then(async () => {
        const decisions = readCallDecisions();
        const byStemAdd = new Map();
        let skippedCount = 0;
        for (const entry of list) {
          const stem = String(entry.stem || '').replace(/\.md$/i, '').trim();
          const raw = String(entry.raw || '').trim();
          const dec = entry.decision === 'add' ? 'add' : entry.decision === 'skip' ? 'skip' : '';
          if (!stem || !raw || !dec) continue;
          const key = normActionKey(raw);
          if (dec === 'add') {
            if (!byStemAdd.has(stem)) byStemAdd.set(stem, []);
            byStemAdd.get(stem).push({ raw, text: String(entry.text || raw).trim() });
          } else {
            if (!decisions[stem]) decisions[stem] = {};
            decisions[stem][key] = { status: 'skipped', raw, ts: Date.now() };
            skippedCount++;
          }
        }
        if (skippedCount > 0) writeCallDecisions(decisions);
        let addedCount = 0;
        let calendarCount = 0;
        for (const [stem, arr] of byStemAdd.entries()) {
          const r = await addItemsToTodosAndCalendar(arr.map(x => x.text), stem, arr.map(x => x.raw), { asyncCalendar: fast });
          addedCount += r.added;
          calendarCount += r.calendarCount;
        }
        const remainingCount = fast ? undefined : scanCallActionsForReview(7).totalPendingCount;
        return { ok: true, addedCount, skippedCount, calendarCount, remainingCount };
      }));
      return jsonResponse(res, 200, result);
    }

    const deleteGCalTodoEvent = async (rawText, dueStr) => {
      try {
        const cfg = readBridgeConfig();
        const dateOnly = String(dueStr || parseDueDate(rawText) || '').slice(0, 10);
        if (!cfg.appsScriptUrl || !dateOnly) return;
        const cleanTitle = String(rawText || '')
          .replace(/\[기한:[^\]]+\]/g, '')
          .replace(/\*\([^)]+\)\*/g, '')
          .trim();
        if (!cleanTitle) return;
        await fetch(cfg.appsScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: cfg.appsScriptToken || 'jarvis-jarvishub',
            action: 'delete_todo_event',
            title: cleanTitle,
            date: dateOnly,
          }),
          redirect: 'follow',
        });
        if (globalThis.__calCache) globalThis.__calCache.clear();
      } catch {}
    };

    // API: Complete a To-Do item (remove from active Google Drive & Obsidian list -> move to 완료한일.md + delete from Google Calendar in bg)
    if (pathname === '/api/todos/complete' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const removedItem = await (reviewDecideChain = reviewDecideChain.catch(() => {}).then(() => {
        const current = getActiveTodos();
        const targetText = String(body.text || '').trim();
        let pos = targetText ? current.findIndex(x => x.text === targetText) : -1;
        if (pos < 0 && targetText) {
          const nk = normActionKey(targetText);
          if (nk) pos = current.findIndex(x => normActionKey(x.text) === nk);
        }
        if (pos < 0 && Number.isInteger(Number(body.idx))) pos = Number(body.idx);
        if (pos >= 0 && pos < current.length) {
          const [removed] = current.splice(pos, 1);
          writeActiveTodos(current);
          appendDoneTodo(removed.text);
          return removed;
        }
        return null;
      }));
      if (removedItem) {
        deleteGCalTodoEvent(removedItem.text, removedItem.due).then(() => refreshGCalWindowBg()).catch(() => {});
      }
      return jsonResponse(res, 200, { ok: true });
    }

    // API: Restore a recently completed To-Do item back to active list AND remove it from 완료한일.md
    if (pathname === '/api/todos/restore' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const rawText = String(body.text || '').trim();
      const text = rawText.replace(/\s*\*\(완료:[^)]+\)\*\s*$/, '').trim();
      await (reviewDecideChain = reviewDecideChain.catch(() => {}).then(() => {
        if (rawText && fs.existsSync(GDRIVE_TODO_DONE)) {
          const doneLines = fs.readFileSync(GDRIVE_TODO_DONE, 'utf8').split(/\r?\n/);
          let removedOne = false;
          const kept = [];
          for (let i = doneLines.length - 1; i >= 0; i--) {
            if (!removedOne && doneLines[i].includes(rawText)) {
              removedOne = true;
              continue;
            }
            kept.push(doneLines[i]);
          }
          kept.reverse();
          fs.writeFileSync(GDRIVE_TODO_DONE, kept.join('\n'), 'utf8');
          invalidateCallScanCache();
        }
        if (text) {
          const current = getActiveTodos();
          if (!current.some(x => x.text === text)) {
            current.push({ done: false, text, due: parseDueDate(text) });
            writeActiveTodos(current);
            if (globalThis.__calCache) globalThis.__calCache.clear();
          }
        }
      }));
      return jsonResponse(res, 200, { ok: true });
    }

    // API: Permanently delete a To-Do item (active or done)
    if (pathname === '/api/todos/delete' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const delTarget = await (reviewDecideChain = reviewDecideChain.catch(() => {}).then(() => {
        if (body.list === 'done') {
          const rawText = String(body.text || '').trim();
          if (rawText && fs.existsSync(GDRIVE_TODO_DONE)) {
            const doneLines = fs.readFileSync(GDRIVE_TODO_DONE, 'utf8').split(/\r?\n/);
            let removedOne = false;
            const kept = [];
            for (let i = doneLines.length - 1; i >= 0; i--) {
              if (!removedOne && doneLines[i].includes(rawText)) { removedOne = true; continue; }
              kept.push(doneLines[i]);
            }
            kept.reverse();
            fs.writeFileSync(GDRIVE_TODO_DONE, kept.join('\n'), 'utf8');
            invalidateCallScanCache();
            return { text: rawText, due: parseDueDate(rawText) };
          }
        } else {
          const current = getActiveTodos();
          const targetText = String(body.text || '').trim();
          let pos = targetText ? current.findIndex(x => x.text === targetText) : -1;
          if (pos < 0 && Number.isInteger(Number(body.idx))) pos = Number(body.idx);
          if (pos >= 0 && pos < current.length) {
            const [removed] = current.splice(pos, 1);
            writeActiveTodos(current);
            return { text: removed.text, due: removed.due };
          }
        }
        return null;
      }));
      if (delTarget) {
        deleteGCalTodoEvent(delTarget.text, delTarget.due).then(() => refreshGCalWindowBg()).catch(() => {});
      }
      return jsonResponse(res, 200, { ok: true });
    }

    // API: Daily Report (open todos + recent calls + live Claude sessions)
    if (pathname === '/api/report/daily' && req.method === 'GET') {
      const today = new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
      // 1. Open todos
      const openTodos = [];
      if (fs.existsSync(OBSIDIAN_TODO)) {
        for (const line of fs.readFileSync(OBSIDIAN_TODO, 'utf8').split(/\r?\n/)) {
          const m = line.match(/^\s*-\s*\[ \]\s*(.+)$/);
          if (m) openTodos.push(m[1].trim());
        }
      }
      // 2. Recent calls (last 48h, up to 5)
      const recentCalls = [];
      if (fs.existsSync(GDRIVE_CALL_TEXT_DIR)) {
        const cutoff = Date.now() - 48 * 3600 * 1000;
        const files = fs.readdirSync(GDRIVE_CALL_TEXT_DIR)
          .filter(f => f.endsWith('.md'))
          .map(f => ({ name: f, mtime: fs.statSync(path.join(GDRIVE_CALL_TEXT_DIR, f)).mtimeMs }))
          .filter(f => f.mtime >= cutoff)
          .sort((a, b) => b.mtime - a.mtime)
          .slice(0, 5);
        for (const f of files) {
          const txt = fs.readFileSync(path.join(GDRIVE_CALL_TEXT_DIR, f.name), 'utf8');
          const sumMatch = txt.match(/## 핵심 요약\r?\n([\s\S]*?)(?:\r?\n## |\s*$)/);
          const actMatch = txt.match(/## 결정사항 및 할 일\r?\n([\s\S]*?)(?:\r?\n## |\s*$)/);
          recentCalls.push({
            name: f.name.replace(/\.md$/, ''),
            summary: sumMatch ? sumMatch[1].trim() : '',
            actions: actMatch ? actMatch[1].trim() : '',
          });
        }
      }
      // 3. Live Claude sessions (non-fork)
      const claudeSessions = listClaudeSessions().filter(s => !s.isFork).slice(0, 10);

      const md = [
        `# 📅 일일 리포트 (${today})`,
        '',
        `## ✅ 미완료 할 일 (${openTodos.length}건)`,
        openTodos.length ? openTodos.map(t => `- ${t}`).join('\n') : '- 등록된 미완료 할 일이 없습니다.',
        '',
        `## 📞 최근 통화 요약 (${recentCalls.length}건)`,
        recentCalls.length
          ? recentCalls.map(c => `### ${c.name}\n${c.summary}\n${c.actions ? '**결정/할 일:**\n' + c.actions : ''}`).join('\n\n')
          : '- 최근 48시간 내 분석된 통화가 없습니다.',
        '',
        `## 🤖 실행 중인 클로드 세션 (${claudeSessions.length}개)`,
        claudeSessions.length
          ? claudeSessions.map(s => `- **${s.name}** (\`${s.status}\`)`).join('\n')
          : '- 실행 중인 세션 없음',
      ].join('\n');

      return jsonResponse(res, 200, { ok: true, markdown: md, openTodosCount: openTodos.length });
    }

    // API: Sync phone call list from Android app so PC sees the same 300-call timeline
    if (pathname === '/api/call/sync-list' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const calls = Array.isArray(body.calls) ? body.calls.slice(0, 300) : [];
      fs.writeFileSync(path.join(__dirname, 'phone_calls_cache.json'), JSON.stringify({ updatedAt: Date.now(), calls }, null, 2), 'utf8');
      return jsonResponse(res, 200, { ok: true, count: calls.length });
    }

    // API: Queue an unanalyzed phone call from PC (NO ADB used at runtime — phone JarvisHub app picks it up automatically!)
    if (pathname === '/api/call/analyze-remote' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const rawName = path.basename(String(body.name || '').trim());
      if (!rawName) return jsonResponse(res, 400, { ok: false, error: '파일명이 없습니다.' });
      const qPath = path.join(__dirname, 'pending_remote_calls.json');
      let queue = [];
      try {
        if (fs.existsSync(qPath)) queue = JSON.parse(fs.readFileSync(qPath, 'utf8').replace(/^\uFEFF/, '')) || [];
      } catch {}
      if (!queue.includes(rawName)) queue.push(rawName);
      fs.writeFileSync(qPath, JSON.stringify(queue, null, 2), 'utf8');
      return jsonResponse(res, 200, { ok: true, queued: true, name: rawName, queueCount: queue.length });
    }

    // API: Phone app polls/clears queued remote analysis requests (ADB-free!)
    if (pathname === '/api/call/pending' && req.method === 'GET') {
      const qPath = path.join(__dirname, 'pending_remote_calls.json');
      let queue = [];
      try {
        if (fs.existsSync(qPath)) queue = JSON.parse(fs.readFileSync(qPath, 'utf8').replace(/^\uFEFF/, '')) || [];
      } catch {}
      return jsonResponse(res, 200, { ok: true, queue });
    }
    if (pathname === '/api/call/pending/clear' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const rawName = path.basename(String(body.name || '').trim());
      const qPath = path.join(__dirname, 'pending_remote_calls.json');
      let queue = [];
      try {
        if (fs.existsSync(qPath)) queue = JSON.parse(fs.readFileSync(qPath, 'utf8').replace(/^\uFEFF/, '')) || [];
      } catch {}
      queue = queue.filter(n => n !== rawName);
      fs.writeFileSync(qPath, JSON.stringify(queue, null, 2), 'utf8');
      return jsonResponse(res, 200, { ok: true, queue });
    }

    // API: Personal Typo Correction Glossary (self-learning proper nouns)
    if (pathname === '/api/glossary' && req.method === 'GET') {
      return jsonResponse(res, 200, { ok: true, items: readGlossary() });
    }
    if (pathname === '/api/glossary/add' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const wrong = String(body.wrong || '').trim();
      const right = String(body.right || '').trim();
      const callFile = path.basename(String(body.callFileName || '').trim());
      if (!wrong || !right || wrong === right) {
        return jsonResponse(res, 400, { ok: false, error: '틀린 단어와 올바른 단어를 서로 다르게 입력해 주세요.' });
      }
      const items = readGlossary();
      items[wrong] = right;
      writeGlossary(items);

      let replacedCount = 0;
      let updatedContent = null;
      if (callFile) {
        const mdName = callFile.endsWith('.md') ? callFile : `${callFile}.md`;
        const fullPath = path.join(GDRIVE_CALL_TEXT_DIR, mdName);
        if (fs.existsSync(fullPath)) {
          const orig = fs.readFileSync(fullPath, 'utf8');
          const parts = orig.split(wrong);
          if (parts.length > 1) {
            replacedCount = parts.length - 1;
            updatedContent = parts.join(right);
            fs.writeFileSync(fullPath, updatedContent, 'utf8');
          } else {
            updatedContent = orig;
          }
        }
      }
      return jsonResponse(res, 200, { ok: true, wrong, right, replacedCount, content: updatedContent, items });
    }
    if (pathname === '/api/glossary/delete' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const wrong = String(body.wrong || '').trim();
      const items = readGlossary();
      delete items[wrong];
      writeGlossary(items);
      return jsonResponse(res, 200, { ok: true, items });
    }

    // API: List saved call transcripts on Google Drive (+ cached phone call timeline)
    // API: Save analyzed call transcript (+ optional audio) immediately from phone (beats Google Drive sync lag!)
    if (pathname === '/api/call/save-md' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req, 35 * 1024 * 1024)).toString('utf8') || '{}');
      const rawName = path.basename(String(body.fileName || '').trim());
      const content = String(body.content || '');
      if (!rawName || !content) return jsonResponse(res, 400, { ok: false, error: 'fileName/content 누락' });
      const mdName = rawName.endsWith('.md') ? rawName : `${rawName}.md`;
      fs.mkdirSync(GDRIVE_CALL_TEXT_DIR, { recursive: true });
      fs.writeFileSync(path.join(GDRIVE_CALL_TEXT_DIR, mdName), content, 'utf8');
      if (body.audioName && body.audioBase64) {
        try {
          const audioBaseName = path.basename(String(body.audioName).trim());
          if (audioBaseName) {
            fs.mkdirSync(GDRIVE_CALL_AUDIO_DIR, { recursive: true });
            const audioDest = path.join(GDRIVE_CALL_AUDIO_DIR, audioBaseName);
            if (!fs.existsSync(audioDest)) {
              const cleanB64 = String(body.audioBase64).replace(/^data:[^;]+;base64,/, '');
              if (cleanB64) fs.writeFileSync(audioDest, Buffer.from(cleanB64, 'base64'));
            }
          }
        } catch {}
      }
      invalidateCallScanCache();
      globalThis.__callListFilesCache = null;
      return jsonResponse(res, 200, { ok: true, fileName: mdName });
    }

    // API: List analyzed calls from Google Drive + cached phone calls (4s dir cache)
    if (pathname === '/api/call/list' && req.method === 'GET') {
      const hasMyVoice = fs.existsSync(path.join(__dirname, 'my_voice_anchor.m4a'));
      let phoneCalls = [];
      try {
        const cachePath = path.join(__dirname, 'phone_calls_cache.json');
        if (fs.existsSync(cachePath)) {
          const raw = fs.readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, '');
          phoneCalls = JSON.parse(raw).calls || [];
        }
      } catch {}
      if (!fs.existsSync(GDRIVE_CALL_TEXT_DIR)) {
        return jsonResponse(res, 200, { ok: true, hasMyVoice, files: [], phoneCalls });
      }
      const nowMs = Date.now();
      let files;
      if (globalThis.__callListFilesCache && (nowMs - globalThis.__callListFilesCache.ts < 4000)) {
        files = globalThis.__callListFilesCache.files;
      } else {
        files = fs.readdirSync(GDRIVE_CALL_TEXT_DIR)
          .filter(f => (f.endsWith('.md') || f.endsWith('.txt')) && !/ \(\d+\)\.(md|txt)$/i.test(f))
          .map(f => {
            const st = fs.statSync(path.join(GDRIVE_CALL_TEXT_DIR, f));
            return { name: f, size: st.size, mtime: st.mtimeMs };
          })
          .sort((a, b) => b.mtime - a.mtime)
          .slice(0, 120);
        globalThis.__callListFilesCache = { ts: nowMs, files };
      }
      return jsonResponse(res, 200, { ok: true, hasMyVoice, files, phoneCalls });
    }

    // API: Swap speakers (나 <-> 상대방) AND re-summarize summary + action items via Gemini text (~2s)
    if (pathname === '/api/call/swap-speakers' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const rawName = path.basename(String(body.name || '').trim());
      const mdName = rawName.endsWith('.md') ? rawName : `${rawName}.md`;
      const fullPath = path.join(GDRIVE_CALL_TEXT_DIR, mdName);
      if (!rawName || !fs.existsSync(fullPath)) {
        return jsonResponse(res, 404, { ok: false, error: '통화 파일을 찾을 수 없습니다.' });
      }
      const orig = fs.readFileSync(fullPath, 'utf8');
      const swapped = orig
        .replace(/^(\[\d{2}:\d{2}\]\s*)나(\s*:)/gm, '$1@@TMP_ME@@$2')
        .replace(/^(\[\d{2}:\d{2}\]\s*)상대방(\([^)]*\))?(\s*:)/gm, '$1나$3')
        .replace(/^(\[\d{2}:\d{2}\]\s*)@@TMP_ME@@(\s*:)/gm, '$1상대방$2');

      let finalContent = swapped;
      const transIdx = swapped.search(/^##\s*대화 전문/m);
      const apiKey = readGeminiKeyFromEnv();
      if (transIdx !== -1 && apiKey) {
        const transcriptPart = swapped.slice(transIdx).trim();
        // Preserve any top metadata header lines before "## 핵심 요약"
        const sumIdx = swapped.search(/^##\s*핵심 요약/m);
        const topMeta = sumIdx > 0 ? swapped.slice(0, sumIdx).trim() + '\n\n' : '';
        const today = localDateStr();
        const rePrompt = `아래는 화자(나 = YourName 프로, 상대방 = "${mdName.replace(/\.md$/, '')}")가 바로잡힌 통화 대화 전문입니다.
이 대화 전문만 보고 아래 2개 섹션만 깔끔하게 한국어 마크다운으로 다시 작성하세요. 대화 전문은 다시 출력하지 마세요.

## 핵심 요약
- **관련 현장/프로젝트:** (언급된 현장명/고객사 또는 개인/일상)
- (누가 질문/요청했고 누가 답변/진행하기로 했는지 화자를 정확히 반영해 3~4줄 요약)

## 결정사항 및 할 일
- **오직 나(YourName 프로)가 직접 실행·확인·회신·전달해야 할 구체적 행동(To-Do)만** 동사형으로 짧게 적으세요.
- 단순 수량/합의 사실/상대방이 알아서 할 일은 핵심 요약에만 쓰고 여기엔 넣지 마세요.
- 각 항목 맨 앞에 \`[현장명 또는 회사명]\` 태그를 붙이고, 기한이 있으면 오늘(${today}) 기준 \`[기한: YYYY-MM-DD]\`를 붙이세요.
- 내가 따로 할 일이 전혀 없으면 단독 줄로 \`- 특이사항 없음\` 한 줄만 적으세요.

${transcriptPart}`;
        try {
          const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: rePrompt }] }],
              generationConfig: { temperature: 0.1 },
            }),
          });
          const gJson = await gRes.json();
          const newTop = (gJson.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
          if (newTop && newTop.includes('## 핵심 요약')) {
            finalContent = `${topMeta}${newTop}\n\n${transcriptPart}\n`;
          }
        } catch {}
      }

      fs.writeFileSync(fullPath, finalContent, 'utf8');
      invalidateCallScanCache();
      globalThis.__callListFilesCache = null;
      return jsonResponse(res, 200, { ok: true, name: mdName, content: finalContent });
    }

    // API: Full-text search across ALL analyzed call transcripts (with exact timestamp jump targets, 0 API cost!)
    if (pathname === '/api/call/search' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      if (!q || !fs.existsSync(GDRIVE_CALL_TEXT_DIR)) {
        return jsonResponse(res, 200, { ok: true, results: [] });
      }
      const terms = q.split(/\s+/).filter(Boolean);
      const files = fs.readdirSync(GDRIVE_CALL_TEXT_DIR).filter(f => f.endsWith('.md') || f.endsWith('.txt'));
      const results = [];
      for (const f of files) {
        const full = path.join(GDRIVE_CALL_TEXT_DIR, f);
        const raw = fs.readFileSync(full, 'utf8');
        const lowAll = raw.toLowerCase();
        if (!terms.every(t => lowAll.includes(t))) continue;
        const lines = raw.split(/\r?\n/);
        const matches = [];
        for (const line of lines) {
          const ll = line.toLowerCase();
          if (terms.some(t => ll.includes(t))) {
            const tm = line.match(/\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/);
            const sec = tm ? (tm[3] !== undefined ? Number(tm[1]) * 3600 + Number(tm[2]) * 60 + Number(tm[3]) : Number(tm[1]) * 60 + Number(tm[2])) : -1;
            matches.push({ text: line.trim().slice(0, 140), ts: tm ? tm[0] : '', sec });
            if (matches.length >= 4) break;
          }
        }
        const st = fs.statSync(full);
        results.push({ name: f, mtime: st.mtimeMs, matches });
      }
      results.sort((a, b) => b.mtime - a.mtime);
      return jsonResponse(res, 200, { ok: true, results: results.slice(0, 40) });
    }

    // API: Contact Mini-CRM (aggregates all past call summaries + open todos for a contact)
    if (pathname === '/api/call/crm' && req.method === 'GET') {
      const contact = (url.searchParams.get('contact') || '').trim();
      if (!contact) return jsonResponse(res, 400, { ok: false, error: 'contact required' });
      const lowC = contact.toLowerCase();
      const calls = [];
      if (fs.existsSync(GDRIVE_CALL_TEXT_DIR)) {
        const files = fs.readdirSync(GDRIVE_CALL_TEXT_DIR)
          .filter(f => (f.endsWith('.md') || f.endsWith('.txt')) && f.toLowerCase().includes(lowC))
          .map(f => ({ name: f, mtime: fs.statSync(path.join(GDRIVE_CALL_TEXT_DIR, f)).mtimeMs }))
          .sort((a, b) => b.mtime - a.mtime);
        for (const f of files.slice(0, 15)) {
          const md = fs.readFileSync(path.join(GDRIVE_CALL_TEXT_DIR, f.name), 'utf8');
          const sumMatch = md.match(/##\s*핵심 요약\r?\n([\s\S]*?)(?:\r?\n## |\r?\n---|\s*$)/);
          const summary = sumMatch ? sumMatch[1].trim().slice(0, 350) : md.slice(0, 220);
          calls.push({ name: f.name, mtime: f.mtime, summary });
        }
      }
      const todos = getActiveTodos().filter(t => t.text.toLowerCase().includes(lowC));
      return jsonResponse(res, 200, { ok: true, contact, callCount: calls.length, calls, todos });
    }

    // API: Zoom Active-Speaker UIA Watcher (start / stop)
    if (pathname === '/api/meeting/zoom-watch/start' && req.method === 'POST') {
      if (globalThis.__zoomWatchProc) {
        try { globalThis.__zoomWatchProc.kill(); } catch {}
        globalThis.__zoomWatchProc = null;
      }
      const logPath = path.join(os.tmpdir(), `jarvis_zoom_speakers_${Date.now()}.txt`);
      globalThis.__zoomWatchLog = logPath;
      globalThis.__zoomWatchProc = spawn('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(__dirname, 'zoom_speaker_watch.ps1'), '-OutFile', logPath
      ], { windowsHide: true, stdio: 'ignore' });
      return jsonResponse(res, 200, { ok: true, watching: true });
    }
    if (pathname === '/api/meeting/zoom-watch/stop' && req.method === 'POST') {
      if (globalThis.__zoomWatchProc) {
        try { globalThis.__zoomWatchProc.kill(); } catch {}
        globalThis.__zoomWatchProc = null;
      }
      let timeline = '';
      try {
        if (globalThis.__zoomWatchLog && fs.existsSync(globalThis.__zoomWatchLog)) {
          timeline = fs.readFileSync(globalThis.__zoomWatchLog, 'utf8').trim();
          fs.unlinkSync(globalThis.__zoomWatchLog);
        }
      } catch {}
      globalThis.__zoomWatchLog = '';
      return jsonResponse(res, 200, { ok: true, timeline });
    }

    // Helper: Measure 48kHz 16-bit mono WAV peak & active speech seconds directly on disk
    function measureWavStats(wavPath) {
      try {
        if (!fs.existsSync(wavPath)) return { peak: 0, activeSec: 0 };
        const st = fs.statSync(wavPath);
        if (st.size <= 44) return { peak: 0, activeSec: 0 };
        const fd = fs.openSync(wavPath, 'r');
        const CHUNK = 96000; // 1 second @ 48000 Hz mono 16-bit
        const buf = Buffer.allocUnsafe(CHUNK);
        let peak = 0;
        let activeSec = 0;
        let pos = 44;
        try {
          while (pos < st.size) {
            const bytesRead = fs.readSync(fd, buf, 0, Math.min(CHUNK, st.size - pos), pos);
            if (bytesRead < 2) break;
            const n = bytesRead >> 1;
            let sumSq = 0;
            let winPeak = 0;
            for (let i = 0; i < n; i++) {
              const v = Math.abs(buf.readInt16LE(i * 2) / 32768);
              if (v > winPeak) winPeak = v;
              sumSq += v * v;
            }
            if (winPeak > peak) peak = winPeak;
            const rms = Math.sqrt(sumSq / n);
            if (rms >= 0.0015 || winPeak >= 0.008) activeSec++;
            pos += bytesRead;
          }
        } finally {
          fs.closeSync(fd);
        }
        return { peak, activeSec };
      } catch {
        return { peak: 0, activeSec: 0 };
      }
    }

    // API: 1-Click PC-Native WASAPI + Screen Zoom Recorder (ZERO browser popup, ZERO checkbox, ZERO 2-min GC cutoff!)
    if (pathname === '/api/meeting/native/start' && req.method === 'POST') {
      if (globalThis.__nativeRec && globalThis.__nativeRec.recording) {
        return jsonResponse(res, 409, { ok: false, error: '이미 PC 원클릭 녹화가 진행 중입니다.' });
      }
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const testOnly = Boolean(body.testOnly);
      const titleRaw = String(body.title || (testOnly ? '사전점검' : '줌미팅')).replace(/[\\/:*?"<>|]/g, '_').trim() || '줌미팅';
      const withVideo = !testOnly && body.video !== false;
      const now = new Date();
      const pad = n => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const folder = path.join(__dirname, 'meetings', `${stamp}_${titleRaw}`);
      fs.mkdirSync(folder, { recursive: true });

      const stopFlag = path.join(folder, 'stop.flag');
      const spkFile = path.join(folder, 'speakers.txt');
      const rawVid = path.join(folder, 'raw_video.mp4');
      const ffmpegPath = 'C:\\Program Files\\Wondershare\\Recoverit\\ffmpeg.exe';

      const audioProc = spawn('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(__dirname, 'wasapi_capture.ps1'), '-OutDir', folder, '-StopFlag', stopFlag
      ], { windowsHide: true, stdio: 'ignore' });

      const spkProc = testOnly ? null : spawn('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(__dirname, 'zoom_speaker_watch.ps1'), '-OutFile', spkFile
      ], { windowsHide: true, stdio: 'ignore' });

      let vidProc = null;
      let vidActive = false;
      if (withVideo && fs.existsSync(ffmpegPath)) {
        vidProc = spawn(ffmpegPath, [
          '-hide_banner', '-y', '-f', 'gdigrab', '-framerate', '5', '-i', 'desktop',
          '-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30',
          '-pix_fmt', 'yuv420p', rawVid
        ], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
        vidActive = true;
        vidProc.on('exit', () => { if (globalThis.__nativeRec) globalThis.__nativeRec.vidActive = false; });
      }

      const recState = {
        recording: true,
        testOnly,
        startedAt: Date.now(),
        title: titleRaw,
        folder,
        stopFlag,
        spkFile,
        rawVid,
        ffmpegPath,
        audioProc,
        spkProc,
        vidProc,
        vidActive,
        withVideo,
        lastSysSoundAt: Date.now(),
        lastSpkCount: 0,
        silentWarnSentAt: 0,
        silentWarning: false,
        watchTimer: null,
      };
      if (!testOnly) {
        recState.watchTimer = setInterval(() => {
          try {
            if (!recState.recording) return;
            let lvls = {};
            const lp = path.join(recState.folder, 'levels.json');
            if (fs.existsSync(lp)) lvls = JSON.parse(fs.readFileSync(lp, 'utf8').replace(/^\uFEFF/, '') || '{}');
            const sysVal = Number(lvls.sys || 0);
            if (sysVal >= 2) {
              recState.lastSysSoundAt = Date.now();
              recState.silentWarning = false;
            }
            let spkLines = 0;
            if (fs.existsSync(recState.spkFile)) {
              const spkTxt = fs.readFileSync(recState.spkFile, 'utf8');
              spkLines = (spkTxt.match(/^\[\d{2}:\d{2}\]\s+.+발언/gm) || []).length;
            }
            if (sysVal >= 2) {
              recState.lastSpkCount = spkLines;
            } else if (spkLines > recState.lastSpkCount && (Date.now() - recState.lastSysSoundAt) > 25000) {
              recState.silentWarning = true;
              recState.lastSpkCount = spkLines;
              if (Date.now() - recState.silentWarnSentAt > 180000) {
                recState.silentWarnSentAt = Date.now();
                enqueueAppNotification({
                  title: '⚠️ 줌 회의 상대방 소리 미감지 경고!',
                  body: 'Zoom에서 발언자가 감지되었으나 25초 이상 PC 소리가 0입니다. 음소거/출력 장치를 확인해 주세요!',
                  tab: 'calls',
                });
              }
            }
          } catch {}
        }, 4000);
      }
      globalThis.__nativeRec = recState;
      return jsonResponse(res, 200, { ok: true, folder, withVideo });
    }

    if (pathname === '/api/meeting/native/status' && req.method === 'GET') {
      const r = globalThis.__nativeRec;
      if (!r || !r.recording) return jsonResponse(res, 200, { ok: true, recording: false });
      let lvls = { sys: 0, mic: 0, sysStatus: 'starting', micStatus: 'starting' };
      try {
        const lp = path.join(r.folder, 'levels.json');
        if (fs.existsSync(lp)) lvls = JSON.parse(fs.readFileSync(lp, 'utf8').replace(/^\uFEFF/, ''));
      } catch {}
      return jsonResponse(res, 200, {
        ok: true,
        recording: true,
        elapsedSec: Math.floor((Date.now() - r.startedAt) / 1000),
        videoActive: Boolean(r.vidActive),
        silentWarning: Boolean(r.silentWarning),
        folder: r.folder,
        ...lvls,
      });
    }

    if (pathname === '/api/meeting/native/stop' && req.method === 'POST') {
      const r = globalThis.__nativeRec;
      if (!r || !r.recording) return jsonResponse(res, 400, { ok: false, error: '진행 중인 PC 녹화가 없습니다.' });
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const participants = String(body.participants || '').trim();
      const userNotes = String(body.notes || '').trim();
      r.recording = false;
      if (r.watchTimer) { clearInterval(r.watchTimer); r.watchTimer = null; }

      // 1. Signal clean stop to WASAPI & ffmpeg & speaker watcher
      try { fs.writeFileSync(r.stopFlag, 'stop', 'utf8'); } catch {}
      if (r.vidProc) { try { r.vidProc.stdin.write('q\n'); } catch {} }
      if (r.spkProc) { try { r.spkProc.kill(); } catch {} }

      const waitProc = (proc, ms) => new Promise(resolve => {
        if (!proc || proc.exitCode !== null) return resolve();
        const t = setTimeout(() => { try { proc.kill(); } catch {} resolve(); }, ms);
        proc.once('exit', () => { clearTimeout(t); resolve(); });
      });
      await Promise.all([waitProc(r.audioProc, 8000), waitProc(r.vidProc, 15000)]);

      // 2. Measure audio tracks + merge sys_audio.wav (+ optional comm_audio.wav) + mic_audio.wav -> meeting_audio.m4a
      const sysWav = path.join(r.folder, 'sys_audio.wav');
      const commWav = path.join(r.folder, 'comm_audio.wav');
      const micWav = path.join(r.folder, 'mic_audio.wav');
      const outAudio = path.join(r.folder, 'meeting_audio.m4a');
      const outVideo = path.join(r.folder, 'meeting_video.mp4');

      const sysStats = measureWavStats(sysWav);
      const micStats = measureWavStats(micWav);

      const runFf = (args) => new Promise((resolve) => {
        const p = spawn(r.ffmpegPath, args, { windowsHide: true, stdio: 'ignore' });
        p.on('exit', code => resolve(code === 0));
        p.on('error', () => resolve(false));
      });

      const wavInputs = [sysWav, commWav, micWav].filter(f => fs.existsSync(f) && fs.statSync(f).size > 100);
      if (wavInputs.length >= 2) {
        const ffArgs = ['-hide_banner', '-y'];
        for (const f of wavInputs) ffArgs.push('-ignore_length', '1', '-i', f);
        const labels = wavInputs.map((_, i) => `[${i}:a]`).join('');
        ffArgs.push(
          '-filter_complex', `${labels}amix=inputs=${wavInputs.length}:duration=longest:dropout_transition=0,volume=${wavInputs.length}.0[aout]`,
          '-map', '[aout]', '-c:a', 'aac', '-b:a', '64k', outAudio
        );
        await runFf(ffArgs);
      } else if (wavInputs.length === 1) {
        await runFf(['-hide_banner', '-y', '-ignore_length', '1', '-i', wavInputs[0], '-c:a', 'aac', '-b:a', '64k', outAudio]);
      }

      const audioEventsFile = path.join(r.folder, 'audio_events.log');
      let audioLog = '';
      try { if (fs.existsSync(audioEventsFile)) audioLog = fs.readFileSync(audioEventsFile, 'utf8').replace(/^\uFEFF/, '').trim(); } catch {}

      if (r.testOnly || body.testOnly) {
        const audioBase64 = (fs.existsSync(outAudio) && fs.statSync(outAudio).size > 200)
          ? fs.readFileSync(outAudio).toString('base64')
          : '';
        try { fs.rmSync(r.folder, { recursive: true, force: true }); } catch {}
        globalThis.__nativeRec = null;
        return jsonResponse(res, 200, {
          ok: true,
          testOnly: true,
          sysPeak: Number(sysStats.peak.toFixed(4)),
          micPeak: Number(micStats.peak.toFixed(4)),
          sysActiveSec: sysStats.activeSec,
          micActiveSec: micStats.activeSec,
          audioLog,
          audioBase64,
        });
      }

      let hasVideo = false;
      const hasAudio = fs.existsSync(outAudio) && fs.statSync(outAudio).size > 500;
      if (fs.existsSync(r.rawVid) && fs.statSync(r.rawVid).size > 10000 && hasAudio) {
        hasVideo = await runFf([
          '-hide_banner', '-y', '-i', r.rawVid, '-i', outAudio,
          '-c:v', 'copy', '-c:a', 'copy', outVideo
        ]);
      }

      // Clean temp files once final audio is safely written
      if (hasAudio) {
        for (const tmp of [sysWav, commWav, micWav, path.join(r.folder, 'levels.json'), audioEventsFile, r.stopFlag]) {
          try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
        }
        if (hasVideo) { try { fs.unlinkSync(r.rawVid); } catch {} }
      }

      let speakerLog = '';
      try { if (fs.existsSync(r.spkFile)) speakerLog = fs.readFileSync(r.spkFile, 'utf8').trim(); } catch {}
      const finalFile = hasVideo ? outVideo : outAudio;
      const finalSize = fs.existsSync(finalFile) ? fs.statSync(finalFile).size : 0;
      const meta = [
        `# 회의 녹화 정보: ${r.title}`,
        `- 일시: ${new Date(r.startedAt).toLocaleString('ko-KR')}`,
        `- 방식: PC 원클릭 WASAPI 네이티브 (${hasVideo ? '화면+PC소리+내마이크' : 'PC소리+내마이크'})`,
        `- 파일: ${finalFile} (${(finalSize / (1024 * 1024)).toFixed(2)} MB)`,
        `- 음성 감지 검증: PC/상대 ${sysStats.activeSec}초 (피크 ${Math.round(sysStats.peak * 100)}%) · 내 마이크 ${micStats.activeSec}초 (피크 ${Math.round(micStats.peak * 100)}%)`,
        participants ? `- 참석자: ${participants}` : '',
        userNotes ? `\n## 회의 중 메모\n${userNotes}` : '',
        speakerLog ? `\n## Zoom 활성 마이크 발언자 로그\n${speakerLog}` : '',
        audioLog ? `\n## 오디오 장치 자동 추적 로그\n${audioLog}` : '',
      ].filter(Boolean).join('\n');
      fs.writeFileSync(path.join(r.folder, 'info.md'), meta + '\n', 'utf8');
      globalThis.__nativeRec = null;

      return jsonResponse(res, 200, {
        ok: true,
        folder: r.folder,
        mediaFile: finalFile,
        audioFile: hasAudio ? outAudio : '',
        hasVideo,
        sizeMB: Number((finalSize / (1024 * 1024)).toFixed(2)),
        sysActiveSec: sysStats.activeSec,
        micActiveSec: micStats.activeSec,
        speakerLog,
      });
    }

    // API: Save Zoom Video+Audio + Active-Speaker Log + Notes locally for Antigravity direct analysis (0 API cost!)
    if (pathname === '/api/meeting/save-raw' && req.method === 'POST') {
      const buf = await readBody(req, 500 * 1024 * 1024);
      const titleRaw = decodeURIComponent(req.headers['x-meeting-title'] || '줌미팅').replace(/[\\/:*?"<>|]/g, '_').trim() || '줌미팅';
      const notesB64 = String(req.headers['x-meeting-notes'] || '');
      const userNotes = notesB64 ? Buffer.from(notesB64, 'base64').toString('utf8').trim() : '';
      const partB64 = String(req.headers['x-meeting-participants'] || '');
      const participants = partB64 ? Buffer.from(partB64, 'base64').toString('utf8').trim() : '';
      const spkB64 = String(req.headers['x-zoom-speakers'] || '');
      const speakerLog = spkB64 ? Buffer.from(spkB64, 'base64').toString('utf8').trim() : '';
      const isVideo = req.headers['x-has-video'] === '1';

      const now = new Date();
      const pad = n => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
      const folder = path.join(__dirname, 'meetings', `${stamp}_${titleRaw}`);
      fs.mkdirSync(folder, { recursive: true });
      const mediaFile = path.join(folder, isVideo ? 'meeting_video.webm' : 'meeting_audio.webm');
      fs.writeFileSync(mediaFile, buf);
      if (speakerLog) fs.writeFileSync(path.join(folder, 'speakers.txt'), speakerLog, 'utf8');
      const meta = [
        `# 회의 녹화 정보: ${titleRaw}`,
        `- 일시: ${now.toLocaleString('ko-KR')}`,
        `- 파일: ${mediaFile} (${(buf.length / (1024 * 1024)).toFixed(1)} MB)`,
        participants ? `- 참석자: ${participants}` : '',
        userNotes ? `\n## 회의 중 메모\n${userNotes}` : '',
        speakerLog ? `\n## Zoom 활성 마이크 발언자 로그\n${speakerLog}` : '',
      ].filter(Boolean).join('\n');
      fs.writeFileSync(path.join(folder, 'info.md'), meta + '\n', 'utf8');
      return jsonResponse(res, 200, { ok: true, folder, mediaFile, sizeMB: Number((buf.length / (1024 * 1024)).toFixed(1)) });
    }

    // API: Face-to-Face & Zoom Meeting Recorder + User Rough Notes + Active-Speaker Timeline (supports 18MB+ up to 2h!)
    if (pathname === '/api/meeting/analyze' && req.method === 'POST') {
      const buf = await readBody(req, 120 * 1024 * 1024);
      const titleRaw = decodeURIComponent(req.headers['x-meeting-title'] || '현장미팅').replace(/[\\/:*?"<>|]/g, '_').trim() || '현장미팅';
      const notesB64 = String(req.headers['x-meeting-notes'] || '');
      const userNotes = notesB64 ? Buffer.from(notesB64, 'base64').toString('utf8').trim() : '';
      const partB64 = String(req.headers['x-meeting-participants'] || '');
      const participants = partB64 ? Buffer.from(partB64, 'base64').toString('utf8').trim() : '';
      const spkB64 = String(req.headers['x-zoom-speakers'] || '');
      const speakerLog = spkB64 ? Buffer.from(spkB64, 'base64').toString('utf8').trim() : '';
      const apiKey = readGeminiKeyFromEnv();
      if (!apiKey) return jsonResponse(res, 500, { ok: false, error: 'GEMINI_API_KEY가 없습니다.' });

      const now = new Date();
      const pad = n => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const audioName = `회의_${titleRaw}_${stamp}.webm`;
      const mdName = `회의_${titleRaw}_${stamp}.md`;
      fs.mkdirSync(GDRIVE_CALL_AUDIO_DIR, { recursive: true });
      fs.mkdirSync(GDRIVE_CALL_TEXT_DIR, { recursive: true });
      fs.writeFileSync(path.join(GDRIVE_CALL_AUDIO_DIR, audioName), buf);

      const gEntries = Object.entries(readGlossary()).map(([w, r]) => `- ${w} → ${r}`).join('\n');
      const extraBlocks = [];
      if (participants) extraBlocks.push(`[참석자 명단 — 대화 속 호칭과 목소리를 이 이름들에 매칭하세요]\n${participants}`);
      if (speakerLog) extraBlocks.push(`[Zoom 활성 마이크 감지 타임라인 — 해당 시각에 말한 화자 이름 참고]\n${speakerLog.slice(0, 6000)}`);
      if (userNotes) extraBlocks.push(`[사용자가 회의 중 직접 적은 핵심 메모 — 최우선으로 살려 상세히 확장]\n${userNotes}`);
      if (gEntries) extraBlocks.push(`[사용자 용어 교정 사전]\n${gEntries}`);

      const prompt = `당신은 대면·Zoom 화상회의 녹음을 정밀하게 분석해 회의록을 작성하는 전문 비서입니다. (회의명: "${titleRaw}")
${extraBlocks.length ? '\n' + extraBlocks.join('\n\n') + '\n' : ''}
아래 4개 섹션만 깔끔하게 한국어 마크다운으로 작성하세요.

## 핵심 요약
- **관련 현장/프로젝트:** (회의 주제/현장명)
- (회의 목적, 전체 결론, 합의 사항을 4~6줄로 명료하게 정리)

## 논의된 주요 이슈
- (회의 중 제기된 기술·일정·설계·협의 이슈와 각 담당자 의견을 불릿으로 정리)

## 결정사항 및 할 일
- **오직 나(YourName 프로)가 직접 실행·확인·회신·전달해야 할 구체적 행동(To-Do)만** 동사형으로 적으세요.
- 각 항목 맨 앞에 \`[${titleRaw}]\` 또는 현장명 태그를 붙이고, 기한이 있으면 오늘(${localDateStr(now)}) 기준으로 \`[기한: YYYY-MM-DD]\`를 붙이세요.
- 내가 할 일이 없으면 단독 줄로 \`- 특이사항 없음\`만 적으세요.

## 대화 전문
[00:00] 화자이름(또는 나): 발언 내용 (타임스탬프와 함께 빠짐없이 기록)`;

      // Use inline base64 for <=18MB, or Gemini Files API resumable upload for long 1~2h meetings!
      let mainAudioPart;
      let uploadedFileName = '';
      if (buf.length <= 18 * 1024 * 1024) {
        mainAudioPart = { inline_data: { mime_type: 'audio/webm', data: buf.toString('base64') } };
      } else {
        const initRes = await fetch(`https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: {
            'X-Goog-Upload-Protocol': 'resumable',
            'X-Goog-Upload-Command': 'start',
            'X-Goog-Upload-Header-Content-Length': String(buf.length),
            'X-Goog-Upload-Header-Content-Type': 'audio/webm',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ file: { display_name: audioName } }),
        });
        const uploadUrl = initRes.headers.get('x-goog-upload-url');
        if (!uploadUrl) return jsonResponse(res, 500, { ok: false, error: '대용량 회의 파일 업로드 URL 생성 실패' });
        const upRes = await fetch(uploadUrl, {
          method: 'POST',
          headers: { 'Content-Length': String(buf.length), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
          body: buf,
        });
        const upJson = await upRes.json();
        if (!upRes.ok || !upJson.file?.uri) return jsonResponse(res, 500, { ok: false, error: '대용량 회의 파일 업로드 실패' });
        uploadedFileName = upJson.file.name || '';
        mainAudioPart = { file_data: { mime_type: 'audio/webm', file_uri: upJson.file.uri } };
      }

      const parts = [];
      const voiceAnchorPath = path.join(__dirname, 'my_voice_anchor.m4a');
      if (fs.existsSync(voiceAnchorPath)) {
        parts.push({ text: '아래 첫 번째 오디오는 사용자 "나(YourName 프로)"의 실제 목소리 기준 샘플입니다. 이 샘플은 요약/전사하지 말고 음색만 기억하세요.' });
        parts.push({ inline_data: { mime_type: 'audio/mp4', data: fs.readFileSync(voiceAnchorPath).toString('base64') } });
        parts.push({ text: '아래 두 번째 오디오가 실제 회의 녹음입니다. 첫 번째 샘플과 같은 목소리는 "나"로, 다른 참석자들은 참석자 명단과 Zoom 발언자 로그를 참고해 이름을 정확히 구분하세요.' });
      }
      parts.push(mainAudioPart);
      parts.push({ text: prompt });

      try {
        const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.1 } }),
        });
        const gJson = await gRes.json();
        const text = (gJson.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
        if (!gRes.ok || !text) return jsonResponse(res, 500, { ok: false, error: gJson.error?.message || '회의록 생성 실패' });

        const fullMd = `# 통화 기록: 회의_${titleRaw}_${stamp}\n- 일시: ${now.toLocaleString('ko-KR')}\n- 분석 엔진: Gemini 회의록 (\`gemini-3.8-flash\`${speakerLog ? ' + Zoom 화자감지' : ''})\n- 원본 보관: \`G:\\내 드라이브\\통화기록\\원본\\${audioName}\`\n\n${text}\n`;
        fs.writeFileSync(path.join(GDRIVE_CALL_TEXT_DIR, mdName), fullMd, 'utf8');
        return jsonResponse(res, 200, { ok: true, fileName: mdName, content: fullMd });
      } finally {
        if (uploadedFileName) {
          fetch(`https://generativelanguage.googleapis.com/v1beta/${uploadedFileName}?key=${encodeURIComponent(apiKey)}`, { method: 'DELETE' }).catch(() => {});
        }
      }
    }

    // API: Vision / Shared Photo & PDF Analysis (for Android Share Target & Jarvis photo attach)
    if (pathname === '/api/vision/analyze' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req, 25 * 1024 * 1024)).toString('utf8'));
      const { base64, mimeType, prompt: userPrompt, fileName } = body;
      const apiKey = readGeminiKeyFromEnv();
      if (!apiKey) return jsonResponse(res, 500, { ok: false, error: 'GEMINI_API_KEY가 없습니다.' });
      const parts = [];
      if (base64) {
        parts.push({ inline_data: { mime_type: mimeType || 'image/jpeg', data: base64 } });
      }
      const pText = (userPrompt && userPrompt.trim())
        ? userPrompt.trim()
        : `첨부된 이미지/문서(${fileName || '파일'})의 내용을 한국어로 핵심만 깔끔하게 분석해 주세요. 명판/치수/도면/카톡 대화/일정/할 일이 있다면 항목별로 정리해 주세요.`;
      parts.push({ text: pText });
      const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.2 } }),
      });
      const gJson = await gRes.json();
      const reply = (gJson.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
      if (!gRes.ok || !reply) return jsonResponse(res, 500, { ok: false, error: gJson.error?.message || '이미지 분석 실패' });
      appendChatHistory({ role: 'user', text: `📷 [${fileName || '첨부'}] ${(userPrompt && userPrompt.trim()) || '내용 분석 요청'}`, via: 'text' });
      appendChatHistory({ role: 'ai', text: reply, via: 'text' });
      return jsonResponse(res, 200, { ok: true, reply });
    }

    // API: Stream original call audio (.m4a/.mp3/etc.) with HTTP Range support for instant timestamp seeking (0 API cost!)
    if (pathname === '/api/call/audio' && req.method === 'GET') {
      const rawName = path.basename(url.searchParams.get('name') || '');
      const stem = rawName.replace(/\.(md|txt|m4a|mp3|wav|ogg|amr|3gp)$/i, '');
      if (!stem || !fs.existsSync(GDRIVE_CALL_AUDIO_DIR)) {
        return jsonResponse(res, 404, { error: '원본 오디오 파일 없음' });
      }
      const exts = ['.m4a', '.mp3', '.wav', '.ogg', '.amr', '.3gp', '.mp4'];
      let found = '';
      for (const ext of exts) {
        const cand = path.join(GDRIVE_CALL_AUDIO_DIR, stem + ext);
        if (fs.existsSync(cand)) { found = cand; break; }
      }
      if (!found) return jsonResponse(res, 404, { error: '원본 오디오 파일 없음' });
      const stat = fs.statSync(found);
      const total = stat.size;
      const ext = path.extname(found).toLowerCase();
      const mimeMap = { '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.amr': 'audio/amr', '.3gp': 'audio/3gpp' };
      const ctype = mimeMap[ext] || 'audio/mp4';
      const range = req.headers.range;
      if (range) {
        const m = range.match(/bytes=(\d*)-(\d*)/);
        const start = m && m[1] ? parseInt(m[1], 10) : 0;
        const end = m && m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': (end - start) + 1,
          'Content-Type': ctype,
        });
        fs.createReadStream(found, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': total,
          'Content-Type': ctype,
        });
        fs.createReadStream(found).pipe(res);
      }
      return;
    }

    // API: Read a call transcript from Google Drive (Unicode NFC/emoji-safe)
    if (pathname === '/api/call/read' && req.method === 'GET') {
      let name = path.basename(url.searchParams.get('name') || '');
      let full = path.join(GDRIVE_CALL_TEXT_DIR, name);
      if (name && !fs.existsSync(full) && fs.existsSync(GDRIVE_CALL_TEXT_DIR)) {
        const targetNorm = normCallStemServer(name);
        const matched = fs.readdirSync(GDRIVE_CALL_TEXT_DIR).find(f => normCallStemServer(f) === targetNorm);
        if (matched) {
          name = matched;
          full = path.join(GDRIVE_CALL_TEXT_DIR, matched);
        }
      }
      if (!name || !fs.existsSync(full)) return jsonResponse(res, 404, { error: '파일을 찾을 수 없습니다.' });
      const content = fs.readFileSync(full, 'utf8');
      const stem = name.replace(/\.md$/i, '');
      const itemStatuses = getCallItemStatusMap(stem, content);
      return jsonResponse(res, 200, { ok: true, name, content, itemStatuses });
    }

    // API: Upload call recording -> archive audio to Google Drive -> diarize & summarize -> save .md to Google Drive -> delete local temp
    if (pathname === '/api/call/upload' && req.method === 'POST') {
      const buf = await readBody(req, 80 * 1024 * 1024);
      const rawName = decodeURIComponent(String(req.headers['x-filename'] || url.searchParams.get('filename') || `call_${Date.now()}.m4a`).replace(/\+/g, ' '));
      const safeBase = rawName.replace(/[\\/:*?"<>|]/g, '_').trim() || `call_${Date.now()}.m4a`;
      const ext = path.extname(safeBase) || '.m4a';
      const stem = path.basename(safeBase, ext);
      const nowD = new Date();
      const pad2 = n => String(n).padStart(2, '0');
      const nowStr = `${localDateStr(nowD)}_${pad2(nowD.getHours())}-${pad2(nowD.getMinutes())}`;
      const hasCallTs = /_(?:20\d{12}|\d{6}_\d{6})/.test(safeBase) || safeBase.includes('202');
      const finalAudioName = hasCallTs ? safeBase : `${nowStr}_${safeBase}`;
      const finalMdName = `${path.basename(finalAudioName, ext)}.md`;

      fs.mkdirSync(GDRIVE_CALL_AUDIO_DIR, { recursive: true });
      fs.mkdirSync(GDRIVE_CALL_TEXT_DIR, { recursive: true });

      const tmpAudio = path.join(os.tmpdir(), `jarvis_call_${Date.now()}${ext}`);
      fs.writeFileSync(tmpAudio, buf);

      try {
        // 1. Archive original audio to Google Drive
        const gdriveAudioPath = path.join(GDRIVE_CALL_AUDIO_DIR, finalAudioName);
        fs.copyFileSync(tmpAudio, gdriveAudioPath);

        // 2. Diarize & summarize via Gemini (with built-in 3-stage fallback in analyze_call_gemini.mjs)
        const gem = await analyzeCallWithGemini(tmpAudio, finalAudioName);
        const engineLabel = `Gemini 오디오 직접 분석 (\`${gem.model}\`)`;
        const bodyMarkdown = gem.markdown;

        const mdContent = [
          `# 통화 기록: ${stem}`,
          `- 일시: ${new Date().toLocaleString('ko-KR')}`,
          `- 분석 엔진: ${engineLabel}`,
          `- 원본 보관: \`G:\\내 드라이브\\통화기록\\원본\\${finalAudioName}\``,
          '',
          bodyMarkdown,
          '',
        ].join('\n');

        const gdriveMdPath = path.join(GDRIVE_CALL_TEXT_DIR, finalMdName);
        fs.writeFileSync(gdriveMdPath, mdContent, 'utf8');
        invalidateCallScanCache();
        globalThis.__callListFilesCache = null;

        // 3. Proactive Post-Call Urgent Action Hook (notify JarvisHub PC Tray + Android App!)
        try {
          const todayStr = localDateStr();
          const tmrStr = localDateStr(new Date(Date.now() + 86400000));
          const actSec = (bodyMarkdown.match(/##\s*결정사항 및 할 일\r?\n([\s\S]*?)(?:\r?\n##\s|$)/) || ['', ''])[1];
          const urgentLines = actSec.split(/\r?\n/)
            .map(l => l.trim())
            .filter(l => l.startsWith('- ') && !l.includes('특이사항 없음') && (l.includes(`[기한: ${todayStr}`) || l.includes(`[기한: ${tmrStr}`)));
          if (urgentLines.length) {
            const st = readProactiveState();
            if (st.enabled !== false && !st.notifiedCalls.includes(finalMdName)) {
              st.notifiedCalls.push(finalMdName);
              writeProactiveState(st);
              enqueueAppNotification({
                title: '📞 통화 긴급 마감 할 일 감지',
                body: `${finalMdName.replace(/\.md$/, '')}\n${urgentLines.join('\n')}`,
                tab: 'calls',
              });
            }
          }
        } catch {}

        return jsonResponse(res, 200, {
          ok: true,
          audioPath: gdriveAudioPath,
          textPath: gdriveMdPath,
          fileName: finalMdName,
          content: mdContent,
        });
      } finally {
        // Delete local temporary audio file immediately
        try { fs.unlinkSync(tmpAudio); } catch {}
      }
    }

    // Serve uploaded multimodal chat images/PDFs
    if (pathname.startsWith('/chat_uploads/') && req.method === 'GET') {
      let rel = '';
      try { rel = decodeURIComponent(pathname.slice('/chat_uploads/'.length)); } catch { rel = pathname.slice('/chat_uploads/'.length); }
      const safeUpload = path.normalize(path.join(CHAT_UPLOADS_DIR, path.basename(rel)));
      if (!safeUpload.startsWith(CHAT_UPLOADS_DIR) || !fs.existsSync(safeUpload) || fs.statSync(safeUpload).isDirectory()) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const uExt = path.extname(safeUpload).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[uExt] || 'application/octet-stream',
        'Content-Length': fs.statSync(safeUpload).size,
        'Cache-Control': 'public, max-age=604800',
      });
      fs.createReadStream(safeUpload).pipe(res);
      return;
    }

    // API: Direct APK download for Android in-app 1-tap update
    if (pathname === '/download/JarvisHub.apk' && req.method === 'GET') {
      const apkPath = path.join(PUBLIC_DIR, 'JarvisHub.apk');
      if (!fs.existsSync(apkPath)) {
        res.writeHead(404);
        return res.end('APK not built yet');
      }
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="JarvisHub-v2.5.0.apk"',
        'Content-Length': fs.statSync(apkPath).size,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(apkPath).pipe(res);
      return;
    }

    // Static files
    const reqFile = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(path.join(PUBLIC_DIR, reqFile));
    if (!safePath.startsWith(PUBLIC_DIR) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    const ext = path.extname(safePath);
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (ext === '.html') headers['Cache-Control'] = 'no-store';
    res.writeHead(200, headers);
    fs.createReadStream(safePath).pipe(res);
  } catch (err) {
    console.error('[Server Error]', err);
    return jsonResponse(res, 500, { error: String(err.message || err) });
  }
});

// Lightweight hourly count-only reminder formatter for unreviewed call action items
function buildCallReviewCountReminder(rev) {
  const cnt = rev.totalPendingCount || 0;
  const callCnt = (rev.pendingCalls || []).length;
  if (cnt <= 0) {
    return {
      title: '📋 통화·할 일 결산 (0건)',
      body: '현재 쌓여 있는 미확인 통화 결산 항목이 없습니다 (0건).',
    };
  }
  return {
    title: `📋 통화·할 일 결산 (${cnt}건 대기)`,
    body: `미확인 통화 결산 항목이 ${cnt}건(${callCnt}통화) 쌓여 있습니다. 시간 날 때 가볍게 확인하세요.`,
  };
}

// Proactive Chief-of-Staff Background Loop (Morning + 12:00/17:00 Call Review + Pre-Leave Check + Mail Watcher)
let __proactiveBusy = false;
async function checkHiworksMailAndAlert(st) {
  const r = await runProcess(HERMES_PY, ['-I', 'C:\\\\Users\\\\YOUR_USER\\AppData\\Local\\hermes\\tools\\hiworks_mail.py', '--recent', '5'], { timeoutMs: 25000 });
  if (r.code !== 0 || !r.stdout) return;
  const parsed = [];
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = line.match(/^-\s*`#(\d+)`\s*\[([^\]]+)\]\s*\*\*(.+?)\*\*\s*—\s*(.+)$/);
    if (m) parsed.push({ id: Number(m[1]), date: m[2].trim(), subject: m[3].trim(), from: m[4].trim() });
  }
  if (!parsed.length) return;
  const maxId = Math.max(...parsed.map(x => x.id));
  if (!st.lastSeenMailId) {
    // Baseline on first run silently — never spam old emails!
    st.lastSeenMailId = maxId;
    writeProactiveState(st);
    return;
  }
  const fresh = parsed.filter(x => x.id > st.lastSeenMailId && !/\(광고\)|\[광고\]|광고|뉴스레터|newsletter|마케팅/i.test(`${x.subject} ${x.from}`));
  if (fresh.length) {
    const body = fresh.slice(0, 4).map(m => `• ${m.subject} (${m.from}, ${m.date})`).join('\n');
    enqueueAppNotification({
      title: `📧 새 회사 메일 도착 (${fresh.length}건)`,
      body,
      tab: 'jarvis',
    });
  }
  if (maxId > st.lastSeenMailId) {
    st.lastSeenMailId = maxId;
    writeProactiveState(st);
  }
}

async function runProactiveTick() {
  if (__proactiveBusy) return;
  __proactiveBusy = true;
  try {
    const st = readProactiveState();
    if (st.enabled === false) return;
    const now = new Date();
    const dow = now.getDay(); // 0=Sun, 6=Sat
    const isWeekday = dow >= 1 && dow <= 5;
    const todayStr = localDateStr(now);
    const hm = now.getHours() * 60 + now.getMinutes();

    // 1. Weekday Morning Briefing (08:10 ~ 08:25)
    if (isWeekday && hm >= 8 * 60 + 10 && hm <= 8 * 60 + 25 && st.morningSentDate !== todayStr) {
      const msg = await buildProactiveBriefingText('morning');
      if (msg) {
        enqueueAppNotification({ title: `☀️ 자비스 아침 브리핑 (${todayStr})`, body: msg, tab: 'tools' });
        st.morningSentDate = todayStr;
        writeProactiveState(st);
      }
    }
    // 2. Hourly lightweight pending-count reminder (09:00 ~ 19:00, only when items exist)
    const hour = now.getHours();
    const min = now.getMinutes();
    const hourKey = `${todayStr}-${String(hour).padStart(2, '0')}`;
    if (hour >= 9 && hour <= 19 && min <= 15 && st.lastCallReviewHourKey !== hourKey) {
      const rev = scanCallActionsForReview(7);
      const hasTodayWeekendCall = !isWeekday && rev.pendingCalls.some(c => localDateStr(new Date(c.mtime)) === todayStr);
      st.lastCallReviewHourKey = hourKey;
      writeProactiveState(st);
      if (rev.totalPendingCount > 0 && (isWeekday || hasTodayWeekendCall)) {
        const notif = buildCallReviewCountReminder(rev);
        enqueueAppNotification({
          title: notif.title,
          body: notif.body,
          tab: 'call_review',
        });
      }
    }
    // 3. Weekday Pre-Leave Reminder (17:15 ~ 17:30)
    if (isWeekday && hm >= 17 * 60 + 15 && hm <= 17 * 60 + 30 && st.eveningSentDate !== todayStr) {
      const msg = await buildProactiveBriefingText('evening');
      st.eveningSentDate = todayStr;
      writeProactiveState(st);
      if (msg) {
        enqueueAppNotification({ title: `🌆 자비스 퇴근 전 점검 (${todayStr})`, body: msg, tab: 'tools' });
      }
    }
    // 3. Hiworks Mail Baseline (always) + New Mail Watcher (weekdays 08:30 ~ 18:30 every 30 min)
    if (!st.lastSeenMailId || (isWeekday && hm >= 8 * 60 + 30 && hm <= 18 * 60 + 30 && (Date.now() - (st.lastMailCheckAt || 0)) >= 30 * 60 * 1000)) {
      st.lastMailCheckAt = Date.now();
      writeProactiveState(st);
      await checkHiworksMailAndAlert(st);
    }
  } catch (e) {
    logFatal('proactiveTick', e);
  } finally {
    __proactiveBusy = false;
  }
}

server.listen(PORT, HOST, () => {
  console.log(`JarvisHub running on http://${HOST}:${PORT}`);
  console.log(`Whisper Python: ${WHISPER_PY}`);
  setTimeout(() => refreshGCalWindowBg(), 800);
  setInterval(() => refreshGCalWindowBg(), 180000);
  setTimeout(runProactiveTick, 10000);
  setInterval(runProactiveTick, 60000);
});
