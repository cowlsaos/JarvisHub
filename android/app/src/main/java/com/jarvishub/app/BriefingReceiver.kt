package com.jarvishub.app

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Calendar
import kotlin.concurrent.thread

class BriefingReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_MORNING = "com.jarvishub.app.BRIEFING_MORNING"
        const val ACTION_EVENING = "com.jarvishub.app.BRIEFING_EVENING"
        const val ACTION_POLL_ALERTS = "com.jarvishub.app.POLL_ALERTS"
        private const val CHANNEL_ID = "jarvis_briefing"
        private const val ALERT_CHANNEL_ID = "jarvis_alerts"
        private const val HUB_BASE_URL = "https://your-pc.your-tailnet.ts.net"
        private const val HUB_BRIEFING_URL = "$HUB_BASE_URL/api/briefing/daily"

        fun scheduleDailyBriefings(context: Context) {
            scheduleSlot(context, ACTION_MORNING, 8, 10, 1001)
            scheduleSlot(context, ACTION_EVENING, 17, 15, 1002)
            scheduleAlertPoll(context)
        }

        fun scheduleAlertPoll(context: Context) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(context, BriefingReceiver::class.java).apply { action = ACTION_POLL_ALERTS }
            val pi = PendingIntent.getBroadcast(
                context, 1003, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val triggerAt = System.currentTimeMillis() + 15 * 60 * 1000L
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            } catch (_: Exception) {
                am.set(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            }
        }

        private fun scheduleSlot(context: Context, action: String, hour: Int, minute: Int, reqCode: Int) {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(context, BriefingReceiver::class.java).apply { this.action = action }
            val pi = PendingIntent.getBroadcast(
                context, reqCode, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val cal = Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, hour)
                set(Calendar.MINUTE, minute)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
                if (timeInMillis <= System.currentTimeMillis() + 5000L) {
                    add(Calendar.DAY_OF_MONTH, 1)
                }
                while (get(Calendar.DAY_OF_WEEK) == Calendar.SATURDAY || get(Calendar.DAY_OF_WEEK) == Calendar.SUNDAY) {
                    add(Calendar.DAY_OF_MONTH, 1)
                }
            }
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cal.timeInMillis, pi)
            } catch (_: Exception) {
                am.set(AlarmManager.RTC_WAKEUP, cal.timeInMillis, pi)
            }
        }

        @Synchronized
        fun pollServerNotifications(context: Context) {
            try {
                val prefs = context.getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE)
                val since = prefs.getLong("lastNotifTs", 0L)
                val conn = (URL("$HUB_BASE_URL/api/notifications/pull?client=phone&since=$since").openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 6000
                    readTimeout = 8000
                }
                if (conn.responseCode == 200) {
                    val raw = conn.inputStream.bufferedReader(Charsets.UTF_8).readText()
                    val j = JSONObject(raw)
                    if (j.optBoolean("ok", false)) {
                        val latestTs = j.optLong("latestTs", 0L)
                        val arr = j.optJSONArray("items")
                        if (arr != null && since > 0L) {
                            for (i in 0 until arr.length()) {
                                val it = arr.getJSONObject(i)
                                val id = (it.optLong("ts", System.currentTimeMillis()) % 100000L).toInt() + 3000 + i
                                postJarvisNotification(
                                    context,
                                    it.optString("title", "JarvisHub"),
                                    it.optString("body", ""),
                                    it.optString("tab", "tools"),
                                    id
                                )
                            }
                        }
                        if (latestTs > since) {
                            prefs.edit().putLong("lastNotifTs", latestTs).apply()
                        } else if (since == 0L) {
                            prefs.edit().putLong("lastNotifTs", System.currentTimeMillis()).apply()
                        }
                    }
                }
                conn.disconnect()
            } catch (_: Exception) {}
            try {
                val p2 = context.getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE)
                if (p2.getBoolean("autoAnalyzeCalls", true) && CallEndReceiver.findRecentUnanalyzedRecordings(context, 21600L, 1).isNotEmpty()) {
                    CallAnalyzeService.enqueue(context, 500L)
                }
            } catch (_: Exception) {}
        }

        fun postJarvisNotification(context: Context, title: String, body: String, tab: String = "tools", notifId: Int = 2010) {
            if (body.isBlank()) return
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                nm.createNotificationChannel(
                    NotificationChannel(ALERT_CHANNEL_ID, "자비스 선제 비서 알림", NotificationManager.IMPORTANCE_HIGH)
                )
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL_ID, "자비스 일일 브리핑", NotificationManager.IMPORTANCE_DEFAULT)
                )
            }
            val openIntent = Intent(context, MainActivity::class.java).apply {
                action = "com.jarvishub.app.ACTION_OPEN_BRIEFING"
                putExtra("tab", tab)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = PendingIntent.getActivity(
                context, notifId, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(context, ALERT_CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body.lines().firstOrNull() ?: body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pi)
                .build()
            nm.notify(notifId, notif)
        }
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val act = intent?.action ?: return
        if (act == Intent.ACTION_BOOT_COMPLETED) {
            scheduleDailyBriefings(context)
            return
        }
        if (act == ACTION_POLL_ALERTS) {
            scheduleAlertPoll(context)
            val pending = goAsync()
            thread {
                try {
                    pollServerNotifications(context)
                } finally {
                    pending.finish()
                }
            }
            return
        }

        val slot = if (act == ACTION_MORNING) "morning" else "evening"
        scheduleDailyBriefings(context)

        val pendingResult = goAsync()
        thread {
            try {
                var title = if (slot == "morning") "☀️ 자비스 아침 브리핑" else "🌆 자비스 퇴근 전 점검"
                var body = ""
                var hasTodos = true

                // 1. Try PC JarvisHub server first (includes calendar + todos)
                try {
                    val conn = (URL("$HUB_BRIEFING_URL?slot=$slot").openConnection() as HttpURLConnection).apply {
                        requestMethod = "GET"
                        connectTimeout = 8000
                        readTimeout = 10000
                    }
                    if (conn.responseCode == 200) {
                        val raw = conn.inputStream.bufferedReader().readText()
                        val j = JSONObject(raw)
                        if (j.optBoolean("ok", false)) {
                            title = j.optString("title", title)
                            body = j.optString("summary", "")
                            if (slot == "evening" && j.optJSONArray("todayTodos")?.length() == 0) {
                                hasTodos = false
                            }
                        }
                    }
                    conn.disconnect()
                } catch (_: Exception) {}

                if (slot == "evening" && !hasTodos) return@thread

                // 2. Fallback for morning: read Google Calendar directly via Apps Script (works even when PC is off!)
                if (body.isBlank() && slot == "morning") {
                    val prefs = context.getSharedPreferences("jarvis_prefs", Context.MODE_PRIVATE)
                    val scriptUrl = prefs.getString("appsScriptUrl", "") ?: ""
                    val token = prefs.getString("appsScriptToken", "") ?: ""
                    if (scriptUrl.isNotBlank()) {
                        try {
                            val calUrl = "$scriptUrl?action=calendar_events&token=$token"
                            val conn = (URL(calUrl).openConnection() as HttpURLConnection).apply {
                                requestMethod = "GET"
                                instanceFollowRedirects = true
                                connectTimeout = 10000
                                readTimeout = 12000
                            }
                            if (conn.responseCode == 200) {
                                val j = JSONObject(conn.inputStream.bufferedReader().readText())
                                val arr = j.optJSONArray("events")
                                val todayCal = Calendar.getInstance()
                                val todayStr = String.format(
                                    "%04d-%02d-%02d",
                                    todayCal.get(Calendar.YEAR),
                                    todayCal.get(Calendar.MONTH) + 1,
                                    todayCal.get(Calendar.DAY_OF_MONTH)
                                )
                                val lines = mutableListOf<String>()
                                if (arr != null) {
                                    for (i in 0 until arr.length()) {
                                        val ev = arr.getJSONObject(i)
                                        if (ev.optString("date") == todayStr) {
                                            val tm = ev.optString("startTime", "")
                                            val t = ev.optString("title", "").replace(Regex("^\\[자비스]\\s*"), "")
                                            lines.add(if (tm.isNotBlank()) "• $tm $t" else "• $t")
                                        }
                                    }
                                }
                                body = if (lines.isNotEmpty()) {
                                    "📅 오늘 일정 ${lines.size}건\n" + lines.take(4).joinToString("\n")
                                } else {
                                    "📅 오늘 등록된 구글 캘린더 일정이 없습니다."
                                }
                            }
                            conn.disconnect()
                        } catch (_: Exception) {}
                    }
                }

                if (body.isNotBlank()) {
                    postJarvisNotification(context, title, body, "tools", if (slot == "morning") 2001 else 2002)
                }
            } finally {
                pendingResult.finish()
            }
        }
    }
}
