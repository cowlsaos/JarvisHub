package com.jarvishub.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlin.concurrent.thread

class CallAnalyzeService : Service() {

    companion object {
        private const val CHANNEL_ID = "jarvis_call_bg"
        private const val NOTIF_ID = 3002
        @Volatile
        private var workerRunning = false

        fun enqueue(context: Context, delayMs: Long = 4500L) {
            try {
                val i = Intent(context, CallAnalyzeService::class.java).putExtra("delayMs", delayMs)
                ContextCompat.startForegroundService(context, i)
            } catch (_: Exception) {
                thread {
                    try {
                        if (delayMs > 0) Thread.sleep(delayMs)
                        CallEndReceiver.processRecentUnanalyzedCalls(context.applicationContext)
                    } catch (_: Exception) {}
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val delayMs = intent?.getLongExtra("delayMs", 4500L) ?: 4500L
        val notif = buildNotification()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
            } else {
                startForeground(NOTIF_ID, notif)
            }
        } catch (_: Exception) {}

        if (workerRunning) {
            return START_NOT_STICKY
        }
        workerRunning = true

        thread {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            val wl = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvishub:bgcallservice")?.apply {
                setReferenceCounted(false)
                try { acquire(170_000L) } catch (_: Exception) {}
            }
            try {
                if (delayMs > 0) Thread.sleep(delayMs)
                CallEndReceiver.processRecentUnanalyzedCalls(applicationContext)
            } catch (_: Exception) {
            } finally {
                workerRunning = false
                try { if (wl?.isHeld == true) wl.release() } catch (_: Exception) {}
                try { stopForeground(STOP_FOREGROUND_REMOVE) } catch (_: Exception) {}
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int) {
        workerRunning = false
        try { stopForeground(STOP_FOREGROUND_REMOVE) } catch (_: Exception) {}
        stopSelf(startId)
    }

    private fun buildNotification(): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "통화 백그라운드 자동분석", NotificationManager.IMPORTANCE_LOW)
            )
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("JarvisHub 통화 자동 분석 중")
            .setContentText("방금 마친 통화를 요약·저장하고 있습니다...")
            .setOngoing(true)
            .setSilent(true)
            .build()
    }
}
