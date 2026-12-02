import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyzeCallWithGemini } from './analyze_call_gemini.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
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
const NAS_DIR = 'D:\\NAS-Search-Kit';
const OBSIDIAN_INDEX = 'D:\\Obsidian\\second-brain\\wiki\\index.md';
const OBSIDIAN_TODO = 'D:\\Obsidian\\second-brain\\wiki\\todo.md';
const GDRIVE_CALL_AUDIO_DIR = 'G:\\My Drive\\CallArchive\\원본';
const GDRIVE_CALL_TEXT_DIR = 'G:\\My Drive\\CallArchive\\텍스트';
const GDRIVE_TODO_ACTIVE = 'G:\\My Drive\\CallArchive\\할일목록.md';
const GDRIVE_TODO_DONE = 'G:\\My Drive\\CallArchive\\완료한일.md';
const MY_VOICE_NPY = 'D:\\JarvisHub\\models\\my_voice.npy';
const CONFIG_JSON = path.join(__dirname, 'jarvis_config.json');
const GLOSSARY_JSON = path.join(__dirname, 'custom_glossary.json');
const GDRIVE_GLOSSARY_JSON = 'G:\\My Drive\\CallArchive\\용어사전.json';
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

function loadAppConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_JSON, 'utf8')); } catch { return {}; }
}
function saveAppConfig(cfg) {
  fs.writeFileSync(CONFIG_JSON, JSON.stringify(cfg, null, 2), 'utf8');
}
function readGeminiKeyFromEnv() {
  const envPath = path.join(LOCAL_APPDATA, 'hermes', '.env');
  if (!fs.existsSync(envPath)) return '';
  const m = fs.readFileSync(envPath, 'utf8').match(/^GEMINI_API_KEY=(.+)$/m);
  return m ? m[1].trim() : '';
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

function jsonResponse(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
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

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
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
        appsScriptToken: cfg.appsScriptToken || 'CHANGE_ME_SECRET_TOKEN',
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

    // API: Hermes chat (GPT / Claude + Obsidian + NAS + Tools)
    if (pathname === '/api/hermes/chat' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const { message, sessionId, provider, model } = body;
      if (!message) return jsonResponse(res, 400, { error: 'message required' });

      const runHermes = async (useSessionId) => {
        const args = ['chat', '-q', message];
        if (useSessionId) args.push('--resume', useSessionId);
        if (provider) args.push('--provider', provider);
        if (model) args.push('--model', model);
        return await runProcess(HERMES_EXE, args, { cwd: 'D:\\', timeoutMs: 240000 });
      };

      let r = await runHermes(sessionId);
      const combinedCheck = `${r.stdout || ''}\n${r.stderr || ''}`;
      if (sessionId && /This chat is open in another Hermes window\/terminal/i.test(combinedCheck)) {
        // Session locked by another concurrent/stale turn -> auto-recover with a fresh session
        r = await runHermes('');
      }
      const rawOut = (r.stdout || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
      const sessMatch = rawOut.match(/Session:\s+(\S+)/);
      const nextSessionId = sessMatch ? sessMatch[1].trim() : (sessionId || '');

      let reply = '';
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
      return jsonResponse(res, 200, { ok: r.code === 0, reply, sessionId: nextSessionId });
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
자주 나오는 용어: 스큐컨베이어, 컨베이어, 710폭, 도면, 가이드, 프레임, BOM, NAS, 옵시디언, 클로드, 제미나이, 헤르메스, 자비스, 쿠팡, 체크리스트.${gHint}`;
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
            if (text) return jsonResponse(res, 200, { ok: true, text });
          }
        } catch (e) {
          console.error('[Gemini STT fallback]', e.message);
        }
      }
      const tmpFile = path.join(os.tmpdir(), `jarvis_voice_${Date.now()}.webm`);
      fs.writeFileSync(tmpFile, buf);
      try {
        const r = await runProcess(WHISPER_PY, [path.join(__dirname, 'transcribe.py'), tmpFile], { timeoutMs: 90000 });
        return jsonResponse(res, 200, { ok: r.code === 0, text: (r.stdout || '').trim(), err: r.stderr });
      } finally {
        try { fs.unlinkSync(tmpFile); } catch {}
      }
    }

    // API: NAS & Local PC Drawing Search
    if (pathname === '/api/nas/search' && req.method === 'GET') {
      const mode = url.searchParams.get('mode') || 'path';
      const q = (url.searchParams.get('q') || '').trim();
      if (mode === 'local_path' || mode === 'local_text') {
        const sub = mode === 'local_path' ? 'path' : 'text';
        const pyArgs = ['-I', path.join(__dirname, 'local_search.py'), sub, q];
        const r = await runProcess(HERMES_PY, pyArgs, { cwd: __dirname, timeoutMs: 30000 });
        return jsonResponse(res, 200, { ok: r.code === 0, output: (r.stdout || r.stderr || '').trim() });
      }
      if (!['path', 'text', 'code', 'info'].includes(mode)) return jsonResponse(res, 400, { error: 'Invalid mode' });
      const pyArgs = ['-I', path.join(NAS_DIR, 'tools', 'nas_search.py'), mode];
      if (mode !== 'info' && q) pyArgs.push(q);
      const r = await runProcess(HERMES_PY, pyArgs, { cwd: NAS_DIR, timeoutMs: 30000 });
      return jsonResponse(res, 200, { ok: r.code === 0, output: (r.stdout || r.stderr || '').trim() });
    }

    // API: Google Calendar Events (Read via Apps Script Bridge, cached 60s)
    if (pathname === '/api/calendar/events' && req.method === 'GET') {
      const cfg = readBridgeConfig();
      if (!cfg.appsScriptUrl) return jsonResponse(res, 200, { ok: false, events: [], error: 'No Apps Script URL' });
      const start = url.searchParams.get('start') || '';
      const end = url.searchParams.get('end') || '';
      const cacheKey = `${start}|${end}`;
      globalThis.__calCache = globalThis.__calCache || new Map();
      const cached = globalThis.__calCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < 60000) {
        return jsonResponse(res, 200, cached.data);
      }
      try {
        const u = new URL(cfg.appsScriptUrl);
        u.searchParams.set('action', 'calendar_events');
        u.searchParams.set('token', cfg.appsScriptToken || '');
        if (start) u.searchParams.set('start', start);
        if (end) u.searchParams.set('end', end);
        const gRes = await fetch(u.toString(), { redirect: 'follow' });
        const data = await gRes.json();
        if (data.ok) globalThis.__calCache.set(cacheKey, { ts: Date.now(), data });
        return jsonResponse(res, 200, data);
      } catch (e) {
        return jsonResponse(res, 200, { ok: false, events: [], error: String(e.message || e) });
      }
    }

    // API: Daily Briefing (for JarvisHub Android App notifications & Report tab)
    if (pathname === '/api/briefing/daily' && req.method === 'GET') {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const tmr = new Date(now.getTime() + 86400000);
      const tmrStr = `${tmr.getFullYear()}-${pad(tmr.getMonth() + 1)}-${pad(tmr.getDate())}`;
      const todos = getActiveTodos();
      const todayTodos = todos.filter(t => t.due && t.due.startsWith(todayStr));
      const tmrTodos = todos.filter(t => t.due && t.due.startsWith(tmrStr));

      let calEvents = [];
      const cfg = readBridgeConfig();
      if (cfg.appsScriptUrl) {
        try {
          const u = new URL(cfg.appsScriptUrl);
          u.searchParams.set('action', 'calendar_events');
          u.searchParams.set('token', cfg.appsScriptToken || '');
          u.searchParams.set('start', `${todayStr}T00:00:00+09:00`);
          u.searchParams.set('end', `${tmrStr}T23:59:59+09:00`);
          const gRes = await fetch(u.toString(), { redirect: 'follow' });
          const gData = await gRes.json();
          if (gData.ok) calEvents = gData.events || [];
        } catch {}
      }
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
  // Sort: items with due date first (earliest first), then undated items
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
  return sorted;
}

function appendDoneTodo(text) {
  const today = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(path.dirname(GDRIVE_TODO_DONE), { recursive: true });
  const existing = fs.existsSync(GDRIVE_TODO_DONE) ? fs.readFileSync(GDRIVE_TODO_DONE, 'utf8') : '# 완료한 할 일 (JarvisHub)\n\n';
  const next = existing.trimEnd() + `\n- [x] ${text} *(완료: ${today})*\n`;
  fs.writeFileSync(GDRIVE_TODO_DONE, next, 'utf8');
}

function getActiveTodos() {
  // Prefer Google Drive as primary source, migrate from Obsidian if Drive file doesn't exist yet
  if (fs.existsSync(GDRIVE_TODO_ACTIVE)) {
    return readTodoLines(GDRIVE_TODO_ACTIVE).filter(it => !it.done);
  }
  if (fs.existsSync(OBSIDIAN_TODO)) {
    const active = readTodoLines(OBSIDIAN_TODO).filter(it => !it.done);
    if (active.length) return writeActiveTodos(active);
  }
  return [];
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
      if (!items.length) return jsonResponse(res, 400, { error: '추가할 항목이 없습니다.' });

      const today = new Date().toISOString().slice(0, 10);
      const current = getActiveTodos();
      for (const it of items) {
        const text = `${it}${source ? ` *(출처: ${source}, ${today})*` : ` *(${today})*`}`;
        current.push({ done: false, text, due: parseDueDate(text) });
      }
      writeActiveTodos(current);

      // Forward dated items to Google Calendar via Apps Script if configured
      let calendarCount = 0;
      const cfg = loadAppConfig();
      if (cfg.appsScriptUrl) {
        try {
          const calItems = items.map(it => {
            const dm = it.match(/\[기한:\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)\]/);
            return { text: it.replace(/\[기한:[^\]]+\]/g, '').trim(), due: dm ? dm[1] : '' };
          }).filter(x => x.due);
          if (calItems.length) {
            const gRes = await fetch(cfg.appsScriptUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                token: cfg.appsScriptToken || 'CHANGE_ME_SECRET_TOKEN',
                action: 'add_todos',
                source,
                items: calItems,
              }),
            });
            const gJson = await gRes.json();
            calendarCount = gJson.calendarCount || 0;
          }
        } catch (e) {
          console.error('[AppsScript Calendar Error]', e.message);
        }
      }
      return jsonResponse(res, 200, { ok: true, added: items.length, calendarCount, path: GDRIVE_TODO_ACTIVE });
    }

    // API: Complete a To-Do item (remove from active Google Drive & Obsidian list -> move to 완료한일.md)
    if (pathname === '/api/todos/complete' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const idx = Number(body.idx);
      const current = getActiveTodos();
      if (idx >= 0 && idx < current.length) {
        const [removed] = current.splice(idx, 1);
        writeActiveTodos(current);
        appendDoneTodo(removed.text);
      }
      return jsonResponse(res, 200, { ok: true });
    }

    // API: Restore a recently completed To-Do item back to active list AND remove it from 완료한일.md
    if (pathname === '/api/todos/restore' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const rawText = String(body.text || '').trim();
      const text = rawText.replace(/\s*\*\(완료:[^)]+\)\*\s*$/, '').trim();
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
      }
      if (text) {
        const current = getActiveTodos();
        if (!current.some(x => x.text === text)) {
          current.push({ done: false, text, due: parseDueDate(text) });
          writeActiveTodos(current);
        }
      }
      return jsonResponse(res, 200, { ok: true });
    }

    // API: Permanently delete a To-Do item (active or done)
    if (pathname === '/api/todos/delete' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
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
        }
      } else {
        const idx = Number(body.idx);
        const current = getActiveTodos();
        if (idx >= 0 && idx < current.length) {
          current.splice(idx, 1);
          writeActiveTodos(current);
        }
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

    // API: Auto-enroll user's voice by finding the common speaker across multiple call files
    if (pathname === '/api/call/auto-enroll-chunk' && req.method === 'POST') {
      const batchId = (url.searchParams.get('batch') || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const idx = (url.searchParams.get('idx') || '0').replace(/[^0-9]/g, '');
      if (!batchId) return jsonResponse(res, 400, { error: 'batch required' });
      const batchDir = path.join(os.tmpdir(), `jarvis_batch_${batchId}`);
      fs.mkdirSync(batchDir, { recursive: true });
      const buf = await readBody(req, 50 * 1024 * 1024);
      const rawName = decodeURIComponent(url.searchParams.get('filename') || `c_${idx}.m4a`);
      const ext = path.extname(rawName) || '.m4a';
      fs.writeFileSync(path.join(batchDir, `call_${idx}${ext}`), buf);
      return jsonResponse(res, 200, { ok: true });
    }

    if (pathname === '/api/call/auto-enroll-run' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const batchId = String(body.batch || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const batchDir = path.join(os.tmpdir(), `jarvis_batch_${batchId}`);
      if (!batchId || !fs.existsSync(batchDir)) return jsonResponse(res, 400, { error: '업로드된 파일이 없습니다.' });
      const files = fs.readdirSync(batchDir).map(f => path.join(batchDir, f));
      try {
        const r = await runProcess(WHISPER_PY, [path.join(__dirname, 'auto_enroll_calls.py'), ...files], { timeoutMs: 240000 });
        const parsed = JSON.parse((r.stdout || '{}').trim() || '{}');
        return jsonResponse(res, 200, { ok: Boolean(parsed.ok), ...parsed, err: r.stderr });
      } finally {
        try { fs.rmSync(batchDir, { recursive: true, force: true }); } catch {}
      }
    }

    // API: Enroll user's voice (10s sample) for [나] vs [상대방] identification
    if (pathname === '/api/call/enroll-voice' && req.method === 'POST') {
      const buf = await readBody(req, 20 * 1024 * 1024);
      const tmpFile = path.join(os.tmpdir(), `jarvis_enroll_${Date.now()}.webm`);
      fs.writeFileSync(tmpFile, buf);
      try {
        const r = await runProcess(WHISPER_PY, [path.join(__dirname, 'enroll_voice.py'), tmpFile], { timeoutMs: 60000 });
        const parsed = JSON.parse((r.stdout || '{}').trim() || '{}');
        return jsonResponse(res, 200, { ok: Boolean(parsed.ok), ...parsed, err: r.stderr });
      } finally {
        try { fs.unlinkSync(tmpFile); } catch {}
      }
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
    if (pathname === '/api/call/list' && req.method === 'GET') {
      const hasMyVoice = fs.existsSync(MY_VOICE_NPY);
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
      const files = fs.readdirSync(GDRIVE_CALL_TEXT_DIR)
        .filter(f => f.endsWith('.md') || f.endsWith('.txt'))
        .map(f => {
          const st = fs.statSync(path.join(GDRIVE_CALL_TEXT_DIR, f));
          return { name: f, size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 100);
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
        const today = new Date().toISOString().slice(0, 10);
        const rePrompt = `아래는 화자(나 = 나(사용자), 상대방 = "${mdName.replace(/\.md$/, '')}")가 바로잡힌 통화 대화 전문입니다.
이 대화 전문만 보고 아래 2개 섹션만 깔끔하게 한국어 마크다운으로 다시 작성하세요. 대화 전문은 다시 출력하지 마세요.

## 핵심 요약
- **관련 현장/프로젝트:** (언급된 현장명/고객사 또는 개인/일상)
- (누가 질문/요청했고 누가 답변/진행하기로 했는지 화자를 정확히 반영해 3~4줄 요약)

## 결정사항 및 할 일
- **오직 나(나(사용자))가 직접 실행·확인·회신·전달해야 할 구체적 행동(To-Do)만** 동사형으로 짧게 적으세요.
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
      return jsonResponse(res, 200, { ok: true, name: mdName, content: finalContent });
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

    // API: Read a call transcript from Google Drive
    if (pathname === '/api/call/read' && req.method === 'GET') {
      const name = path.basename(url.searchParams.get('name') || '');
      const full = path.join(GDRIVE_CALL_TEXT_DIR, name);
      if (!name || !fs.existsSync(full)) return jsonResponse(res, 404, { error: '파일을 찾을 수 없습니다.' });
      return jsonResponse(res, 200, { ok: true, name, content: fs.readFileSync(full, 'utf8') });
    }

    // API: Upload call recording -> archive audio to Google Drive -> diarize & summarize -> save .md to Google Drive -> delete local temp
    if (pathname === '/api/call/upload' && req.method === 'POST') {
      const buf = await readBody(req, 80 * 1024 * 1024);
      const rawName = decodeURIComponent(req.headers['x-filename'] || url.searchParams.get('filename') || `call_${Date.now()}.m4a`);
      const safeBase = rawName.replace(/[\\/:*?"<>|]/g, '_').trim() || `call_${Date.now()}.m4a`;
      const ext = path.extname(safeBase) || '.m4a';
      const stem = path.basename(safeBase, ext);
      const nowStr = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
      const finalAudioName = safeBase.includes('202') ? safeBase : `${nowStr}_${safeBase}`;
      const finalMdName = `${path.basename(finalAudioName, ext)}.md`;

      fs.mkdirSync(GDRIVE_CALL_AUDIO_DIR, { recursive: true });
      fs.mkdirSync(GDRIVE_CALL_TEXT_DIR, { recursive: true });

      const tmpAudio = path.join(os.tmpdir(), `jarvis_call_${Date.now()}${ext}`);
      fs.writeFileSync(tmpAudio, buf);

      try {
        // 1. Archive original audio to Google Drive
        const gdriveAudioPath = path.join(GDRIVE_CALL_AUDIO_DIR, finalAudioName);
        fs.copyFileSync(tmpAudio, gdriveAudioPath);

        // 2. Try Gemini first if prepaid credits work; otherwise fallback to local large-v3-turbo + Claude refinement
        let engineLabel = '';
        let bodyMarkdown = '';
        let duration = 0;

        try {
          const gem = await analyzeCallWithGemini(tmpAudio, finalAudioName);
          engineLabel = `Gemini 오디오 직접 분석 (\`${gem.model}\`)`;
          bodyMarkdown = gem.markdown;
        } catch (gemErr) {
          console.log('[Call] Gemini unavailable, using local large-v3-turbo + Claude:', gemErr.message);
          const pyRes = await runProcess(WHISPER_PY, [path.join(__dirname, 'analyze_call.py'), tmpAudio], { timeoutMs: 300000 });
          let analysis;
          try {
            analysis = JSON.parse((pyRes.stdout || '').trim());
          } catch {
            throw new Error(`로컬 음성 분석 실패: ${pyRes.stderr || pyRes.stdout}`);
          }
          if (!analysis.ok) throw new Error(analysis.error || '로컬 음성 분석 실패');
          duration = analysis.duration || 0;

          const rawLines = (analysis.segments || [])
            .map(s => `[${s.time}] ${s.speaker}: ${s.text}`)
            .join('\n');

          engineLabel = `로컬 Whisper large-v3-turbo + 성문 화자분리 + Claude 문맥 교정`;
          if (rawLines.trim() && fs.existsSync(CLAUDE_EXE)) {
            const refinePrompt = `아래는 한국어 업무 통화녹음(파일명: "${finalAudioName}", 길이: ${duration}초)을 로컬 Whisper large-v3-turbo + 성문 화자분리로 1차 추출한 초안입니다.

[중요 규칙]
1. 사용자("나")는 우리회사 소속 "나(사용자)"입니다. 상대방이 "프로님"이라고 부르는 대상이 "나"입니다. 파일명의 이름/회사가 "상대방"입니다.
2. 1차 성문 화자분리가 일부 뒤바뀌거나 짧은 응답("네", "아니요" 등)의 화자가 어긋난 경우, 대화 흐름과 호칭("프로님" 등)을 근거로 화자를 "나" / "상대방"으로 정확히 교정하세요.
3. 어떤 대사도 생략하거나 합치지 말고 원문 발화를 빠짐없이 유지하되, 명백한 음성인식 오타(예: 도전→도면, 두 명들이→두 대로 등 문맥상 확실한 오타)만 자연스럽게 교정하세요.
4. 아래 3개 섹션만 깔끔한 한국어 마크다운으로 출력하세요 (불필요한 인사말 금지):

## 핵심 요약
- (3~5줄 핵심)

## 결정사항 및 할 일
- (합의 내용·수량·후속 조치, 없으면 "특이사항 없음")

## 대화 전문
[MM:SS] 나 또는 상대방: 대사

[1차 초안]
${rawLines}`;
            const cRes = await runProcess(CLAUDE_EXE, ['-p'], {
              cwd: 'D:\\JarvisHub',
              stdin: refinePrompt,
              timeoutMs: 180000,
            });
            bodyMarkdown = (cRes.stdout || '').trim() || `## 대화 전문\n\n${rawLines}`;
          } else {
            bodyMarkdown = `## 대화 전문\n\n${rawLines || '(인식된 대화 내용 없음)'}`;
          }
        }

        const mdContent = [
          `# 통화 기록: ${stem}`,
          `- 일시: ${new Date().toLocaleString('ko-KR')}`,
          duration ? `- 길이: ${duration}초` : null,
          `- 분석 엔진: ${engineLabel}`,
          `- 원본 보관: \`G:\\My Drive\\CallArchive\\원본\\${finalAudioName}\``,
          '',
          bodyMarkdown,
          '',
        ].filter(x => x !== null).join('\n');

        const gdriveMdPath = path.join(GDRIVE_CALL_TEXT_DIR, finalMdName);
        fs.writeFileSync(gdriveMdPath, mdContent, 'utf8');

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

    // Static files
    const reqFile = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(path.join(PUBLIC_DIR, reqFile));
    if (!safePath.startsWith(PUBLIC_DIR) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    const ext = path.extname(safePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(safePath).pipe(res);
  } catch (err) {
    console.error('[Server Error]', err);
    return jsonResponse(res, 500, { error: String(err.message || err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`JarvisHub running on http://${HOST}:${PORT}`);
  console.log(`Whisper Python: ${WHISPER_PY}`);
});
