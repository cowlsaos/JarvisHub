# 🤖 AI-Agent Guided Installation (`JarvisHub v2.0.0`)

This file is designed so any AI coding agent (**Claude Code**, **Antigravity**, **Cursor**, **Codex**, **Gemini CLI**) can install and verify **JarvisHub** end-to-end for the user.

---

## Step 1: Check Prerequisites on Host Machine

Verify the user's machine has:
1. **OS**: Windows 10 / 11 (required for `server/wasapi_capture.ps1`, `server/jarvis_tray.ps1`, and `server/zoom_speaker_watch.ps1`; macOS/Linux can still run `server/server.mjs` web/chat/call/calendar features without Windows tray/WASAPI).
2. **Node.js `22+`** (`node -v`).
3. **ffmpeg** on PATH or specified path (for 1-click Zoom recording & audio slicing).
4. *(Optional)* **Tailscale** (`tailscale status`) for private HTTPS phone-to-PC sync (`tailscale serve --bg 8787`).
5. *(Optional)* **JDK 17 + Android SDK** if building the Kotlin Android app in `android/`.

---

## Step 2: Ask the User 3 Quick Questions

Before configuring files, ask the user only what is missing:
1. **Gemini API Key**: Paste `GEMINI_API_KEY` from [Google AI Studio](https://aistudio.google.com/) (required for 0.5s Gemini Live Voice Phone & Call Analyzer).
2. **Personal Context (`TELOS.md`)**: What are your current 2–4 top projects/priorities and key working rules?
3. **Optional Bridges**: Do you want to configure Google Apps Script (`apps-script/Code.gs`) for 24/7 Google Calendar & Drive sync, and/or Telegram Bot (`TELEGRAM_BOT_TOKEN` + chat ID) for proactive morning/evening briefings?

---

## Step 3: Clone & Configure Files

1. Clone this repo (`git clone https://github.com/cowlsaos/JarvisHub.git`).
2. Create `.env` from `.env.example` and populate `GEMINI_API_KEY` (plus optional `TELEGRAM_BOT_TOKEN`, `TELEGRAM_HOME_CHANNEL`).
3. Copy `server/jarvis_config.example.json` to `server/jarvis_config.json` and update `appsScriptUrl` / `appsScriptToken` if deployed.
4. Create `TELOS.md` in the user's Obsidian vault path (configured in `server/server.mjs` as `OBSIDIAN_TELOS`) using the user's priorities from Step 2.
5. Verify Windows paths in `server/server.mjs` and `server/jarvis_tray.ps1` match where the repo was cloned.

---

## Step 4: Register System Tray Auto-Start (Windows)

Register a Task Scheduler logon job (`JarvisHubServer`) pointing to:
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File "<REPO>\server\jarvis_tray.ps1"
```
This runs `server/server.mjs` silently with **zero visible CMD window**, provides a tray icon (`^`), logs 1-minute lightweight active-window titles (`window_history/YYYY-MM-DD.log`), and restarts Node automatically if it exits.

If Tailscale is installed, run:
```bash
tailscale serve --bg 8787
```

---

## Step 5: Self-Verify Before Reporting Complete

Run and confirm ALL checks pass:
1. `node --check server/server.mjs` exits `0`.
2. `GET http://127.0.0.1:8787/api/health` returns `{"ok":true,...}`.
3. `GET http://127.0.0.1:8787/api/pulse` returns `{"ok":true,...}`.
4. `GET http://127.0.0.1:8787/api/live/session-config` returns `ok: true` and `tools[0].functionDeclarations.length === 8`.
5. `http://127.0.0.1:8787` loads the JarvisHub Web UI cleanly (`200 OK`).
