$createdNew = $false
$script:singleMutex = New-Object System.Threading.Mutex($true, "Local\JarvisHubTraySingleton", [ref]$createdNew)
if (-not $createdNew) { exit 0 }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Win32Fg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@

function Open-JarvisDesktopApp([string]$query = "") {
  $edgeExe = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
  if (-not (Test-Path $edgeExe)) { $edgeExe = "C:\Program Files\Microsoft\Edge\Application\msedge.exe" }
  if (-not $query) {
    $existing = Get-Process -Name 'msedge' -ErrorAction SilentlyContinue |
      Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -like 'JarvisHub*' } |
      Select-Object -First 1
    if ($existing) {
      [Win32Fg]::ShowWindow($existing.MainWindowHandle, 9) | Out-Null
      [Win32Fg]::SetForegroundWindow($existing.MainWindowHandle) | Out-Null
      return
    }
  }
  if (Test-Path $edgeExe) {
    $argStr = "--user-data-dir=`"D:\JarvisHub\pc_app_profile`" --app=`"http://127.0.0.1:8787$query`""
    Start-Process -FilePath $edgeExe -ArgumentList $argStr
  } else {
    Start-Process "http://127.0.0.1:8787$query"
  }
}

$serverScript = "D:\JarvisHub\server.mjs"
$nodeExe = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $nodeExe) { $nodeExe = "C:\Program Files\nodejs\node.exe" }
$winHistDir = "D:\JarvisHub\window_history"
New-Item -ItemType Directory -Force -Path $winHistDir | Out-Null

# Create a crisp 32x32 purple-blue lightning icon programmatically (no external .ico needed)
function New-JarvisIcon([bool]$running) {
  $bmp = New-Object System.Drawing.Bitmap(32, 32)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)
  $bgColor = if ($running) { [System.Drawing.Color]::FromArgb(255, 99, 102, 241) } else { [System.Drawing.Color]::FromArgb(255, 220, 38, 38) }
  $bgBrush = New-Object System.Drawing.SolidBrush($bgColor)
  $g.FillEllipse($bgBrush, 1, 1, 30, 30)
  $pts = @(
    (New-Object System.Drawing.Point(18, 4)),
    (New-Object System.Drawing.Point(9, 17)),
    (New-Object System.Drawing.Point(16, 17)),
    (New-Object System.Drawing.Point(14, 28)),
    (New-Object System.Drawing.Point(23, 14)),
    (New-Object System.Drawing.Point(16, 14))
  )
  $g.FillPolygon([System.Drawing.Brushes]::White, $pts)
  $g.Dispose()
  $bgBrush.Dispose()
  $hIcon = $bmp.GetHicon()
  $icon = [System.Drawing.Icon]::FromHandle($hIcon)
  return $icon
}

$script:nodeProc = $null
$script:exiting = $false
$script:lastWinSig = ""
$script:lastCleanupDate = ""
$script:lastNotifTs = 0
$script:lastNotifTab = "tools"

function Write-ActiveWindowSnapshot {
  try {
    $now = Get-Date
    $today = $now.ToString("yyyy-MM-dd")
    if ($script:lastCleanupDate -ne $today) {
      $script:lastCleanupDate = $today
      $cutoff = $now.AddDays(-30)
      Get-ChildItem -Path $winHistDir -Filter "*.log" -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -lt $cutoff } |
        ForEach-Object { Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue }
    }
    $hwnd = [Win32Fg]::GetForegroundWindow()
    if ($hwnd -eq [IntPtr]::Zero) { return }
    $sb = New-Object System.Text.StringBuilder 512
    $len = [Win32Fg]::GetWindowText($hwnd, $sb, 512)
    if ($len -le 0) { return }
    $title = $sb.ToString().Trim()
    if (-not $title -or $title -match "^(Program Manager|Windows 기본 잠금 화면|Task Switching)$") { return }
    [uint32]$procId = 0
    [Win32Fg]::GetWindowThreadProcessId($hwnd, [ref]$procId) | Out-Null
    $procName = "app"
    if ($procId -gt 0) {
      try { $procName = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
    }
    if ($procName -match "^(LockApp|SearchHost|ShellExperienceHost|StartMenuExperienceHost)$") { return }
    $sig = "$procName|$title"
    if ($sig -eq $script:lastWinSig) { return }
    $script:lastWinSig = $sig
    $logFile = Join-Path $winHistDir "$today.log"
    $line = "{0} | {1} | {2}" -f $now.ToString("HH:mm"), $procName, ($title -replace "[\r\n]+", " ")
    [System.IO.File]::AppendAllText($logFile, $line + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
}

function Stop-JarvisNode {
  if ($script:nodeProc -and -not $script:nodeProc.HasExited) {
    try { $script:nodeProc.Kill() } catch {}
  }
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match "JarvisHub\\server\.mjs" } |
    ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }
}

function Start-JarvisNode {
  Stop-JarvisNode
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $nodeExe
  $psi.Arguments = "`"$serverScript`""
  $psi.WorkingDirectory = "D:\JarvisHub"
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
  $script:nodeProc = [System.Diagnostics.Process]::Start($psi)
}

function Ensure-JarvisNode {
  $existing = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match "JarvisHub\\server\.mjs" } |
    Select-Object -First 1
  if ($existing) {
    try {
      $script:nodeProc = [System.Diagnostics.Process]::GetProcessById([int]$existing.ProcessId)
      return
    } catch {}
  }
  Start-JarvisNode
}

Ensure-JarvisNode

$icoOnPath = "D:\JarvisHub\public\favicon.ico"
$icoOffPath = "D:\JarvisHub\public\tray_off.ico"
$iconOn = if (Test-Path $icoOnPath) { New-Object System.Drawing.Icon($icoOnPath, 32, 32) } else { New-JarvisIcon $true }
$iconOff = if (Test-Path $icoOffPath) { New-Object System.Drawing.Icon($icoOffPath, 32, 32) } else { New-JarvisIcon $false }

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $iconOn
$tray.Text = "JarvisHub 실행 중 (클릭: PC 앱 열기)"
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

function Start-JarvisBootHud {
  $hudExe = "D:\JarvisHub\JarvisBootHud.exe"
  if (Test-Path $hudExe) {
    try { Start-Process -FilePath $hudExe -WorkingDirectory "D:\JarvisHub" } catch {}
  }
}

$miOpen = $menu.Items.Add("⚡ JarvisHub 프로그램 열기")
$miOpen.Add_Click({ Open-JarvisDesktopApp })

$miBoot = $menu.Items.Add("🚀 자비스 부팅 시퀀스 실행")
$miBoot.Add_Click({ Start-JarvisBootHud })

$miRestart = $menu.Items.Add("🔄 서버 재시작")
$miRestart.Add_Click({
  Start-JarvisNode
  $tray.Icon = $iconOn
  $tray.Text = "JarvisHub 실행 중 (클릭: PC 앱 열기)"
  $tray.ShowBalloonTip(2000, "JarvisHub", "서버를 재시작했습니다.", [System.Windows.Forms.ToolTipIcon]::Info)
})

$miFolder = $menu.Items.Add("📂 줌 회의 녹화 폴더 열기")
$miFolder.Add_Click({ Start-Process "explorer.exe" "D:\JarvisHub\meetings" })

$menu.Items.Add("-") | Out-Null

$miExit = $menu.Items.Add("❌ JarvisHub 서버 종료")
$miExit.Add_Click({
  $script:exiting = $true
  Stop-JarvisNode
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
})

$tray.ContextMenuStrip = $menu

# Left-click opens/focuses standalone JarvisHub desktop app!
$tray.Add_MouseClick({
  param($s, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
    Open-JarvisDesktopApp
  }
})
$tray.Add_BalloonTipClicked({
  Open-JarvisDesktopApp ("/?tab=" + $script:lastNotifTab)
})

# Watchdog timer: auto-restart node + poll native JarvisHub notifications
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 5000
$timer.Add_Tick({
  if ($script:exiting) { return }
  if (-not $script:nodeProc -or $script:nodeProc.HasExited) {
    $tray.Icon = $iconOff
    $tray.Text = "JarvisHub 재시작 중..."
    Start-JarvisNode
    $tray.Icon = $iconOn
    $tray.Text = "JarvisHub 실행 중 (클릭: PC 버전 열기)"
  }
  try {
    $res = Invoke-RestMethod -Uri ("http://127.0.0.1:8787/api/notifications/pull?client=pc&since=" + $script:lastNotifTs) -TimeoutSec 2 -ErrorAction Stop
    if ($res -and $res.ok) {
      if ($res.latestTs) { $script:lastNotifTs = [int64]$res.latestTs }
      if ($res.items) {
        foreach ($it in $res.items) {
          $script:lastNotifTab = if ($it.tab) { [string]$it.tab } else { "tools" }
          $tray.ShowBalloonTip(6000, [string]$it.title, [string]$it.body, [System.Windows.Forms.ToolTipIcon]::Info)
        }
      }
    }
  } catch {}
})
$timer.Start()

# Lightweight 1-min window title timeline logger (text only, ~48KB/day, 30-day retention)
Write-ActiveWindowSnapshot
$winTimer = New-Object System.Windows.Forms.Timer
$winTimer.Interval = 60000
$winTimer.Add_Tick({
  if (-not $script:exiting) { Write-ActiveWindowSnapshot }
})
$winTimer.Start()

# Run cinematic JARVIS boot sequence once per Windows boot session
try {
  $bootId = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime.ToString("yyyyMMddHHmmss")
  $bootFlag = Join-Path $env:TEMP ("jarvis_boot_seq_" + $bootId + ".done")
  if (-not (Test-Path $bootFlag)) {
    New-Item -ItemType File -Path $bootFlag -Force | Out-Null
    $script:bootTimer = New-Object System.Windows.Forms.Timer
    $script:bootTimer.Interval = 2500
    $script:bootTimer.Add_Tick({
      try { $script:bootTimer.Stop(); $script:bootTimer.Dispose() } catch {}
      if (-not $script:exiting) { Start-JarvisBootHud }
    })
    $script:bootTimer.Start()
  }
} catch {}

[System.Windows.Forms.Application]::Run()
