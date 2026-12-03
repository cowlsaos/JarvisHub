package com.jarvishub.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.CallLog
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.util.Base64
import android.view.View
import android.webkit.*
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity(), SensorEventListener {

    companion object {
        private const val HUB_URL = "https://your-pc.your-tailnet.ts.net/"
        private const val UPLOAD_URL = "https://your-pc.your-tailnet.ts.net/api/call/upload"
        private const val SAVE_MD_URL = "https://your-pc.your-tailnet.ts.net/api/call/save-md"
        private const val BRIDGE_CFG_URL = "https://your-pc.your-tailnet.ts.net/api/config/bridge"
        private const val VOICE_ANCHOR_URL = "https://your-pc.your-tailnet.ts.net/api/voice-anchor"
    }

    private lateinit var webView: WebView
    private lateinit var earTouchShield: View
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var lastBackPressedAt: Long = 0L

    private var sensorManager: SensorManager? = null
    private var proximitySensor: Sensor? = null
    private var proximityEnabled: Boolean = true
    private var isNearActive: Boolean = false
    private var activeAppTab: String = "jarvis"
    @Volatile private var isLiveCallActive: Boolean = false
    private var proximityWakeLock: PowerManager.WakeLock? = null
    private var cpuWakeLock: PowerManager.WakeLock? = null
    private var audioDeviceCallback: AudioDeviceCallback? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var nearTriggerRunnable: Runnable? = null
    private val voicePlayExec = Executors.newSingleThreadExecutor()
    @Volatile private var earpieceTrack: AudioTrack? = null
    private var alertPollRunnable: Runnable? = null

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = filePathCallback ?: return@registerForActivityResult
        filePathCallback = null
        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            cb.onReceiveValue(null)
            return@registerForActivityResult
        }
        val data = result.data!!
        val uris = mutableListOf<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i).uri?.let { uris.add(it) }
            }
        } else {
            data.data?.let { uris.add(it) }
        }
        cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ -> }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        requestRuntimePermissions()

        try {
            val pmBat = getSystemService(Context.POWER_SERVICE) as? PowerManager
            val prefsBat = getSharedPreferences("jarvis_prefs", MODE_PRIVATE)
            if (pmBat != null && !pmBat.isIgnoringBatteryOptimizations(packageName) && !prefsBat.getBoolean("askedBatteryOpt", false)) {
                prefsBat.edit().putBoolean("askedBatteryOpt", true).apply()
                startActivity(Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
            }
        } catch (_: Exception) {}

        // Wrap WebView inside a FrameLayout so Android 15 system bar & IME insets physically constrain WebView bounds
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = false
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = false

        val root = FrameLayout(this).apply {
            setBackgroundColor(0xFF131B31.toInt())
        }
        val webViewContainer = FrameLayout(this).apply {
            setBackgroundColor(0xFF131B31.toInt())
        }
        webView = WebView(this)
        webView.setBackgroundColor(0xFF0B1020.toInt())
        webViewContainer.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        root.addView(
            webViewContainer,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        earTouchShield = View(this).apply {
            setBackgroundColor(0xFF000000.toInt())
            visibility = View.GONE
            isClickable = true
            isFocusable = true
            elevation = 100f
            setOnTouchListener { _, _ -> true }
        }
        root.addView(
            earTouchShield,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(root)

        ViewCompat.setOnApplyWindowInsetsListener(webViewContainer) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bottomPad = maxOf(bars.bottom, ime.bottom)
            v.setPadding(bars.left, bars.top, bars.right, bottomPad)
            insets
        }
        ViewCompat.requestApplyInsets(webViewContainer)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = true
        settings.databaseEnabled = true

        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val u = request?.url?.toString() ?: return false
                if (u.contains("calendar.google.com") || u.endsWith(".apk", ignoreCase = true)) {
                    try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u))) } catch (_: Exception) {}
                    return true
                }
                return false
            }
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                syncBridgeConfigFromPc()
            }
        }

        webView.setDownloadListener { url, _, _, _, _ ->
            try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {}
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                runOnUiThread {
                    request?.grant(request.resources)
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                val accepts = fileChooserParams?.acceptTypes?.filter { it.isNotBlank() } ?: emptyList()
                val allowMulti = fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                val wantsImagesOnly = accepts.isNotEmpty() && accepts.all { it.contains("image", ignoreCase = true) }
                if (wantsImagesOnly) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        try {
                            val photoIntent = Intent(MediaStore.ACTION_PICK_IMAGES).apply {
                                if (allowMulti) {
                                    putExtra(
                                        MediaStore.EXTRA_PICK_IMAGES_MAX,
                                        minOf(6, MediaStore.getPickImagesMaxLimit()).coerceAtLeast(2)
                                    )
                                }
                            }
                            fileChooserLauncher.launch(photoIntent)
                            return true
                        } catch (_: Exception) {}
                    }
                    try {
                        val pickIntent = Intent(Intent.ACTION_PICK, MediaStore.Images.Media.EXTERNAL_CONTENT_URI).apply {
                            type = "image/*"
                            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMulti)
                        }
                        fileChooserLauncher.launch(pickIntent)
                        return true
                    } catch (_: Exception) {}
                }
                val wantsAudio = accepts.any { it.contains("audio", ignoreCase = true) || it.contains(".m4a", ignoreCase = true) }
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    if (wantsAudio) {
                        type = "audio/*"
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            val callDirUri = Uri.parse("content://com.android.externalstorage.documents/document/primary%3ARecordings%2FCall")
                            putExtra(DocumentsContract.EXTRA_INITIAL_URI, callDirUri)
                        }
                    } else {
                        type = "*/*"
                        val mimes = accepts.map {
                            when {
                                it.equals(".pdf", ignoreCase = true) -> "application/pdf"
                                it.contains("/") -> it
                                else -> "*/*"
                            }
                        }.filter { it != "*/*" }.distinct().toTypedArray()
                        if (mimes.isNotEmpty()) putExtra(Intent.EXTRA_MIME_TYPES, mimes)
                    }
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMulti)
                }
                fileChooserLauncher.launch(intent)
                return true
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript("(window.handleAppBack ? window.handleAppBack() : false)") { res ->
                    if (res == "true") return@evaluateJavascript
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        val now = System.currentTimeMillis()
                        if (now - lastBackPressedAt < 2000L) {
                            finish()
                        } else {
                            lastBackPressedAt = now
                            Toast.makeText(this@MainActivity, "뒤로가기를 한 번 더 누르면 종료됩니다.", Toast.LENGTH_SHORT).show()
                        }
                    }
                }
            }
        })

        val startUrl = when (intent?.action) {
            "com.jarvishub.app.ACTION_LATEST_CALL" -> "${HUB_URL}?action=latest_call"
            "com.jarvishub.app.ACTION_OPEN_BRIEFING" -> "${HUB_URL}?tab=${URLEncoder.encode(intent.getStringExtra("tab") ?: "tools", "UTF-8")}"
            else -> HUB_URL
        }
        webView.loadUrl(startUrl)
        BriefingReceiver.scheduleDailyBriefings(this)
        if (intent?.action == Intent.ACTION_SEND) {
            mainHandler.postDelayed({ handleShareIntent(intent) }, 2500L)
        }

        sensorManager = getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        proximitySensor = sensorManager?.getDefaultSensor(Sensor.TYPE_PROXIMITY)
        proximityEnabled = getSharedPreferences("jarvis_prefs", MODE_PRIVATE).getBoolean("proximityEnabled", true)
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (pm != null && pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
            proximityWakeLock = pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "jarvishub:proximity").apply {
                setReferenceCounted(false)
            }
        }
        cpuWakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvishub:livecall")?.apply {
            setReferenceCounted(false)
        }
    }

    private fun updateCallProximityProtection() {
        runOnUiThread {
            val onVoiceTab = (activeAppTab == "jarvis" || activeAppTab == "claude")
            val wantProxScreenOff = proximityEnabled && (isLiveCallActive || (isNearActive && onVoiceTab))
            try {
                if (wantProxScreenOff) {
                    if (proximityWakeLock?.isHeld == false) proximityWakeLock?.acquire(15 * 60 * 1000L)
                } else {
                    if (proximityWakeLock?.isHeld == true) proximityWakeLock?.release()
                }
            } catch (_: Exception) {}
            try {
                if (isLiveCallActive || isNearActive) {
                    if (cpuWakeLock?.isHeld == false) cpuWakeLock?.acquire(15 * 60 * 1000L)
                } else {
                    if (cpuWakeLock?.isHeld == true) cpuWakeLock?.release()
                }
            } catch (_: Exception) {}
            val showShield = proximityEnabled && isNearActive && (onVoiceTab || isLiveCallActive)
            earTouchShield.visibility = if (showShield) View.VISIBLE else View.GONE
        }
    }

    override fun onResume() {
        super.onResume()
        sensorManager?.unregisterListener(this)
        proximitySensor?.let {
            sensorManager?.registerListener(this, it, SensorManager.SENSOR_DELAY_NORMAL)
        }
        updateCallProximityProtection()
        startForegroundAlertPoll()
        evalJs("window.onNativeAppResumed && window.onNativeAppResumed()")
    }

    override fun onPause() {
        super.onPause()
        nearTriggerRunnable?.let { mainHandler.removeCallbacks(it) }
        nearTriggerRunnable = null
        stopForegroundAlertPoll()
        if (!isLiveCallActive && !isNearActive) {
            sensorManager?.unregisterListener(this)
        }
    }

    override fun onDestroy() {
        sensorManager?.unregisterListener(this)
        audioDeviceCallback?.let { cb ->
            (getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.unregisterAudioDeviceCallback(cb)
        }
        audioDeviceCallback = null
        try { if (proximityWakeLock?.isHeld == true) proximityWakeLock?.release() } catch (_: Exception) {}
        try { if (cpuWakeLock?.isHeld == true) cpuWakeLock?.release() } catch (_: Exception) {}
        stopEarpieceInternal()
        voicePlayExec.shutdownNow()
        super.onDestroy()
    }

    private fun startForegroundAlertPoll() {
        stopForegroundAlertPoll()
        alertPollRunnable = object : Runnable {
            override fun run() {
                thread { BriefingReceiver.pollServerNotifications(this@MainActivity) }
                mainHandler.postDelayed(this, 15000L)
            }
        }
        mainHandler.postDelayed(alertPollRunnable!!, 2500L)
    }

    private fun stopForegroundAlertPoll() {
        alertPollRunnable?.let { mainHandler.removeCallbacks(it) }
        alertPollRunnable = null
    }

    private fun detectAudioRouteKind(): String {
        val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return "none"
        try {
            val outDevs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            if (outDevs.any {
                it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                it.type == AudioDeviceInfo.TYPE_BLE_SPEAKER ||
                it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
            }) return "bluetooth"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (am.availableCommunicationDevices.any {
                    it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                    it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
                }) return "bluetooth"
            }
            if (outDevs.any {
                it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                it.type == AudioDeviceInfo.TYPE_USB_HEADSET
            }) return "wired"
        } catch (_: Exception) {}
        return "none"
    }

    private fun applyPreferredCommDevice(am: AudioManager) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val devs = am.availableCommunicationDevices
                val bt = devs.firstOrNull {
                    it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                    it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                }
                val wired = devs.firstOrNull {
                    it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                    it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                    it.type == AudioDeviceInfo.TYPE_USB_HEADSET
                }
                val earpiece = devs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
                (bt ?: wired ?: earpiece)?.let { am.setCommunicationDevice(it) }
            } else {
                @Suppress("DEPRECATION")
                if (detectAudioRouteKind() == "bluetooth") {
                    am.startBluetoothSco()
                    am.isBluetoothScoOn = true
                }
                @Suppress("DEPRECATION")
                am.isSpeakerphoneOn = false
            }
        } catch (_: Exception) {}
    }

    private fun routeAudioOutput(enableCallAudio: Boolean) {
        val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        if (enableCallAudio) {
            volumeControlStream = AudioManager.STREAM_VOICE_CALL
            am.mode = AudioManager.MODE_IN_COMMUNICATION
            applyPreferredCommDevice(am)
            if (audioDeviceCallback == null) {
                val cb = object : AudioDeviceCallback() {
                    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
                        applyPreferredCommDevice(am)
                        evalJs("window.onNativeAudioRouteChanged && window.onNativeAudioRouteChanged(${JSONObject.quote(detectAudioRouteKind())})")
                    }
                    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
                        applyPreferredCommDevice(am)
                        evalJs("window.onNativeAudioRouteChanged && window.onNativeAudioRouteChanged(${JSONObject.quote(detectAudioRouteKind())})")
                    }
                }
                audioDeviceCallback = cb
                am.registerAudioDeviceCallback(cb, mainHandler)
            }
        } else {
            audioDeviceCallback?.let { am.unregisterAudioDeviceCallback(it) }
            audioDeviceCallback = null
            volumeControlStream = AudioManager.USE_DEFAULT_STREAM_TYPE
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    am.clearCommunicationDevice()
                } else {
                    @Suppress("DEPRECATION")
                    am.stopBluetoothSco()
                    @Suppress("DEPRECATION")
                    am.isBluetoothScoOn = false
                    @Suppress("DEPRECATION")
                    am.isSpeakerphoneOn = false
                }
            } catch (_: Exception) {}
            am.mode = AudioManager.MODE_NORMAL
        }
    }

    private fun stopEarpieceInternal() {
        try {
            earpieceTrack?.let { tr ->
                if (tr.playState == AudioTrack.PLAYSTATE_PLAYING) tr.pause()
                tr.flush()
            }
        } catch (_: Exception) {}
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    override fun onSensorChanged(event: SensorEvent?) {
        if (!proximityEnabled || event?.sensor?.type != Sensor.TYPE_PROXIMITY) return
        val maxRange = proximitySensor?.maximumRange ?: 5f
        val isNear = event.values[0] < minOf(maxRange, 4f)
        val onVoiceTab = (activeAppTab == "jarvis" || activeAppTab == "claude" || isLiveCallActive)
        if (isNear) {
            if (!onVoiceTab) return
            earTouchShield.visibility = View.VISIBLE
            if (!isNearActive && nearTriggerRunnable == null) {
                nearTriggerRunnable = Runnable {
                    nearTriggerRunnable = null
                    isNearActive = true
                    updateCallProximityProtection()
                    vibrateShort(45)
                    evalJs("window.onProximityVoice && window.onProximityVoice(true)")
                }
                mainHandler.postDelayed(nearTriggerRunnable!!, 350L)
            }
        } else {
            nearTriggerRunnable?.let {
                mainHandler.removeCallbacks(it)
                nearTriggerRunnable = null
            }
            if (isNearActive) {
                isNearActive = false
                updateCallProximityProtection()
                vibrateDouble()
                evalJs("window.onProximityVoice && window.onProximityVoice(false)")
            } else {
                earTouchShield.visibility = View.GONE
            }
        }
    }

    private fun vibrateShort(ms: Long) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                vm.defaultVibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
                v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
            }
        } catch (_: Exception) {}
    }

    private fun vibrateDouble() {
        try {
            val timings = longArrayOf(0, 35, 65, 35)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                vm.defaultVibrator.vibrate(VibrationEffect.createWaveform(timings, -1))
            } else {
                @Suppress("DEPRECATION")
                val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
                v.vibrate(VibrationEffect.createWaveform(timings, -1))
            }
        } catch (_: Exception) {}
    }

    private fun syncBridgeConfigFromPc() {
        thread {
            try {
                val conn = (URL(BRIDGE_CFG_URL).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 5000
                    readTimeout = 5000
                }
                if (conn.responseCode in 200..299) {
                    val txt = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                    val json = JSONObject(txt)
                    val prefs = getSharedPreferences("jarvis_prefs", MODE_PRIVATE)
                    val glossObj = json.optJSONObject("glossary")
                    prefs.edit()
                        .putString("geminiApiKey", json.optString("geminiApiKey", ""))
                        .putString("appsScriptUrl", json.optString("appsScriptUrl", ""))
                        .putString("appsScriptToken", json.optString("appsScriptToken", "jarvis-jarvishub"))
                        .putString("glossaryJson", glossObj?.toString() ?: "{}")
                        .apply()
                }
                conn.disconnect()
            } catch (_: Exception) {}
            // Also cache 15s voice anchor locally for phone-direct speaker accuracy
            try {
                val anchorFile = File(filesDir, "my_voice_anchor.m4a")
                if (!anchorFile.exists() || anchorFile.length() < 1000L) {
                    val aConn = (URL(VOICE_ANCHOR_URL).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 5000
                        readTimeout = 10000
                    }
                    if (aConn.responseCode in 200..299) {
                        anchorFile.writeBytes(aConn.inputStream.readBytes())
                    }
                    aConn.disconnect()
                }
            } catch (_: Exception) {}
        }
    }

    private fun analyzeDirectlyOnPhoneWithGemini(callName: String, audioBytes: ByteArray): JSONObject {
        val prefs = getSharedPreferences("jarvis_prefs", MODE_PRIVATE)
        val apiKey = prefs.getString("geminiApiKey", "") ?: ""
        if (apiKey.isBlank()) {
            throw RuntimeException("PC가 꺼져 있고 휴대폰에 캐싱된 Gemini 키가 없습니다. PC가 켜져 있을 때 앱을 한 번 열어주세요.")
        }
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
            - 앞뒤 문맥과 안 맞는 엉뚱한 단어는 오디오 발음과 대조해 교정하세요.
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

        val safetyArr = org.json.JSONArray()
            .put(JSONObject().put("category", "HARM_CATEGORY_HARASSMENT").put("threshold", "BLOCK_NONE"))
            .put(JSONObject().put("category", "HARM_CATEGORY_HATE_SPEECH").put("threshold", "BLOCK_NONE"))
            .put(JSONObject().put("category", "HARM_CATEGORY_SEXUALLY_EXPLICIT").put("threshold", "BLOCK_NONE"))
            .put(JSONObject().put("category", "HARM_CATEGORY_DANGEROUS_CONTENT").put("threshold", "BLOCK_NONE"))

        fun invokePhoneGemini(targetModel: String, parts: org.json.JSONArray): Pair<String, String> {
            val reqJson = JSONObject().apply {
                put("contents", org.json.JSONArray().put(JSONObject().put("parts", parts)))
                put("generationConfig", JSONObject().put("temperature", 0.1))
                put("safetySettings", safetyArr)
            }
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
            if (code !in 200..299) return Pair("", "HTTP $code: $respText")
            val partsArr = JSONObject(respText).optJSONArray("candidates")?.optJSONObject(0)
                ?.optJSONObject("content")?.optJSONArray("parts") ?: return Pair("", "empty")
            val md = StringBuilder()
            for (i in 0 until partsArr.length()) md.append(partsArr.getJSONObject(i).optString("text", ""))
            return Pair(md.toString().trim(), "")
        }

        val reqParts = org.json.JSONArray()
        val anchorFile = File(filesDir, "my_voice_anchor.m4a")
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

        var (markdown, lastErr) = invokePhoneGemini("gemini-3.8-flash", reqParts)
        if (markdown.isBlank() && hasAnchor) {
            val singleParts = org.json.JSONArray().put(audioPart).put(promptPart)
            val r2 = invokePhoneGemini("gemini-3.8-flash", singleParts)
            markdown = r2.first; if (r2.second.isNotBlank()) lastErr = r2.second
        }
        if (markdown.isBlank()) {
            val singleParts = org.json.JSONArray().put(audioPart).put(promptPart)
            val r3 = invokePhoneGemini("gemini-3.5-flash-lite", singleParts)
            markdown = r3.first; if (r3.second.isNotBlank()) lastErr = r3.second
        }
        if (markdown.isBlank()) throw RuntimeException("폰 직접 Gemini 오류: $lastErr")

        // Save directly to PC server (<0.5s, beats Google Drive sync lag!) OR fallback to Apps Script when PC is OFF
        val scriptUrl = prefs.getString("appsScriptUrl", "") ?: ""
        val scriptToken = prefs.getString("appsScriptToken", "jarvis-jarvishub") ?: "jarvis-jarvishub"
        val mdFileName = callName.substringBeforeLast('.') + ".md"
        CallEndReceiver.markCallAnalyzed(prefs, callName)
        thread {
            var savedOnPc = false
            try {
                val pConn = (URL(SAVE_MD_URL).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    connectTimeout = 5000
                    readTimeout = 20000
                    setRequestProperty("Content-Type", "application/json")
                }
                val pPayload = JSONObject()
                    .put("fileName", mdFileName)
                    .put("content", markdown)
                    .put("audioName", callName)
                    .put("audioBase64", b64)
                pConn.outputStream.use { it.write(pPayload.toString().toByteArray(Charsets.UTF_8)) }
                val pcCode = pConn.responseCode
                pConn.disconnect()
                savedOnPc = pcCode in 200..299
            } catch (_: Exception) {}
            if (!savedOnPc && scriptUrl.isNotBlank()) {
                try {
                    val sConn = (URL(scriptUrl).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        doOutput = true
                        connectTimeout = 15000
                        readTimeout = 60000
                        setRequestProperty("Content-Type", "application/json")
                    }
                    val sPayload = JSONObject()
                        .put("token", scriptToken)
                        .put("action", "save_call")
                        .put("mdName", mdFileName)
                        .put("markdown", markdown)
                        .put("audioName", callName)
                        .put("audioBase64", b64)
                        .put("audioMime", "audio/mp4")
                    sConn.outputStream.use { it.write(sPayload.toString().toByteArray(Charsets.UTF_8)) }
                    val sc = sConn.responseCode
                    sConn.disconnect()
                    if (sc in 200..299) {
                        val doneMsg = JSONObject.quote("☁️ 구글드라이브 저장 완료: $mdFileName")
                        evalJs("window.onLatestCallStatus && window.onLatestCallStatus($doneMsg)")
                    }
                } catch (_: Exception) {}
            }
        }

        return JSONObject()
            .put("ok", true)
            .put("fileName", mdFileName)
            .put("content", markdown)
            .put("standalone", true)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == "com.jarvishub.app.ACTION_LATEST_CALL") {
            webView.loadUrl("${HUB_URL}?action=latest_call")
        } else if (intent.action == "com.jarvishub.app.ACTION_OPEN_BRIEFING") {
            val tab = intent.getStringExtra("tab") ?: "tools"
            webView.loadUrl("${HUB_URL}?tab=${URLEncoder.encode(tab, "UTF-8")}")
        } else if (intent.action == Intent.ACTION_SEND) {
            handleShareIntent(intent)
        }
    }

    @Suppress("DEPRECATION")
    private fun handleShareIntent(intent: Intent?) {
        if (intent == null || intent.action != Intent.ACTION_SEND) return
        val mime = intent.type ?: "text/plain"
        val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT) ?: ""
        val streamUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }
        thread {
            try {
                if (streamUri != null) {
                    val bytes = contentResolver.openInputStream(streamUri)?.use { it.readBytes() } ?: return@thread
                    if (bytes.size > 20 * 1024 * 1024) return@thread
                    val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                    val qB64 = JSONObject.quote(b64)
                    val qMime = JSONObject.quote(mime)
                    val qName = JSONObject.quote(streamUri.lastPathSegment ?: "shared_file")
                    val qText = JSONObject.quote(sharedText)
                    evalJs("window.onSharedMedia && window.onSharedMedia($qB64, $qMime, $qName, $qText)")
                } else if (sharedText.isNotBlank()) {
                    val qText = JSONObject.quote(sharedText)
                    evalJs("window.onSharedMedia && window.onSharedMedia('', 'text/plain', '', $qText)")
                }
            } catch (_: Exception) {}
        }
    }

    private fun requestRuntimePermissions() {
        val perms = mutableListOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.READ_PHONE_STATE,
            Manifest.permission.READ_CALL_LOG
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            perms.add(Manifest.permission.BLUETOOTH_CONNECT)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            perms.add(Manifest.permission.READ_MEDIA_AUDIO)
            perms.add(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            perms.add(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        val missing = perms.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            permissionLauncher.launch(missing.toTypedArray())
        }
    }

    private fun evalJs(js: String) {
        runOnUiThread {
            webView.evaluateJavascript(js, null)
        }
    }

    private data class CallFileRef(val name: String, val openStream: () -> InputStream?)

    private fun findLatestCallRecording(): CallFileRef? {
        // 1. Try MediaStore.Audio.Media (works reliably on Android 13-15 with READ_MEDIA_AUDIO)
        val projection = arrayOf(
            MediaStore.Audio.Media._ID,
            MediaStore.Audio.Media.DISPLAY_NAME,
            MediaStore.Audio.Media.RELATIVE_PATH,
            MediaStore.Audio.Media.DATE_MODIFIED
        )
        val sortOrder = "${MediaStore.Audio.Media.DATE_MODIFIED} DESC"
        try {
            contentResolver.query(
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                projection,
                null,
                null,
                sortOrder
            )?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME)
                val pathCol = cursor.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH)
                while (cursor.moveToNext()) {
                    val name = cursor.getString(nameCol) ?: continue
                    val rel = if (pathCol >= 0) (cursor.getString(pathCol) ?: "") else ""
                    val isCall = rel.contains("Call", ignoreCase = true) ||
                        rel.contains("Recordings", ignoreCase = true) ||
                        name.contains("통화", ignoreCase = true)
                    if (isCall) {
                        val id = cursor.getLong(idCol)
                        val contentUri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id)
                        return CallFileRef(name) { contentResolver.openInputStream(contentUri) }
                    }
                }
            }
        } catch (_: Exception) {}

        // 2. Fallback: direct directory scan
        val extRoot = Environment.getExternalStorageDirectory()
        val dirs = listOf(
            File(extRoot, "Recordings/ixiO"),
            File(extRoot, "Recordings/Call"),
            File(extRoot, "Recordings/TPhoneCallRecords"),
            File(extRoot, "Call"),
            File(extRoot, "Recordings")
        )
        val latest = dirs
            .filter { it.exists() && it.isDirectory }
            .flatMap { it.listFiles()?.toList() ?: emptyList() }
            .filter { it.isFile && it.length() > 1024 }
            .maxByOrNull { it.lastModified() }
        return latest?.let { f -> CallFileRef(f.name) { f.inputStream() } }
    }

    inner class AndroidBridge {
        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun getAppVersion(): String = "2.5.0"

        @JavascriptInterface
        fun getAutoAnalyzeCalls(): Boolean =
            getSharedPreferences("jarvis_prefs", MODE_PRIVATE).getBoolean("autoAnalyzeCalls", true)

        @JavascriptInterface
        fun setAutoAnalyzeCalls(enabled: Boolean) {
            getSharedPreferences("jarvis_prefs", MODE_PRIVATE).edit().putBoolean("autoAnalyzeCalls", enabled).apply()
        }

        @JavascriptInterface
        fun getAudioRouteKind(): String = detectAudioRouteKind()

        @JavascriptInterface
        fun setActiveTab(tab: String) {
            runOnUiThread {
                activeAppTab = tab
                updateCallProximityProtection()
            }
        }

        @JavascriptInterface
        fun setLiveCallActive(active: Boolean) {
            runOnUiThread {
                isLiveCallActive = active
                updateCallProximityProtection()
            }
        }

        @JavascriptInterface
        fun showNativeNotification(title: String, body: String, tab: String) {
            getSharedPreferences("jarvis_prefs", MODE_PRIVATE)
                .edit().putLong("lastNotifTs", System.currentTimeMillis()).apply()
            BriefingReceiver.postJarvisNotification(this@MainActivity, title, body, tab.ifBlank { "tools" }, 2099)
        }

        @JavascriptInterface
        fun getProximityEnabled(): Boolean = proximityEnabled

        @JavascriptInterface
        fun setProximityEnabled(enabled: Boolean) {
            proximityEnabled = enabled
            getSharedPreferences("jarvis_prefs", MODE_PRIVATE).edit().putBoolean("proximityEnabled", enabled).apply()
            runOnUiThread {
                if (!enabled) isNearActive = false
                updateCallProximityProtection()
            }
        }

        @JavascriptInterface
        fun setEarpieceMode(enabled: Boolean) {
            runOnUiThread {
                try {
                    routeAudioOutput(enabled)
                    if (!enabled) stopEarpieceInternal()
                } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        fun playEarpiecePcm24k(b64: String) {
            if (b64.isBlank()) return
            voicePlayExec.execute {
                try {
                    val bytes = Base64.decode(b64, Base64.DEFAULT)
                    if (bytes.isEmpty()) return@execute
                    var tr = earpieceTrack
                    if (tr == null || tr.state != AudioTrack.STATE_INITIALIZED) {
                        val minBuf = AudioTrack.getMinBufferSize(24000, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
                        val attrs = AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                        val fmt = AudioFormat.Builder()
                            .setSampleRate(24000)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .build()
                        tr = AudioTrack.Builder()
                            .setAudioAttributes(attrs)
                            .setAudioFormat(fmt)
                            .setBufferSizeInBytes(maxOf(minBuf * 2, 9600))
                            .setTransferMode(AudioTrack.MODE_STREAM)
                            .build()
                        earpieceTrack = tr
                    }
                    if (tr.playState != AudioTrack.PLAYSTATE_PLAYING) tr.play()
                    tr.write(bytes, 0, bytes.size, AudioTrack.WRITE_BLOCKING)
                } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        fun stopEarpiecePlayback() {
            voicePlayExec.execute { stopEarpieceInternal() }
        }

        @JavascriptInterface
        fun listRecentCalls(): String {
            // 1. Load recent CallLog entries (if permission granted) to tag incoming/outgoing
            val callLogs = mutableListOf<Triple<Long, Long, String>>()
            if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED) {
                try {
                    val clProj = arrayOf(CallLog.Calls.DATE, CallLog.Calls.DURATION, CallLog.Calls.TYPE)
                    contentResolver.query(
                        CallLog.Calls.CONTENT_URI, clProj, null, null, "${CallLog.Calls.DATE} DESC"
                    )?.use { cc ->
                        val dCol = cc.getColumnIndex(CallLog.Calls.DATE)
                        val durCol = cc.getColumnIndex(CallLog.Calls.DURATION)
                        val tCol = cc.getColumnIndex(CallLog.Calls.TYPE)
                        while (cc.moveToNext() && callLogs.size < 800) {
                            val startMs = if (dCol >= 0) cc.getLong(dCol) else 0L
                            val durMs = if (durCol >= 0) cc.getLong(durCol) * 1000L else 0L
                            val type = if (tCol >= 0) cc.getInt(tCol) else 0
                            val dir = when (type) {
                                CallLog.Calls.OUTGOING_TYPE -> "out"
                                CallLog.Calls.INCOMING_TYPE -> "in"
                                else -> ""
                            }
                            if (startMs > 0L && dir.isNotEmpty()) {
                                callLogs.add(Triple(startMs, durMs, dir))
                            }
                        }
                    }
                } catch (_: Exception) {}
            }

            fun parseNameTsMs(fileName: String, fallbackMs: Long): Long {
                val m = Regex("_(20\\d{2})(\\d{2})(\\d{2})(\\d{2})(\\d{2})(\\d{2})").find(fileName)
                if (m != null) {
                    try {
                        val cal = java.util.Calendar.getInstance()
                        cal.set(
                            m.groupValues[1].toInt(),
                            m.groupValues[2].toInt() - 1,
                            m.groupValues[3].toInt(),
                            m.groupValues[4].toInt(),
                            m.groupValues[5].toInt(),
                            m.groupValues[6].toInt()
                        )
                        cal.set(java.util.Calendar.MILLISECOND, 0)
                        return cal.timeInMillis
                    } catch (_: Exception) {}
                }
                return fallbackMs
            }

            fun matchDirection(recTsMs: Long, recDurMs: Long): String {
                if (callLogs.isEmpty() || recTsMs <= 0L) return ""
                var bestDir = ""
                var bestDiff = 150_000L // within 2.5 min
                for ((startMs, durMs, dir) in callLogs) {
                    val endMs = startMs + durMs
                    val diffStart = kotlin.math.abs(recTsMs - startMs)
                    val diffEnd = kotlin.math.abs(recTsMs - endMs)
                    val diff = kotlin.math.min(diffStart, diffEnd)
                    if (diff < bestDiff) {
                        bestDiff = diff
                        bestDir = dir
                    }
                }
                return bestDir
            }

            val arr = org.json.JSONArray()
            val projection = arrayOf(
                MediaStore.Audio.Media._ID,
                MediaStore.Audio.Media.DISPLAY_NAME,
                MediaStore.Audio.Media.RELATIVE_PATH,
                MediaStore.Audio.Media.DATE_MODIFIED,
                MediaStore.Audio.Media.DURATION
            )
            val sortOrder = "${MediaStore.Audio.Media.DATE_MODIFIED} DESC"
            try {
                contentResolver.query(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    projection, null, null, sortOrder
                )?.use { cursor ->
                    val idCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                    val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME)
                    val pathCol = cursor.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH)
                    val dateCol = cursor.getColumnIndex(MediaStore.Audio.Media.DATE_MODIFIED)
                    val durCol = cursor.getColumnIndex(MediaStore.Audio.Media.DURATION)
                    while (cursor.moveToNext() && arr.length() < 300) {
                        val name = cursor.getString(nameCol) ?: continue
                        val rel = if (pathCol >= 0) (cursor.getString(pathCol) ?: "") else ""
                        val isCall = rel.contains("Call", ignoreCase = true) ||
                            rel.contains("Recordings", ignoreCase = true) ||
                            name.contains("통화", ignoreCase = true)
                        if (isCall) {
                            val id = cursor.getLong(idCol)
                            val uriStr = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id).toString()
                            val dateMs = if (dateCol >= 0) cursor.getLong(dateCol) * 1000L else 0L
                            val durationMs = if (durCol >= 0) cursor.getLong(durCol) else 0L
                            val tsForMatch = parseNameTsMs(name, dateMs)
                            val dir = matchDirection(tsForMatch, durationMs)
                            arr.put(
                                JSONObject()
                                    .put("name", name)
                                    .put("uri", uriStr)
                                    .put("dateMs", dateMs)
                                    .put("durationMs", durationMs)
                                    .put("dir", dir)
                            )
                        }
                    }
                }
            } catch (_: Exception) {}
            return arr.toString()
        }

        @JavascriptInterface
        fun uploadCallByUri(uriStr: String, fileName: String) {
            thread {
                try {
                    val safeMsg = JSONObject.quote("⏳ \"$fileName\" 전송 및 AI 분석 중... (10~30초)")
                    evalJs("window.onLatestCallStatus && window.onLatestCallStatus($safeMsg)")
                    val audioBytes = contentResolver.openInputStream(Uri.parse(uriStr))?.use { it.readBytes() }
                        ?: throw RuntimeException("파일을 열 수 없습니다.")
                    dispatchCallAudioBytes(fileName, audioBytes)
                } catch (e: Exception) {
                    val err = JSONObject.quote("❌ 전송/분석 실패: ${e.message}")
                    evalJs("window.onLatestCallStatus && window.onLatestCallStatus($err)")
                }
            }
        }

        @JavascriptInterface
        fun uploadLatestCall() {
            val audioPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                Manifest.permission.READ_MEDIA_AUDIO
            } else {
                Manifest.permission.READ_EXTERNAL_STORAGE
            }
            if (ContextCompat.checkSelfPermission(this@MainActivity, audioPerm) != PackageManager.PERMISSION_GRANTED) {
                requestRuntimePermissions()
                evalJs("window.onLatestCallStatus && window.onLatestCallStatus('⚠️ 오디오 파일 접근 권한을 허용한 뒤 다시 눌러주세요.')")
                return
            }

            thread {
                try {
                    evalJs("window.onLatestCallStatus && window.onLatestCallStatus('🔍 갤럭시에서 직전 통화녹음 찾는 중...')")
                    val callRef = findLatestCallRecording()
                    if (callRef == null) {
                        evalJs("window.onLatestCallStatus && window.onLatestCallStatus('❌ 통화녹음 폴더(Recordings/Call)에서 파일을 찾지 못했습니다.')")
                        return@thread
                    }

                    val safeMsg = JSONObject.quote("⏳ 직전 통화 발견: ${callRef.name} — PC로 전송 및 AI 분석 중... (1분 내외)")
                    evalJs("window.onLatestCallStatus && window.onLatestCallStatus($safeMsg)")

                    val audioBytes = callRef.openStream()?.use { it.readBytes() }
                        ?: throw RuntimeException("파일을 열 수 없습니다.")
                    dispatchCallAudioBytes(callRef.name, audioBytes)
                } catch (e: Exception) {
                    val err = JSONObject.quote("❌ 전송/분석 실패: ${e.message}")
                    evalJs("window.onLatestCallStatus && window.onLatestCallStatus($err)")
                }
            }
        }
    }

    private fun dispatchCallAudioBytes(callName: String, audioBytes: ByteArray) {
        var respText: String
        val prefs = getSharedPreferences("jarvis_prefs", MODE_PRIVATE)
        val hasLocalGeminiKey = !(prefs.getString("geminiApiKey", "").isNullOrBlank())

        if (hasLocalGeminiKey) {
            // 1st priority: Direct on-phone Gemini 3.8 Flash + Apps Script Google Drive archive (works 24/7 even when PC is OFF)
            try {
                evalJs("window.onLatestCallStatus && window.onLatestCallStatus('⚡ 폰 직통 Gemini 분석 + 구글드라이브 저장 중... (5~15초)')")
                val direct = analyzeDirectlyOnPhoneWithGemini(callName, audioBytes)
                respText = direct.toString()
            } catch (directErr: Exception) {
                // Fallback to PC if phone direct call fails
                evalJs("window.onLatestCallStatus && window.onLatestCallStatus('🔄 PC 서버로 재시도 중...')")
                respText = sendAudioToPcServer(callName, audioBytes)
            }
        } else {
            evalJs("window.onLatestCallStatus && window.onLatestCallStatus('⏳ PC 서버로 전송 및 AI 분석 중...')")
            respText = sendAudioToPcServer(callName, audioBytes)
        }
        val quoted = JSONObject.quote(respText)
        evalJs("window.onLatestCallDone && window.onLatestCallDone($quoted)")
    }

    private fun sendAudioToPcServer(callName: String, audioBytes: ByteArray): String {
        val encodedName = URLEncoder.encode(callName, "UTF-8")
        val conn = (URL("$UPLOAD_URL?filename=$encodedName").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 10000
            readTimeout = 300000
            setRequestProperty("Content-Type", "application/octet-stream")
            setRequestProperty("X-Filename", encodedName)
        }
        conn.outputStream.use { it.write(audioBytes) }
        val code = conn.responseCode
        val respText = (if (code in 200..299) conn.inputStream else conn.errorStream)
            ?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "{}"
        conn.disconnect()
        return respText
    }
}
