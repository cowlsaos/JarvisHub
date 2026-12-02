param(
  [Parameter(Mandatory)][string]$OutFile
)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$start = Get-Date
$lastSpeaker = ""
$participants = New-Object 'System.Collections.Generic.HashSet[string]'
$timelineLines = New-Object 'System.Collections.Generic.List[string]'

function Write-Snapshot {
  $out = New-Object 'System.Collections.Generic.List[string]'
  if ($participants.Count -gt 0) {
    $out.Add("[Zoom 자동 감지 참석자]: " + (($participants | Sort-Object) -join ", "))
    $out.Add("")
  }
  foreach ($l in $timelineLines) { $out.Add($l) }
  $out | Set-Content -Path $OutFile -Encoding UTF8
}

Write-Snapshot

while ($true) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $zoomWins = $root.FindAll(
      [System.Windows.Automation.TreeScope]::Children,
      [System.Windows.Automation.Condition]::TrueCondition
    ) | Where-Object {
      try { $_.Current.Name -match "Zoom 회의|Zoom Meeting|Zoom Workplace" } catch { $false }
    }

    $detected = ""
    $dirty = $false
    foreach ($win in $zoomWins) {
      $elems = $win.FindAll(
        [System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.Condition]::TrueCondition
      )
      foreach ($el in $elems) {
        try {
          $n = $el.Current.Name
          if (-not $n) { continue }

          # 1. Auto-harvest participant names from Zoom video tiles / participant list items
          if ($n -match "^(.+?)(?:,\s*(?:오디오|비디오|음소거|호스트|공동 호스트|audio|video|muted|unmuted|host|co-host)| \(나\)| \(Me\))") {
            $pname = $Matches[1].Trim()
            if ($pname.Length -ge 2 -and $pname.Length -le 40 -and $pname -notmatch "Zoom|회의|버튼|메뉴|설정|공유") {
              if ($participants.Add($pname)) { $dirty = $true }
            }
          }

          # 2. Detect active speaker
          if (-not $detected -and $n -match "(.+?)(?:이\(가\)|가|이)?\s*말하는\s*중|(.+?)\s+is\s+speaking|현재\s*발표자[:\s]+(.+)|Active\s*Speaker[:\s]+(.+)") {
            $cand = ($Matches[1], $Matches[2], $Matches[3], $Matches[4] | Where-Object { $_ } | Select-Object -First 1)
            if ($cand) {
              $detected = $cand.Trim()
              if ($detected.Length -ge 2 -and $detected.Length -le 40) {
                if ($participants.Add($detected)) { $dirty = $true }
              }
            }
          }
        } catch {}
      }
    }

    if ($detected -and $detected -ne $lastSpeaker) {
      $elapsed = (Get-Date) - $start
      $mm = [int][Math]::Floor($elapsed.TotalMinutes)
      $ss = $elapsed.Seconds
      $timelineLines.Add(("[{0:D2}:{1:D2}] {2} 발언" -f $mm, $ss, $detected))
      $lastSpeaker = $detected
      $dirty = $true
    }

    if ($dirty) { Write-Snapshot }
  } catch {}
  Start-Sleep -Milliseconds 1500
}
