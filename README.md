<div align="center">

# ⚡ JarvisHub (`v2.1.0`)

**Self-Hosted Personal AI Chief of Staff — 0.5s Real-Time Earpiece AI Phone, `TELOS` Context Compass, `Pulse` Dashboard, Native App Alerts, 1-Click Zoom WASAPI Recorder & Silent Android Call Analyzer**

*PC(Windows)와 안드로이드 폰을 Tailscale로 직통 연결하는 개인 AI 비서 허브*

[![Version](https://img.shields.io/badge/release-v2.1.0-6366f1?style=for-the-badge)](https://github.com/cowlsaos/JarvisHub)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Android Kotlin](https://img.shields.io/badge/Android-Kotlin%20v2.0.0-7F52FF?style=for-the-badge&logo=kotlin&logoColor=white)](https://kotlinlang.org/)
[![Gemini Live API](https://img.shields.io/badge/Gemini-2.5%20Flash%20Live-4285F4?style=for-the-badge&logo=google&logoColor=white)](https://ai.google.dev/)
[![Windows WASAPI](https://img.shields.io/badge/Windows-WASAPI%20Loopback-0078D4?style=for-the-badge&logo=windows&logoColor=white)](https://learn.microsoft.com/en-us/windows/win32/coreaudio/wasapi)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=for-the-badge)](LICENSE)

</div>

---

## 🤖 1-Line AI Agent Installation (Claude Code / Antigravity / Cursor / Codex)

Copy and paste this single line into your AI coding agent:

```text
Read https://raw.githubusercontent.com/cowlsaos/JarvisHub/main/INSTALL.md and install JarvisHub for me.
```

---

## ✨ What Makes JarvisHub v2.0.0 Different?

Most personal AI setups are passive chat wrappers. **JarvisHub** combines your Windows PC, Android phone, and Obsidian vault into an **active Chief of Staff**:

| Feature | Highlights |
|---|---|
| **🎯 `TELOS.md` Personal Context Compass** | Maintain a ~500-token `TELOS.md` file of your active projects, working principles, and personal priorities (editable directly in Web/Mobile UI). Automatically injected into **0.5s Live Voice**, chat, and morning briefings so AI prioritizes like *your* Chief of Staff. |
| **📊 `Pulse` One-Screen Dashboard** | Zero-token executive view showing today's Google Calendar events, urgent/overdue To-Dos (1-tap complete synced bi-directionally), `TELOS` priorities, recent analyzed calls, monthly Live Voice minutes, and today's PC window activity. |
| **🔔 Proactive Chief-of-Staff Engine** | Runs quietly in the background and pings Telegram automatically: **Weekday Morning Briefing** (`08:10`), **Pre-Leave Overdue Check** (`17:15`), **30-min Corporate Mail Watcher** (with spam filter & clean baseline), and **Post-Call Urgent Action Hook** whenever a call creates a due-today/tomorrow task. |
| **📞 0.5s Real-Time AI Voice Phone** | Powered by **Gemini 2.5 Flash Native Audio (Live API)** — hold your phone to your ear (`👂 ON`) for private **earpiece-mode** voice calls with natural speech, instant barge-in interruption, synced chat history, **8 local PC tools** (NAS/CAD search, Call search, Calendar/To-Dos, Slack, Mail, PC Activity, Hermes), and 20s silence auto-hangup. |
| **🖥️ Lightweight Zero-Cost Window Timeline** | `jarvis_tray.ps1` runs your server with **zero visible CMD window** and logs active foreground window/CAD drawing titles once per minute (~48 KB/day, 30-day auto-cleanup, zero OCR token cost). Ask Jarvis *"What drawing was I looking at around 2 PM?"* via `get_pc_activity`. |
| **⚡ 1-Click Zero-Popup Zoom Recorder** | Pure **Windows WASAPI Loopback + Mic + `gdigrab` Video** recorder (`wasapi_capture.ps1`) — **no Chrome screen-share popup, no `[Share system audio]` checkbox, immune to Chromium's 2-min AudioNode GC bug**. Captures both `eConsole` and Bluetooth Hands-Free (`eCommunications`) + live Zoom UIA speaker tracking (`zoom_speaker_watch.ps1`). |
| **📱 100% Silent Android Call Analyzer** | Automatically analyzes post-call recordings in the background (`CallEndReceiver.kt`) with **15s Voice Anchor** speaker diarization, **3-stage Gemini fallback**, self-learning typo glossary, HTTP 206 timestamp playback, full-text transcript search, and contact **Mini-CRM**. |
| **💬 PC ↔ Phone Synced Persistent Chat** | KakaoTalk-style persistent chat history (`chat_history.json`) + `visibilitychange`/`focus` auto-sync across PC browser and Android app (`v2.0.0`). |

---

## 🏗️ System Architecture

```mermaid
flowchart LR
    Phone["📱 Android App (Kotlin v2.0.0)<br/>• Ear-to-Talk Earpiece Live Voice<br/>• Silent Post-Call 3-Stage Auto Analysis<br/>• Share Target (Photo/PDF Vision)"]
    PCWeb["💻 PC & Mobile Web UI (index.html)<br/>• Unified Chat & 0.5s Live Phone<br/>• Pulse Dashboard & TELOS Editor<br/>• 1-Click Zoom Recorder / Mini-CRM / Calendar"]
    Server["⚡ Node.js + Hidden Tray (server.mjs + jarvis_tray.ps1)<br/>• Tailscale HTTPS & Proactive Telegram Alerts<br/>• WASAPI Loopback + gdigrab + Window Logger<br/>• 8 Live Voice PC Tools"]
    Gemini["✨ Gemini API<br/>• 2.5 Flash Native Audio (Live)<br/>• 3.8 Flash / 3.5 Flash-Lite Fallback"]
    GAS["☁️ Google Apps Script (24/7)<br/>• Google Drive Archive<br/>• Google Calendar Bi-Sync"]
    Local["🗂️ Local PC Tools<br/>• Obsidian Vault (TELOS + todo.md)<br/>• SQLite FTS5 DWG Search<br/>• Read-Only Slack / Mail / Window Log"]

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
├── INSTALL.md                        # Autonomous AI-agent installer prompt guide
├── server/
│   ├── server.mjs                    # Main Node.js server + Proactive Chief of Staff + 8 Live Tools
│   ├── jarvis_tray.ps1               # Hidden server watchdog + Windows System Tray + 1-min Window Logger
│   ├── public/index.html             # Single-file responsive Web UI (Pulse, TELOS, Chat, Calls, Calendar)
│   ├── wasapi_capture.ps1            # Windows Core Audio WASAPI dual loopback + mic recorder
│   ├── zoom_speaker_watch.ps1        # Windows UIA Zoom participant & active-speaker logger
│   ├── analyze_call_gemini.mjs       # Gemini diarized call analyzer with 15s Voice Anchor & 3-stage fallback
│   ├── local_index.py                # Local PC DWG/file SQLite FTS5 indexer
│   ├── local_search.py               # Fast local path & DWG internal text search CLI
│   └── jarvis_config.example.json    # Sample Apps Script bridge config
├── android/                          # Native Kotlin Android App (v2.0.0)
│   └── app/src/main/java/com/jarvishub/app/
│       ├── MainActivity.kt           # Proximity sensor, earpiece audio, Share Target, File Chooser, CallLog
│       ├── CallEndReceiver.kt        # 100% silent post-call auto analysis worker (3-stage Gemini fallback)
│       ├── BriefingReceiver.kt       # Scheduled daily briefing alarm
│       └── JarvisWidgetProvider.kt   # Home screen latest-call widget
├── apps-script/
│   └── Code.gs                       # 24/7 Google Drive + Google Calendar Apps Script bridge
├── .env.example                      # Environment variable template
└── LICENSE                           # MIT License
```

---

## 🚀 Manual Quick Start

1. See [`INSTALL.md`](INSTALL.md) for the exact step-by-step setup (or let your AI agent run it automatically).
2. Configure `.env` (`GEMINI_API_KEY` + optional `TELEGRAM_BOT_TOKEN` / `TELEGRAM_HOME_CHANNEL`) and `server/jarvis_config.json`.
3. Launch silently via `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File server/jarvis_tray.ps1` (or `node server/server.mjs`).
4. Open `http://127.0.0.1:8787` or expose privately over `tailscale serve --bg 8787`.

---

## 🔒 Privacy & Security Design
- **100% Self-Hosted**: No external relay server — all traffic stays between your phone and your PC over **Tailscale WireGuard HTTPS**.
- **Read-Only Enterprise Connectors**: Slack, corporate email, and NAS integrations are strictly read-only by design.
- **Zero Secrets in Repo**: API keys, personal tokens, call logs, window logs, proactive state, and chat histories are excluded via `.gitignore`.

---

## ⭐ Support & Contributing
If you find **JarvisHub** useful for building your own personal AI Chief of Staff, **give it a ⭐ Star!**  
Issues, PRs, and ideas for new local tools are always welcome.

<div align="center">
<sub>Built with ❤️ using Node.js, Kotlin, Windows WASAPI, Obsidian, Tailscale & Google Gemini Live API</sub>
</div>
