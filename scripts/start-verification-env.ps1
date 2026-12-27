# Hold a headless test browser and an Antigravity instance with DevTools ports open while verification runs.
# Write test/tmp/stop-verification-env (or stop this job) to shut both down.
param([int]$ChromePort = 9228, [int]$AppPort = 9333)
$ErrorActionPreference = 'Continue'
# This shell can inherit ELECTRON_RUN_AS_NODE=1 from the agent runtime, which makes Antigravity.exe run as Node.
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$tmp = Join-Path $root 'test\tmp'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$stopFile = Join-Path $tmp 'stop-verification-env'
$statusFile = Join-Path $tmp 'verification-env.status'
Remove-Item -LiteralPath $stopFile -Force -ErrorAction SilentlyContinue
Set-Content -LiteralPath $statusFile -Value '' -Encoding ascii
function Note([string]$text) {
  $line = (Get-Date -Format 'HH:mm:ss') + ' ' + $text
  Write-Output $line
  Add-Content -LiteralPath $statusFile -Value $line -Encoding ascii
}
function WaitForCdp([int]$port, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    try { $v = Invoke-RestMethod -Uri ("http://127.0.0.1:$port/json/version") -TimeoutSec 2; if ($v) { return $v } } catch { }
    Start-Sleep -Milliseconds 400
  }
  return $null
}
$candidates = @('C:\Program Files\Google\Chrome\Application\chrome.exe', 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
$browser = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $browser) { Note 'No Chrome or Edge found'; exit 1 }
$chromeProfile = Join-Path $tmp 'chrome-env'
New-Item -ItemType Directory -Force -Path $chromeProfile | Out-Null
$chromeOut = Join-Path $tmp 'chrome-env.out.log'
$chromeErr = Join-Path $tmp 'chrome-env.err.log'
$chromeArgs = @('--headless=new', '--disable-gpu', '--no-sandbox', '--disable-crash-reporter', '--no-first-run', '--no-default-browser-check', "--user-data-dir=$chromeProfile", "--remote-debugging-port=$ChromePort", 'about:blank')
$chromeProc = Start-Process -FilePath $browser -ArgumentList $chromeArgs -PassThru -RedirectStandardOutput $chromeOut -RedirectStandardError $chromeErr
Set-Content -LiteralPath (Join-Path $tmp 'test-chrome.pid') -Value $chromeProc.Id -Encoding ascii
Note ("chrome pid " + $chromeProc.Id)
$exe = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'
if (-not (Test-Path -LiteralPath $exe)) { Note 'Antigravity.exe not found'; exit 1 }
$existing = @(Get-Process Antigravity -ErrorAction SilentlyContinue)
if ($existing.Count -gt 0) {
  Note ("closing existing Antigravity: " + $existing.Count + " processes")
  foreach ($p in $existing) { try { if ($p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() } } catch { } }
  $deadline = (Get-Date).AddSeconds(3)
  while ((Get-Process Antigravity -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 250 }
  Get-Process Antigravity -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500
}
$appOut = Join-Path $tmp 'antigravity-env.out.log'
$appErr = Join-Path $tmp 'antigravity-env.err.log'
$appProc = Start-Process -FilePath $exe -ArgumentList "--remote-debugging-port=$AppPort" -PassThru -RedirectStandardOutput $appOut -RedirectStandardError $appErr
Note ("antigravity pid " + $appProc.Id + " (ELECTRON_RUN_AS_NODE unset)")
$chromeVersion = WaitForCdp $ChromePort 10
if ($chromeVersion) { Note ("chrome cdp ready: " + $chromeVersion.Browser) } else { Note 'chrome cdp not ready' }
$appVersion = WaitForCdp $AppPort 30
if ($appVersion) { Note ("antigravity cdp ready: " + $appVersion.Browser) } else { Note 'antigravity cdp not ready' }
Note 'environment held; waiting for stop file'
while (-not (Test-Path -LiteralPath $stopFile)) { Start-Sleep -Milliseconds 500 }
Note 'stop requested'
try { Stop-Process -Id $chromeProc.Id -Force -ErrorAction SilentlyContinue } catch { }
$appProcesses = @(Get-Process Antigravity -ErrorAction SilentlyContinue)
foreach ($p in $appProcesses) { try { if ($p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() } } catch { } }
Start-Sleep -Milliseconds 1200
Get-Process Antigravity -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Note 'done'