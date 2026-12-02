<div align="center">

# ⚡ JarvisHub (`v1.9.0`)

**Self-Hosted Personal AI Assistant Hub — 0.5s Real-Time Voice AI Phone, 1-Click Zero-Popup Zoom WASAPI Recorder, Silent Android Call Analyzer & Obsidian/Google Calendar Sync**

*PC(Windows)와 안드로이드 폰을 Tailscale로 직통 연결하는 초경량 개인 AI 비서 허브*

[![Version](https://img.shields.io/badge/release-v1.9.0-6366f1?style=for-the-badge)](https://github.com/cowlsaos/JarvisHub)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Android Kotlin](https://img.shields.io/badge/Android-Kotlin-7F52FF?style=for-the-badge&logo=kotlin&logoColor=white)](https://kotlinlang.org/)
[![Gemini Live API](https://img.shields.io/badge/Gemini-2.5%20Flash%20Live-4285F4?style=for-the-badge&logo=google&logoColor=white)](https://ai.google.dev/)
[![Windows WASAPI](https://img.shields.io/badge/Windows-WASAPI%20Loopback-0078D4?style=for-the-badge&logo=windows&logoColor=white)](https://learn.microsoft.com/en-us/windows/win32/coreaudio/wasapi)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=for-the-badge)](LICENSE)

</div>

---

## ✨ What Makes JarvisHub Different?

Most personal AI setups are just chat wrappers. **JarvisHub** turns your own Windows PC + Android phone into a **true real-world executive assistant** with zero third-party cloud lock-in:

| Feature | Highlights |
|---|---|
| **📞 0.5s Real-Time AI Voice Phone** | Powered by **Gemini 2.5 Flash Native Audio (Live API)** — hold your phone to your ear (`👂 ON`) for private **earpiece-mode** voice calls with natural speech, instant barge-in interruption, real-time transcripts saved straight into your chat, **7 local PC tools** (NAS/CAD search, Call search, Calendar/To-Dos, Slack, Mail, Hermes), 20s silence auto-hangup, and a monthly usage counter. |
| **⚡ 1-Click Zero-Popup Zoom Recorder** | Pure **Windows WASAPI Loopback + Mic + `gdigrab` Video** recorder (`wasapi_capture.ps1`) — **no Chrome screen-share popup, no `[Share system audio]` checkbox, immune to Chromium's 2-min AudioNode GC bug**. Captures both `eConsole` and Bluetooth Hands-Free (`eCommunications`) + live Zoom UI Automation participant/active-speaker tracking (`zoom_speaker_watch.ps1`). |
| **📱 100% Silent Android Call Analyzer** | Automatically analyzes Samsung call recordings in the background after every call (`CallEndReceiver.kt`) using a **15-second Voice Anchor** for accurate `[Me]` vs `[Other]` speaker diarization, **self-learning typo glossary**, 1-tap speaker swap, HTTP 206 timestamp audio playback, full-text transcript search, and contact **Mini-CRM**. |
| **💬 PC ↔ Phone Synced Persistent Chat** | KakaoTalk-style persistent chat history (`chat_history.json`) shared across PC browser and Android app — voice calls and text chats live in one unified timeline. |
| **📅 Bidirectional Calendar & Obsidian Sync** | Check off or delete To-Dos on PC or phone → automatically syncs with **Obsidian Markdown** and **Google Calendar** via a 24/7 Google Apps Script bridge (`Code.gs`), even when your PC is asleep. |
| **🗂️ Local PC & NAS CAD (DWG) Search** | Fast SQLite FTS5 internal text indexer (`local_index.py` / `local_search.py`) for searching thousands of engineering DWG drawings & NAS paths in milliseconds. |

---

## 🏗️ System Architecture

```mermaid
flowchart LR
    Phone["📱 Android App (Kotlin v1.9.0)<br/>• Ear-to-Talk Earpiece Live Voice<br/>• Silent Post-Call Auto Analysis<br/>• Share Target (Photo/PDF Vision)"]
    PCWeb["💻 PC Web UI (index.html)<br/>• Unified Chat & 0.5s Live Phone<br/>• 1-Click Zoom Recorder + Gauges<br/>• Call Timeline / Mini-CRM / Calendar"]
    Server["⚡ Node.js Server (server.mjs)<br/>• Tailscale Private HTTPS<br/>• WASAPI Loopback + gdigrab<br/>• 7 Live Voice PC Tools"]
    Gemini["✨ Gemini API<br/>• 2.5 Flash Native Audio (Live)<br/>• 3.8 Flash (Call/Vision/STT)"]
    GAS["☁️ Google Apps Script (24/7)<br/>• Google Drive Archive<br/>• Google Calendar Bi-Sync"]
    Local["🗂️ Local PC Tools<br/>• Obsidian Second Brain<br/>• SQLite FTS5 DWG Search<br/>• Read-Only Slack / Mail / Hermes"]

    Phone <-->|"Tailscale HTTPS"| Server
    PCWeb <-->|"localhost / Tailscale"| Server
    Phone <-->|"Direct 24/7 Fallback"| GAS
    Server <--> Gemini
    Phone <-->|"WebSocket Live Audio"| Gemini
    Server <--> GAS
    Server <--> Local
```

---

## 📂 Repository Structure

```text
JarvisHub/
├── server/
│   ├── server.mjs                    # Main zero-dependency Node.js HTTP server
│   ├── public/index.html             # Single-file responsive Web UI (PC + Mobile)
│   ├── wasapi_capture.ps1            # Windows Core Audio WASAPI dual loopback + mic recorder
│   ├── zoom_speaker_watch.ps1        # Windows UIA Zoom participant & active-speaker logger
│   ├── analyze_call_gemini.mjs       # Gemini diarized call analyzer with 15s Voice Anchor
│   ├── local_index.py                # Local PC DWG/file SQLite FTS5 indexer
│   ├── local_search.py               # Fast local path & DWG internal text search CLI
│   └── jarvis_config.example.json    # Sample Apps Script bridge config
├── android/                          # Native Kotlin Android App (WebView + Bridges + CallEndReceiver)
│   └── app/src/main/java/com/jarvishub/app/
│       ├── MainActivity.kt           # Proximity sensor, earpiece audio, Share Target, CallLog
│       ├── CallEndReceiver.kt        # 100% silent post-call auto analysis worker
│       ├── BriefingReceiver.kt       # Scheduled daily briefing alarm
│       └── JarvisWidgetProvider.kt   # Home screen latest-call widget
├── apps-script/
│   └── Code.gs                       # 24/7 Google Drive + Google Calendar Apps Script bridge
├── .env.example                      # Environment variable template
└── LICENSE                           # MIT License
```

---

## 🚀 Quick Start (빠른 시작)

### 1. Prerequisites
- **Windows 10/11 PC** with [Node.js 22+](https://nodejs.org/) and `ffmpeg`
- **Google Gemini API Key** ([Google AI Studio](https://aistudio.google.com/))
- **[Tailscale](https://tailscale.com/)** for zero-config private HTTPS between your PC and phone
- *(Optional)* Android Studio / JDK 17 to build the native Android app

### 2. Configure & Run PC Server
```bash
git clone https://github.com/cowlsaos/JarvisHub.git
cd JarvisHub

# 1. Copy environment & bridge config templates
cp .env.example .env
cp server/jarvis_config.example.json server/jarvis_config.json

# 2. Edit .env with your GEMINI_API_KEY, and start the server
node server/server.mjs
```
Open `http://127.0.0.1:8787` in Chrome/Edge, or expose privately over Tailscale:
```bash
tailscale serve --bg 8787
```

### 3. Deploy 24/7 Google Apps Script Bridge *(Optional)*
1. Create a new project at [script.google.com](https://script.google.com/) and paste `apps-script/Code.gs`.
2. Set your secret token and deploy as a Web App (`Execute as: Me`, `Who has access: Anyone`).
3. Put the Web App URL & token into `server/jarvis_config.json`.

### 4. Build Android App *(Optional)*
1. Open `android/` in Android Studio (or run `./gradlew assembleDebug`).
2. Update your Tailscale URL in `MainActivity.kt` and install the APK on your phone.

---

## 🔒 Privacy & Security Design
- **100% Self-Hosted**: No external relay server — all traffic stays between your phone and your PC over **Tailscale WireGuard HTTPS**.
- **Read-Only Enterprise Connectors**: Slack, corporate email, and NAS integrations are strictly read-only by design.
- **Zero Secrets in Repo**: API keys, personal tokens, call logs, and chat histories are excluded via `.gitignore`.

---

## ⭐ Support & Contributing
If you find **JarvisHub** useful for building your own personal AI assistant, **give it a ⭐ Star!**  
Issues, PRs, and ideas for new local tools are always welcome.

<div align="center">
<sub>Built with ❤️ using Node.js, Kotlin, Windows WASAPI, Obsidian, Tailscale & Google Gemini Live API</sub>
</div>
