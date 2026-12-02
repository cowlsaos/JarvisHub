# ⚡ JarvisHub

> **무료/초저비용 24시간 개인 AI 비서 & 갤럭시 통화 자동 분석 허브**  
> No Tasker, No Make, No n8n — **Android 네이티브 앱 + Google Apps Script + Node.js + Tailscale + Gemini 3.8 Flash**로 구축하는 나만의 개인 AI 워크스페이스.

---

## ✨ 주요 기능

### 1. 📞 갤럭시 통화 100% 무음 자동 분석 (PC 꺼져 있어도 24시간 동작)
- **통화 종료 자동 감지 (`CallEndReceiver`)**: 통화가 끝나면 알림 팝업 없이 백그라운드에서 조용히 `Gemini 3.8 Flash` 오디오 멀티모달로 분석 후 Google Drive에 원본(`.m4a`)과 요약·대화 전문(`.md`)을 자동 보관합니다.
- **내 목소리 기준 샘플 (`Voice Anchor`)**: 10~15초짜리 본인 목소리 샘플을 함께 전달해 긴 통화에서도 `나 ↔ 상대방` 화자 뒤바뀜을 최소화합니다.
- **줄별 타임스탬프 원음 재생 (`▶ 00:44`)**: 대화 전문의 시각 버튼을 누르면 바로 그 시점(1초 여유 앞)부터 원본 녹음을 즉시 재생합니다. *(API 비용 0원)*
- **원클릭 화자 뒤집기 + 자동 재요약 (`🔄 화자 뒤집기`)**: 혹시 화자가 반대로 잡힌 통화도 클릭 한 번에 `나 ↔ 상대방` 반전 + 핵심 요약·체크리스트 재작성까지 완료합니다.
- **자가 학습 오타 사전 (`✏️ 오타 교정`)**: 틀린 고유명사/인명을 드래그해 교정하면 현재 파일 즉시 수정 + 개인 사전(`custom_glossary.json`)에 누적되어 다음 통화 분석·음성인식(STT)에 자동 반영됩니다.
- **삼성 전화 스타일 타임라인**: 발신(`↗`) / 수신(`↙`) 아이콘 + 통화 길이(`2분 15초`) + PC↔폰 300건 타임라인 자동 동기화.

### 2. ✅ 선택형 할 일 & 구글 캘린더 양방향 연동
- 통화에서 추출된 **내가 직접 해야 할 액션(To-Do)**만 체크박스로 선택 등록 → Google Drive(`할일목록.md`) + Obsidian 동기화.
- 기한(`[기한: YYYY-MM-DD HH:mm]`)이 있는 항목은 **Google Calendar에 자동 일정 등록** (삼성 캘린더 자동 연동).
- Google Apps Script `doGet`으로 기존 구글 캘린더 일정도 양방향 조회해 웹/앱 7열 달력에 통합 표시.

### 3. 👂 귀에 대고 말하는 모바일 AI 비서 (`Sensor.TYPE_PROXIMITY`)
- 폰을 귀에 대면 진동과 함께 음성 녹음 시작 → 귀에서 떼면 자동 STT(`Gemini 3.8 Flash`) → AI 에이전트(Hermes / GPT / Claude)에게 즉시 전달.
- **평일 아침 8:00 / 퇴근 전 17:30** 앱 자체 브리핑 푸시 알림 (`BriefingReceiver`, PC 꺼져 있어도 캘린더 일정 브리핑 동작).

---

## 🏗️ 아키텍처

```mermaid
flowchart LR
  Phone["📱 Android App (JarvisHub)<br/>CallEndReceiver · Proximity · WebView"]
  GAS["☁️ Google Apps Script<br/>24/7 Drive & Calendar Bridge"]
  Gemini["✨ Gemini 3.8 Flash<br/>Audio Multimodal & STT"]
  PC["💻 PC Server (Node.js :8787)<br/>Tailscale HTTPS · Hermes · Obsidian"]

  Phone -->|"24/7 Direct Audio Analysis"| Gemini
  Phone -->|"Save .md/.m4a & Calendar"| GAS
  Phone <-->|"Tailscale Private HTTPS"| PC
  PC -->|"Read/Write Calendar"| GAS
```

---

## 📁 폴더 구조

```text
JarvisHub-OSS/
├── server/                 # Node.js 웹/API 서버 + 반응형 웹 UI (PC/모바일)
│   ├── server.mjs
│   ├── analyze_call_gemini.mjs
│   ├── jarvis_config.example.json
│   └── public/             # index.html, manifest.json, icon.svg
├── apps-script/            # Google Apps Script 24시간 서버리스 브리지
│   └── Code.gs
├── android/                # Kotlin 네이티브 안드로이드 앱 (Android SDK 35)
│   └── app/src/main/java/com/jarvishub/app/
│       ├── MainActivity.kt
│       ├── CallEndReceiver.kt
│       ├── BriefingReceiver.kt
│       └── JarvisWidgetProvider.kt
├── .env.example
└── LICENSE
```

---

## 🚀 5분 설치 가이드

### 1. Google Apps Script 24시간 브리지 배포 (무료)
1. https://script.google.com → **새 프로젝트** 생성
2. `apps-script/Code.gs` 전체 붙여넣기 → `SECRET_TOKEN`을 원하는 비밀번호로 변경 후 저장
3. **배포 → 새 배포 → 웹 앱** (`실행 주체: 나`, `액세스 권한: 모든 사용자`) 배포 후 발급된 **웹 앱 URL** 복사

### 2. PC 서버 실행 (`Node.js 20+`)
```bash
cd server
cp jarvis_config.example.json jarvis_config.json
# jarvis_config.json 에 Apps Script URL & Token 입력
# 환경변수 GEMINI_API_KEY 설정 (.env.example 참고)
node server.mjs
```
- 외부(모바일 5G 등)에서 안전하게 접속하려면 **Tailscale** 설치 후:
  ```bash
  tailscale serve --bg 8787
  ```

### 3. Android 앱 빌드
1. `android/app/src/main/java/com/jarvishub/app/MainActivity.kt`와 `BriefingReceiver.kt`의 `YOUR-PC.YOUR-TAILNET.ts.net`을 본인 Tailscale HTTPS 주소로 변경
2. Android Studio 또는 Gradle CLI로 빌드:
   ```bash
   cd android
   ./gradlew assembleDebug
   ```
3. 생성된 `app/build/outputs/apk/debug/app-debug.apk`를 스마트폰에 설치 후 `마이크`, `오디오`, `알림`, `전화`, `통화 기록` 권한 허용

---

## 💰 예상 API 비용
- `Gemini 3.8 Flash` 오디오 멀티모달 기준 **평균 2~3분 통화 1건당 약 25~35원** 수준.
- 한 달 300통 전체 자동 분석 시 **월 약 9,000원 내외** (Google AI Studio / GCP 무료 크레딧 범위 내).
- 줄별 타임스탬프 원음 재생(`▶ 00:44`), 구글 캘린더·드라이브 연동, 아침 브리핑 알림은 **API 비용 0원**.

---

## 📄 라이선스
[MIT License](./LICENSE)
