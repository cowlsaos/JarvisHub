import fs from 'node:fs';
import path from 'node:path';

const envPath = path.join(process.env.LOCALAPPDATA || '', 'hermes', '.env');

function getGeminiApiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  if (process.env.GOOGLE_API_KEY) return process.env.GOOGLE_API_KEY.trim();
  if (fs.existsSync(envPath)) {
    const txt = fs.readFileSync(envPath, 'utf8');
    const m1 = txt.match(/^GEMINI_API_KEY=(.+)$/m);
    if (m1 && m1[1].trim()) return m1[1].trim();
    const m2 = txt.match(/^GOOGLE_API_KEY=(.+)$/m);
    if (m2 && m2[1].trim()) return m2[1].trim();
  }
  return '';
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.m4a': 'audio/mp4',
    '.mp4': 'audio/mp4',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.webm': 'audio/webm',
    '.aac': 'audio/aac',
    '.amr': 'audio/amr',
    '.3gp': 'audio/3gpp',
  };
  return map[ext] || 'audio/mp4';
}

const GDRIVE_TEXT_DIR = 'G:\\내 드라이브\\통화기록\\텍스트';
const GDRIVE_TODO_FILE = 'G:\\내 드라이브\\통화기록\\할일목록.md';
const GLOSSARY_JSON = 'D:\\JarvisHub\\custom_glossary.json';

function buildContextSnippet(originalFilename) {
  const parts = [];
  try {
    if (fs.existsSync(GLOSSARY_JSON)) {
      const gloss = JSON.parse(fs.readFileSync(GLOSSARY_JSON, 'utf8').replace(/^\uFEFF/, '')) || {};
      const entries = Object.entries(gloss);
      if (entries.length) {
        parts.push(`[사용자 고유명사·오타 교정 사전 — 아래 왼쪽처럼 들리거나 오인식되기 쉬운 단어는 반드시 오른쪽 정확한 표기로 작성할 것]\n` + entries.map(([w, r]) => `- ${w} → ${r}`).join('\n'));
      }
    }
  } catch {}
  try {
    const cleanContact = String(originalFilename || '')
      .replace(/\.(m4a|mp3|wav|ogg|amr|3gp|md)$/i, '')
      .replace(/^통화\s*녹음\s*/, '')
      .replace(/_20\d{12,17}$/, '')
      .replace(/_\d{6}_\d{6}$/, '')
      .trim();
    const currentStem = String(originalFilename || '').replace(/\.[^.]+$/, '');
    if (cleanContact && cleanContact.length >= 2 && fs.existsSync(GDRIVE_TEXT_DIR)) {
      const prevFiles = fs.readdirSync(GDRIVE_TEXT_DIR)
        .filter(f => f.endsWith('.md') && f.includes(cleanContact) && f.replace(/\.md$/, '') !== currentStem)
        .map(f => ({ name: f, mtime: fs.statSync(path.join(GDRIVE_TEXT_DIR, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 2);
      if (prevFiles.length) {
        parts.push(`[같은 상대방(${cleanContact})과의 직전 통화 요약 — "그 건/지난번" 같은 지시어 해석 참고용]`);
        for (const pf of prevFiles) {
          const md = fs.readFileSync(path.join(GDRIVE_TEXT_DIR, pf.name), 'utf8');
          const sum = md.split(/##\s*대화 전문/)[0].trim().slice(0, 500);
          parts.push(`--- ${pf.name} ---\n${sum}`);
        }
      }
    }
    if (fs.existsSync(GDRIVE_TODO_FILE)) {
      const todoLines = fs.readFileSync(GDRIVE_TODO_FILE, 'utf8')
        .split(/\r?\n/)
        .filter(l => /^\s*-\s*\[ \]/.test(l))
        .slice(0, 10);
      if (todoLines.length) {
        parts.push(`[현재 진행 중인 할 일 목록 — 현장명·일정 연결 참고용]\n${todoLines.join('\n')}`);
      }
    }
  } catch {}
  return parts.length ? `\n\n[참고 맥락 — 오디오에 직접 없는 내용을 지어내지 말고, 모호한 지시어("그 건", "내일")의 현장명·맥락을 정확히 연결할 때만 참고]\n${parts.join('\n\n')}` : '';
}

export async function analyzeCallWithGemini(audioPath, originalFilename) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY가 설정되지 않았습니다. (.env에 키를 넣어주세요)');
  }

  const mimeType = getMimeType(audioPath);
  const stat = fs.statSync(audioPath);
  const model = 'gemini-3.8-flash';
  const contextSnippet = buildContextSnippet(originalFilename);

  const prompt = `당신은 한국어 업무 통화 녹음을 정밀하게 받아쓰고 요약하는 전문 비서입니다.
첨부된 통화 녹음 파일(파일명: "${originalFilename}")을 처음부터 끝까지 꼼꼼히 듣고 아래 규칙을 반드시 지켜 한국어 마크다운으로 작성하세요.${contextSnippet}

[화자 구분 핵심 규칙]
- 사용자("나")는 MyCompany 소속의 "YourName 프로(프로님)"입니다.
- 파일명에 들어있는 이름/회사/직급은 통화 "상대방"입니다.
- 목소리 톤, 말투, 호칭(예: 상대방이 "프로님", "채 프로님"이라고 부름)과 대화 맥락을 모두 종합해 화자를 정확히 구분하세요.
- 화자 표기는 반드시 \`나\` 또는 \`상대방\`(또는 \`상대방(이름)\`)으로 통일하세요.

[받아쓰기 절대 규칙 — 정확도 최우선]
- "네", "예", "응", "아니요 그건 아닙니다", "알겠습니다", "수고하세요" 같은 짧은 응답이나 맞장구도 **절대 생략하거나 합치지 말고** 빠짐없이 전부 기록하세요.
- **자주 등장하는 고유명사/전문용어 사전 (비슷한 발음이 들리면 문맥을 보고 이 단어들로 정확히 인식할 것)**:
  - AI/IT: 제미나이(Gemini), 클로드(Claude), 헤르메스(Hermes), 자비스, 옵시디언, 테일스케일, 텔레그램, 챗지피티, 체크리스트, 투두리스트, 프롬프트, 봇
  - 업무/설계: MyCompany, 보우캐드, 보우레이아웃스튜디오, 컨베이어, 가이드, 프레임, 대칭, 도면, CAD, BOM, REV, 수량, 대수, 반대 방향, 납기, 기숙사
- **발음·문맥 자가 검수**: 전사 직후 앞뒤 문맥과 전혀 안 맞는 엉뚱한 단어(예: "매킨토시" vs "체크리스트", "제일 나이" vs "제미나이", "도전" vs "도면")가 없는지 오디오 발음과 대조해 한 번 더 교정하세요.
- 각 발화 앞에 대략적인 시작 시각 \`[MM:SS]\`를 붙이세요.

[출력 형식 — 이 3개 섹션만 깔끔하게 출력]
## 핵심 요약
- **관련 현장/프로젝트:** (대화에서 언급된 현장명·고객사·프로젝트명. 예: 쿠팡 송파, 승우산업, INC28FC 등. 일상 통화면 "개인/일상")
- (통화의 핵심 목적, 합의 내용, 수량·규격, 상대방이 진행하기로 한 사항 등 사실 정리를 3~5줄로 정리)

## 결정사항 및 할 일
- **오직 나(YourName 프로)가 직접 해야 할 구체적인 행동(To-Do)만** 적으세요. (예: 도면 수정·발주·메일/카톡 회신·현장 방문·담당자 전달·상대방 회신 미도착 시 확인 등)
- **절대 넣지 말 것:** 단순 수량·규격 메모, 이미 끝난 합의 사실, 상대방이 알아서 진행하는 일(내가 따로 액션할 필요 없는 것)은 전부 위 \`## 핵심 요약\`에만 쓰고 여기엔 절대 넣지 마세요.
- 각 항목 맨 앞에 \`[현장명 또는 프로젝트명]\` 태그를 붙이고, 동사형(예: \`~ 확인 후 회신\`, \`~ 도면 수정 및 재발주\`)으로 간결하게 적으세요.
- 날짜나 기한이 언급된 항목만 맨 뒤에 \`[기한: YYYY-MM-DD]\` 또는 \`[기한: YYYY-MM-DD HH:mm]\` 형식으로 오늘 날짜(${new Date().toISOString().slice(0, 10)}) 기준으로 24시간제로 표기하세요. 기한이 없으면 생략하세요.
- 내가 따로 해야 할 일이 전혀 없는 통화면 단독 줄로 \`- 특이사항 없음\` 한 줄만 적으세요.

## 대화 전문
[00:00] 화자: 대사
[00:04] 화자: 대사
...`;

  let audioPart;
  let uploadedFileName = null;

  try {
    if (stat.size <= 18 * 1024 * 1024) {
      // Inline base64 for files <= 18MB (fast, single request)
      const b64 = fs.readFileSync(audioPath).toString('base64');
      audioPart = { inline_data: { mime_type: mimeType, data: b64 } };
    } else {
      // Gemini Files API resumable upload for large recordings (> 18MB)
      const initRes = await fetch(`https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: {
          'X-Goog-Upload-Protocol': 'resumable',
          'X-Goog-Upload-Command': 'start',
          'X-Goog-Upload-Header-Content-Length': String(stat.size),
          'X-Goog-Upload-Header-Content-Type': mimeType,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ file: { display_name: originalFilename } }),
      });
      const uploadUrl = initRes.headers.get('x-goog-upload-url');
      if (!uploadUrl) throw new Error('Gemini Files API 업로드 URL 생성 실패');

      const upRes = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'Content-Length': String(stat.size),
          'X-Goog-Upload-Offset': '0',
          'X-Goog-Upload-Command': 'upload, finalize',
        },
        body: fs.readFileSync(audioPath),
      });
      const upJson = await upRes.json();
      if (!upRes.ok || !upJson.file?.uri) {
        throw new Error(`Gemini 파일 업로드 실패: ${JSON.stringify(upJson)}`);
      }
      uploadedFileName = upJson.file.name;
      audioPart = { file_data: { mime_type: mimeType, file_uri: upJson.file.uri } };
    }

    const parts = [];
    const voiceAnchorPath = 'D:\\JarvisHub\\my_voice_anchor.m4a';
    if (fs.existsSync(voiceAnchorPath)) {
      parts.push({ text: '아래 첫 번째 오디오는 사용자 "나(YourName 프로)"의 실제 목소리 기준 샘플입니다. 이 목소리의 음색·톤만 기억하시고, 이 샘플 내용은 절대 요약·전사하지 마세요.' });
      parts.push({ inline_data: { mime_type: 'audio/mp4', data: fs.readFileSync(voiceAnchorPath).toString('base64') } });
      parts.push({ text: '아래 두 번째 오디오가 실제로 분석해야 할 통화 녹음입니다. 첫 번째 기준 샘플과 같은 목소리만 "나"로, 다른 목소리는 "상대방"으로 처음부터 끝까지 절대 뒤바뀌지 않게 일관되게 표기하세요.' });
    }
    parts.push(audioPart);
    parts.push({ text: prompt });

    const safetySettings = [
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
    ];

    const callModel = async (targetModel, reqParts) => {
      const genRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${targetModel}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: reqParts }],
          generationConfig: { temperature: 0.1 },
          safetySettings,
        }),
      });
      const genJson = await genRes.json();
      if (!genRes.ok) {
        throw new Error(`Gemini API 오류 (${genRes.status}): ${genJson.error?.message || JSON.stringify(genJson)}`);
      }
      const txt = (genJson.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
      return { txt, finishReason: genJson.candidates?.[0]?.finishReason || '' };
    };

    const singleAudioParts = [audioPart, { text: prompt }];
    let usedModel = model;
    let resObj = await callModel(model, parts);
    if (!resObj.txt && parts.length > 2) {
      // Retry without voice anchor if dual-audio triggered empty response
      resObj = await callModel(model, singleAudioParts);
    }
    if (!resObj.txt && model !== 'gemini-3.5-flash-lite') {
      usedModel = 'gemini-3.5-flash-lite';
      resObj = await callModel(usedModel, singleAudioParts);
    }
    if (!resObj.txt) throw new Error(`Gemini가 빈 응답을 반환했습니다 (${resObj.finishReason || 'empty'}).`);
    return { ok: true, model: usedModel, markdown: resObj.txt };
  } finally {
    if (uploadedFileName) {
      fetch(`https://generativelanguage.googleapis.com/v1beta/${uploadedFileName}?key=${encodeURIComponent(apiKey)}`, {
        method: 'DELETE',
      }).catch(() => {});
    }
  }
}

// CLI standalone test support
if (process.argv[1] && process.argv[1].endsWith('analyze_call_gemini.mjs') && process.argv[2]) {
  const filePath = process.argv[2];
  const origName = process.argv[3] || path.basename(filePath);
  analyzeCallWithGemini(filePath, origName)
    .then(r => console.log(r.markdown))
    .catch(err => {
      console.error(err.message);
      process.exit(1);
    });
}
