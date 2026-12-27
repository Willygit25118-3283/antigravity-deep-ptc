# Start a persistent headless Chrome with a local DevTools port for the Playwright UI tests.
param(
  [int]$Port = 9228,
  [string]$Profile = (Join-Path $PSScriptRoot '..\test\tmp\chrome-cdp')
)
$ErrorActionPreference = 'Stop'
$candidates = @('C:\Program Files\Google\Chrome\Application\chrome.exe', 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
$browser = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $browser) { throw 'Chrome or Edge was not found' }
$profilePath = (New-Item -ItemType Directory -Force -Path $Profile).FullName
$chromeArgs = @('--headless=new', '--disable-gpu', '--no-sandbox', '--disable-crash-reporter', '--no-first-run', '--no-default-browser-check', "--user-data-dir=$profilePath", "--remote-debugging-port=$Port", 'about:blank')
$proc = Start-Process -FilePath $browser -ArgumentList $chromeArgs -PassThru
Set-Content -LiteralPath (Join-Path $profilePath 'cdp.pid') -Value $proc.Id -Encoding ascii
$ready = $false
$version = $null
for ($i = 0; $i -lt 16 -and -not $ready; $i++) {
  Start-Sleep -Milliseconds 250
  try { $version = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2; $ready = $true } catch { }
}
if ($ready) {
  Write-Output "Headless browser ready on http://127.0.0.1:$Port (pid $($proc.Id), $($version.Browser))"
} else {
  Write-Output "Headless browser did not become ready (pid $($proc.Id)); profile: $profilePath"
}
