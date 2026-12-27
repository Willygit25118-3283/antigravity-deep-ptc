# Install the built Deep PTC plugin into the user's Antigravity profile (copy + enable in config.json).
# Use when `agy plugin install` cannot replace/rename the staging directory on this machine.
param(
  [string]$Source = (Join-Path $PSScriptRoot '..\plugin'),
  [string]$PluginsDir = (Join-Path $HOME '.gemini\config\plugins')
)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $Source).Path
$manifestPath = Join-Path $source 'plugin.json'
if (-not (Test-Path -LiteralPath $manifestPath)) { throw "plugin.json not found in $source" }
$manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
if ($manifest.name -ne 'deep-ptc') { throw "unexpected plugin name: $($manifest.name)" }
New-Item -ItemType Directory -Force -Path $PluginsDir | Out-Null
$dest = Join-Path $PluginsDir 'deep-ptc'
if (Test-Path -LiteralPath $dest) {
  $existing = Join-Path $dest 'plugin.json'
  if (Test-Path -LiteralPath $existing) {
    $existingName = (Get-Content -Raw -LiteralPath $existing | ConvertFrom-Json).name
    if ($existingName -ne 'deep-ptc') { throw "refusing to replace $dest (its plugin name is '$existingName')" }
  }
  Remove-Item -LiteralPath $dest -Recurse -Force
}
Copy-Item -LiteralPath $source -Destination $dest -Recurse -Force
if (-not (Test-Path -LiteralPath (Join-Path $dest 'plugin.json'))) { throw 'copy failed' }
Write-Output "Installed plugin files to $dest"
$configPath = Join-Path (Split-Path -Parent $PluginsDir) 'config.json'
if (-not (Test-Path -LiteralPath $configPath)) {
  Write-Output "No config.json at $configPath; skipping the enable step."
  exit 0
}
$raw = [System.IO.File]::ReadAllText($configPath)
$parsed = $raw | ConvertFrom-Json
if ($parsed.PSObject.Properties['plugins'] -and $parsed.plugins.PSObject.Properties['deep-ptc']) {
  Write-Output 'config.json already has a deep-ptc entry; leaving it unchanged.'
  exit 0
}
$match = [regex]::Match($raw, '"plugins"\s*:\s*\{')
if (-not $match.Success) { throw 'Could not find the plugins object in config.json; add "deep-ptc": { "enabled": true } manually.' }
$insertAt = $match.Index + $match.Length
$entry = "`n    `"deep-ptc`": { `"enabled`": true },"
$updated = $raw.Substring(0, $insertAt) + $entry + $raw.Substring($insertAt)
$check = $updated | ConvertFrom-Json
if (-not $check.plugins.'deep-ptc') { throw 'Config verification failed; config.json was not written.' }
[System.IO.File]::WriteAllText($configPath, $updated, (New-Object System.Text.UTF8Encoding($false)))
Write-Output 'Enabled deep-ptc in config.json'
