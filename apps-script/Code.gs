/**
 * JarvisHub Serverless Bridge (Google Apps Script)
 * PC가 꺼져 있어도 휴대폰 JarvisHub 앱에서 직접 호출하여:
 * 1) 구글드라이브 '통화기록/원본' 및 '통화기록/텍스트'에 저장
 * 2) 마감일(due)이 있는 할 일은 구글 캘린더에 자동 일정 등록 (삼성 캘린더 자동 동기화)
 * 3) 일반 할 일은 '통화기록/할일목록.txt'에 누적
 *
 * 배포 방법:
 * 1. https://script.google.com 접속 → [새 프로젝트]
 * 2. 이 코드 전체 붙여넣기 → 저장
 * 3. 우측 상단 [배포] → [새 배포] → 유형: [웹 앱]
 *    - 실행 주체: 나 (your-email@gmail.com)
 *    - 액세스 권한: 모든 사용자 (비밀 토큰으로 보호됨)
 * 4. 발급된 웹 앱 URL을 JarvisHub 앱 설정에 붙여넣기!
 */

const SECRET_TOKEN = 'CHANGE_ME_SECRET_TOKEN'; // 필요 시 변경 가능

function getOrCreateFolder(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function replaceOrCreateTextFile(folder, name, content) {
  const it = folder.getFilesByName(name);
  if (it.hasNext()) {
    const f = it.next();
    f.setContent(content);
    while (it.hasNext()) it.next().setTrashed(true);
    return f;
  }
  return folder.createFile(name, content, MimeType.PLAIN_TEXT);
}

function replaceOrCreateBlobFile(folder, name, blob) {
  const it = folder.getFilesByName(name);
  while (it.hasNext()) it.next().setTrashed(true);
  return folder.createFile(blob);
}

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    if (params.token !== SECRET_TOKEN) {
      return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Unauthorized' }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    const action = params.action || 'calendar_events';
    if (action === 'calendar_events') {
      const now = new Date();
      const start = params.start ? new Date(params.start) : new Date(now.getTime() - 35 * 86400000);
      const end = params.end ? new Date(params.end) : new Date(now.getTime() + 65 * 86400000);
      const cal = CalendarApp.getDefaultCalendar();
      const pad = (n) => String(n).padStart(2, '0');
      const fmtDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const events = cal.getEvents(start, end).map((ev) => {
        const isAllDay = ev.isAllDayEvent();
        const st = ev.getStartTime();
        const en = ev.getEndTime();
        return {
          id: ev.getId(),
          title: ev.getTitle(),
          date: fmtDate(st),
          startTime: isAllDay ? '' : fmtTime(st),
          endTime: isAllDay ? '' : fmtTime(en),
          allDay: isAllDay,
          location: ev.getLocation() || '',
          description: (ev.getDescription() || '').slice(0, 300),
        };
      });
      return ContentService.createTextOutput(JSON.stringify({ ok: true, count: events.length, events }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Unknown action' }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    if (data.token !== SECRET_TOKEN) {
      return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Unauthorized' }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    const root = DriveApp.getRootFolder();
    const callRoot = getOrCreateFolder(root, '통화기록');

    // 1. Save call text (and optional base64 audio) to Google Drive (deduplicated)
    if (data.action === 'save_call') {
      const textDir = getOrCreateFolder(callRoot, '텍스트');
      const mdName = data.mdName || ('call_' + Date.now() + '.md');
      replaceOrCreateTextFile(textDir, mdName, data.markdown || '');

      if (data.audioBase64 && data.audioName) {
        const audioDir = getOrCreateFolder(callRoot, '원본');
        const bytes = Utilities.base64Decode(data.audioBase64);
        const blob = Utilities.newBlob(bytes, data.audioMime || 'audio/mp4', data.audioName);
        replaceOrCreateBlobFile(audioDir, data.audioName, blob);
      }
      return ContentService.createTextOutput(JSON.stringify({ ok: true, saved: mdName }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    // 2. Register selected todos + auto-create Google Calendar events when due date exists
    if (data.action === 'add_todos') {
      const cal = CalendarApp.getDefaultCalendar();
      const createdEvents = [];
      const items = data.items || [];
      for (const item of items) {
        const title = item.text || '';
        const due = item.due || ''; // YYYY-MM-DD or YYYY-MM-DD HH:mm
        if (!title) continue;
        if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(due)) {
          const start = new Date(due.replace(' ', 'T') + ':00+09:00');
          const end = new Date(start.getTime() + 60 * 60 * 1000);
          cal.createEvent('[자비스] ' + title, start, end, { description: '출처: ' + (data.source || 'JarvisHub') });
          createdEvents.push(title);
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(due)) {
          const d = new Date(due + 'T09:00:00+09:00');
          cal.createAllDayEvent('[자비스] ' + title, d, { description: '출처: ' + (data.source || 'JarvisHub') });
          createdEvents.push(title);
        }
      }
      return ContentService.createTextOutput(JSON.stringify({ ok: true, calendarCount: createdEvents.length }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Unknown action' }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
