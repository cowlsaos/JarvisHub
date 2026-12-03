package com.jarvishub.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.telephony.TelephonyManager
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.Normalizer

class CallEndReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_DISMISS = "com.jarvishub.app.DISMISS_CALL_PROMPT"
        private const val CHANNEL_ID = "jarvis_call_prompt"
        private const val NOTIF_ID = 3001
        private const val SAVE_MD_URL = "https://your-pc.your-tailnet.ts.net/api/call/save-md"

        data class RecInfo(val uri: Uri, val rawName: String, val cleanName: String, val durationMs: Long)

        private fun normName(s: String): String =
            Normalizer.normalize(s, Normalizer.Form.NFC).replace(Regex("[\\uFE0E\\uFE0F]"), "").trim()

        fun isCallAnalyzed(prefs: SharedPreferences, rawName: String): Boolean {
            val target = normName(rawName)
            if (target.isEmpty()) return false
            if (normName(prefs.getString("lastAutoAnalyzed", "") ?: "") == target) return true
            return try {
                val arr = JSONArray(prefs.getString("analyzedCallSet", "[]") ?: "[]")
                for (i in 0 until arr.length()) {
                    if (normName(arr.optString(i, "")) == target) return true
                }
                false
            } catch (_: Exception) { false }
        }

        fun markCallAnalyzed(prefs: SharedPreferences, rawName: String) {
            val target = normName(rawName)
            if (target.isEmpty()) return
            try {
                val arr = JSONArray(prefs.getString("analyzedCallSet", "[]") ?: "[]")
                val list = mutableListOf<String>()
                for (i in 0 until arr.length()) {
                    val v = arr.optString(i, "")
                    if (v.isNotBlank() && v != target) list.add(v)
                }
                list.add(target)
                val trimmed = list.takeLast(120)
                val out = JSONArray()
                trimmed.forEach { out.put(it) }
                prefs.edit()
                    .putString("analyzedCallSet", out.toString())
                    .putString("lastAutoAnalyzed", target)
                    .apply()
            } catch (_: Exception) {}
        }

        fun findRecentUnanalyzedRecordings(context: Context, lookbackSec: Long = 21600L, maxCount: Int = 3): List<RecInfo> {
            val audioPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                Manifest.permission.READ_MEDIA_AUDIO
            } else {
                Manifest.permission.READ_EXTERNAL_STORAGE
            }
            if (ContextCompat.checkSelfPermission(context, audioPerm) != PackageManager.PERMISSION_GRANTED) {
                return emptyList()
            }
            val prefs = context.getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE)
            val cutoffSec = (System.currentTimeMillis() / 1000L) - lookbackSec
            val found = mutableListOf<RecInfo>()
            val projection = arrayOf(
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.DISPLAY_NAME,
                MediaStore.Audio.Media.RELATIVE_PATH,
                MediaStore.Audio.Media.DATE_MODIFIED,
                MediaStore.Audio.Media.DURATION
            )
            val sort = "${MediaStore.Audio.Media.DATE_MODIFIED} DESC"
            try {
                context.contentResolver.query(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    projection, null, null, sort
                )?.use { c ->
                    val idIdx = c.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                    val nameIdx = c.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME)
                    val pathIdx = c.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH)
                    val dateIdx = c.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_MODIFIED)
                    val durIdx = c.getColumnIndex(MediaStore.Audio.Media.DURATION)
                    var checked = 0
                    while (c.moveToNext() && checked < 50) {
                        checked++
                        val dm = c.getLong(dateIdx)
                        if (dm < cutoffSec) break
                        val name = c.getString(nameIdx) ?: continue
                        val rel = if (pathIdx >= 0) (c.getString(pathIdx) ?: "") else ""
                        val isCall = rel.contains("ixiO", true) ||
                            rel.contains("Call", true) ||
                            rel.contains("TPhone", true) ||
                            rel.contains("Recordings", true) ||
                            name.contains("통화", true)
                        if (!isCall) continue
                        val durMs = if (durIdx >= 0) c.getLong(durIdx) else 0L
                        if (durMs in 1..4999L) continue
                        if (isCallAnalyzed(prefs, name)) continue
                        val uri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, c.getLong(idIdx))
                        val clean = name
                            .replace(Regex("\\.[^.]+$"), "")
                            .replace(Regex("^통화\\s*녹음\\s*"), "")
                            .replace(Regex("_20\\d{12,17}$"), "")
                            .replace(Regex("_\\d{6}_\\d{6}$"), "")
                            .trim()
                            .ifBlank { name }
                        found.add(RecInfo(uri, name, clean, durMs))
                        if (found.size >= maxCount) break
                    }
                }
            } catch (_: Exception) {}
            return found.reversed()
        }

        fun processRecentUnanalyzedCalls(context: Context) {
            val prefs = context.getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE)
            if (!prefs.getBoolean("autoAnalyzeCalls", true)) return
            val apiKey = prefs.getString("geminiApiKey", "") ?: ""
            if (apiKey.isBlank()) return

            var list = findRecentUnanalyzedRecordings(context, 21600L, 3)
            if (list.isEmpty()) {
                try { Thread.sleep(4500L) } catch (_: Exception) {}
                list = findRecentUnanalyzedRecordings(context, 21600L, 3)
            }
            if (list.isEmpty()) {
                try { Thread.sleep(5000L) } catch (_: Exception) {}
                list = findRecentUnanalyzedRecordings(context, 21600L, 3)
            }
            for (rec in list) {
                if (!prefs.getBoolean("autoAnalyzeCalls", true)) break
                try {
                    val audioBytes = context.contentResolver.openInputStream(rec.uri)?.use { it.readBytes() } ?: continue
                    if (audioBytes.size > 18 * 1024 * 1024) {
                        markCallAnalyzed(prefs, rec.rawName)
                        showStatusNotif(context, "📏 대용량 통화: ${rec.cleanName}", "18MB 이상 녹음입니다. PC에서 업로드해 분석해 주세요.")
                        continue
                    }
                    val markdown = runGeminiAutoAnalyze(context, prefs, apiKey, rec.rawName, audioBytes)
                    val mdName = rec.rawName.substringBeforeLast('.') + ".md"
                    val savedPc = saveToPcServer(mdName, markdown, rec.rawName, audioBytes)
                    if (!savedPc) {
                        saveToAppsScript(prefs, mdName, markdown, rec.rawName, audioBytes)
                    }
                    markCallAnalyzed(prefs, rec.rawName)
                    showDoneNotif(context, "✅ 통화 자동 분석: ${rec.cleanName}", extractSummaryPreview(markdown))
                } catch (_: Exception) {}
            }
        }

        private fun runGeminiAutoAnalyze(
            context: Context,
            prefs: SharedPreferences,
            apiKey: String,
            callName: String,
            audioBytes: ByteArray
        ): String {
            val b64 = Base64.encodeToString(audioBytes, Base64.NO_WRAP)
            val today = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.KOREA).format(java.util.Date())
            val glossLines = StringBuilder()
            try {
                val gObj = JSONObject(prefs.getString("glossaryJson", "{}") ?: "{}")
                val keys = gObj.keys()
                while (keys.hasNext()) {
                    val w = keys.next()
                    val r = gObj.optString(w, "")
                    if (w.isNotBlank() && r.isNotBlank()) glossLines.append("\n- $w → $r")
                }
            } catch (_: Exception) {}
            val glossBlock = if (glossLines.isNotEmpty()) "\n[사용자 교정 사전 — 아래 오인식은 반드시 오른쪽 표기로 작성]$glossLines" else ""

            val prompt = """
                당신은 한국어 업무 통화 녹음을 정밀하게 받아쓰고 요약하는 전문 비서입니다. (파일명: "$callName")$glossBlock
                [화자 구분 규칙]
                - 사용자("나")는 MyCompany 소속 YourName 프로(프로님)입니다. 파일명의 이름/회사가 "상대방"입니다.
                - 목소리 톤, 호칭("프로님" = 나), 문맥을 종합해 화자를 반드시 `나` 또는 `상대방`으로 구분하세요.
                [받아쓰기 규칙]
                - "네", "예", "응", "아니요" 같은 짧은 응답도 절대 생략하지 말고 [MM:SS] 화자: 대사 형식으로 전부 기록하세요.
                - 자주 쓰는 용어: 제미나이, 클로드, 헤르메스, 옵시디언, 테일스케일, 체크리스트, MyCompany, 오토캐드, 레이아웃스튜디오, 컨베이어, 가이드, 프레임, 대칭, 도면, CAD, BOM, A프로젝트.
                [출력 형식 — 3개 섹션만 출력]
                ## 핵심 요약
                - **관련 현장/프로젝트:** (언급된 현장명/고객사 또는 개인/일상)
                - (통화 목적, 합의 내용, 수량·규격, 상대방이 진행할 사항 등 사실 정리를 3~5줄로 요약)

                ## 결정사항 및 할 일
                - **오직 나(YourName 프로)가 직접 실행·확인·회신·전달해야 할 구체적 행동(To-Do)만** 동사형으로 짧게 적으세요.
                - 단순 수량/규격 메모, 이미 끝난 합의 사실, 상대방이 알아서 할 일은 위 핵심 요약에만 쓰고 여기엔 절대 넣지 마세요.
                - 각 항목 맨 앞에 `[현장명 또는 회사명]` 태그를 붙이세요 (예: `[A프로젝트] ...`).
                - 날짜/기한이 있는 항목만 오늘($today) 기준으로 맨 뒤에 `[기한: YYYY-MM-DD]` 또는 `[기한: YYYY-MM-DD HH:mm]`을 붙이고, 기한이 없으면 생략하세요.
                - 내가 따로 할 일이 전혀 없으면 단독 줄로 `- 특이사항 없음` 한 줄만 적으세요.

                ## 대화 전문
                [00:00] 화자: 대사
            """.trimIndent()

            val safetyArr = JSONArray()
                .put(JSONObject().put("category", "HARM_CATEGORY_HARASSMENT").put("threshold", "BLOCK_NONE"))
                .put(JSONObject().put("category", "HARM_CATEGORY_HATE_SPEECH").put("threshold", "BLOCK_NONE"))
                .put(JSONObject().put("category", "HARM_CATEGORY_SEXUALLY_EXPLICIT").put("threshold", "BLOCK_NONE"))
                .put(JSONObject().put("category", "HARM_CATEGORY_DANGEROUS_CONTENT").put("threshold", "BLOCK_NONE"))

            fun invokeGemini(targetModel: String, parts: JSONArray): String {
                val reqJson = JSONObject()
                    .put("contents", JSONArray().put(JSONObject().put("parts", parts)))
                    .put("generationConfig", JSONObject().put("temperature", 0.1))
                    .put("safetySettings", safetyArr)
                val url = URL("https://generativelanguage.googleapis.com/v1beta/models/$targetModel:generateContent?key=${URLEncoder.encode(apiKey, "UTF-8")}")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    connectTimeout = 20000
                    readTimeout = 180000
                    setRequestProperty("Content-Type", "application/json")
                }
                conn.outputStream.use { it.write(reqJson.toString().toByteArray(Charsets.UTF_8)) }
                val code = conn.responseCode
                val respText = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "{}"
                conn.disconnect()
                if (code !in 200..299) return ""
                val partsArr = JSONObject(respText).optJSONArray("candidates")?.optJSONObject(0)
                    ?.optJSONObject("content")?.optJSONArray("parts") ?: return ""
                val md = StringBuilder()
                for (i in 0 until partsArr.length()) md.append(partsArr.getJSONObject(i).optString("text", ""))
                return md.toString().trim()
            }

            val reqParts = JSONArray()
            val anchorFile = File(context.filesDir, "my_voice_anchor.m4a")
            val hasAnchor = anchorFile.exists() && anchorFile.length() > 1000L
            if (hasAnchor) {
                val anchorB64 = Base64.encodeToString(anchorFile.readBytes(), Base64.NO_WRAP)
                reqParts.put(JSONObject().put("text", "아래 첫 번째 오디오는 사용자 '나(YourName 프로)'의 실제 목소리 기준 샘플입니다. 음색·톤만 기억하고 이 샘플은 절대 요약·전사하지 마세요."))
                reqParts.put(JSONObject().put("inline_data", JSONObject().put("mime_type", "audio/mp4").put("data", anchorB64)))
                reqParts.put(JSONObject().put("text", "아래 두 번째 오디오가 실제 분석할 통화 녹음입니다. 첫 번째 기준 샘플과 같은 목소리만 '나'로, 다른 목소리는 '상대방'으로 처음부터 끝까지 일관되게 표기하세요."))
            }
            val audioPart = JSONObject().put("inline_data", JSONObject().put("mime_type", "audio/mp4").put("data", b64))
            val promptPart = JSONObject().put("text", prompt)
            reqParts.put(audioPart)
            reqParts.put(promptPart)

            var out = invokeGemini("gemini-3.8-flash", reqParts)
            if (out.isBlank() && hasAnchor) {
                val singleParts = JSONArray().put(audioPart).put(promptPart)
                out = invokeGemini("gemini-3.8-flash", singleParts)
            }
            if (out.isBlank()) {
                val singleParts = JSONArray().put(audioPart).put(promptPart)
                out = invokeGemini("gemini-3.5-flash-lite", singleParts)
            }
            if (out.isBlank()) throw RuntimeException("Gemini 분석 응답 비어 있음")
            return out
        }

        private fun saveToPcServer(mdName: String, markdown: String, audioName: String, audioBytes: ByteArray): Boolean {
            return try {
                val b64 = Base64.encodeToString(audioBytes, Base64.NO_WRAP)
                val conn = (URL(SAVE_MD_URL).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    connectTimeout = 5000
                    readTimeout = 20000
                    setRequestProperty("Content-Type", "application/json")
                }
                val payload = JSONObject()
                    .put("fileName", mdName)
                    .put("content", markdown)
                    .put("audioName", audioName)
                    .put("audioBase64", b64)
                conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
                val code = conn.responseCode
                conn.disconnect()
                code in 200..299
            } catch (_: Exception) {
                false
            }
        }

        private fun saveToAppsScript(
            prefs: SharedPreferences,
            mdName: String,
            markdown: String,
            audioName: String,
            audioBytes: ByteArray
        ) {
            val scriptUrl = prefs.getString("appsScriptUrl", "") ?: ""
            if (scriptUrl.isBlank()) return
            val b64 = Base64.encodeToString(audioBytes, Base64.NO_WRAP)
            val conn = (URL(scriptUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 15000
                readTimeout = 60000
                setRequestProperty("Content-Type", "application/json")
            }
            val payload = JSONObject()
                .put("token", prefs.getString("appsScriptToken", "jarvis-jarvishub"))
                .put("action", "save_call")
                .put("mdName", mdName)
                .put("markdown", markdown)
                .put("audioName", audioName)
                .put("audioBase64", b64)
                .put("audioMime", "audio/mp4")
            conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            conn.responseCode
            conn.disconnect()
        }

        private fun extractSummaryPreview(md: String): String {
            val lines = md.lines()
                .map { it.trim() }
                .filter { it.startsWith("- ") && !it.contains("특이사항 없음") }
                .map { it.removePrefix("- ").replace("**", "") }
            return if (lines.isNotEmpty()) lines.take(2).joinToString("\n") else "탭하여 요약 및 대화 전문 보기"
        }

        private fun ensureChannel(nm: NotificationManager) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL_ID, "통화 자동 분석", NotificationManager.IMPORTANCE_DEFAULT)
                )
            }
        }

        private fun showStatusNotif(context: Context, title: String, text: String) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            ensureChannel(nm)
            val notif = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .build()
            nm.notify(NOTIF_ID, notif)
        }

        private fun showDoneNotif(context: Context, title: String, body: String) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            ensureChannel(nm)
            val openIntent = Intent(context, MainActivity::class.java).apply {
                action = "com.jarvishub.app.ACTION_OPEN_BRIEFING"
                putExtra("tab", "calls")
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = PendingIntent.getActivity(
                context, 3003, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body.lines().firstOrNull() ?: body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()
            nm.notify(NOTIF_ID, notif)
        }
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val act = intent?.action ?: return
        if (act == ACTION_DISMISS) {
            (context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager)?.cancel(NOTIF_ID)
            return
        }
        if (act != TelephonyManager.ACTION_PHONE_STATE_CHANGED) return

        val state = intent.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
        val prefs = context.getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE)

        if (state == TelephonyManager.EXTRA_STATE_OFFHOOK) {
            prefs.edit().putBoolean("wasInCall", true).apply()
            return
        }

        if (state == TelephonyManager.EXTRA_STATE_IDLE && prefs.getBoolean("wasInCall", false)) {
            prefs.edit().putBoolean("wasInCall", false).apply()
            if (!prefs.getBoolean("autoAnalyzeCalls", true)) return
            CallAnalyzeService.enqueue(context, 4500L)
        }
    }
}
