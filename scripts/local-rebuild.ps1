[CmdletBinding()]
param(
  [switch]$BuildOnly,
  [switch]$InstallBuilt,
  [switch]$NoOpen,
  [switch]$Help
)

$ErrorActionPreference = "Stop"

if ($Help) {
  @"
Usage: .\scripts\local-rebuild.ps1 [-BuildOnly | -InstallBuilt] [-NoOpen]

  (default)       Build Windows NSIS installer, install after verifying T3.exe is closed, clean release\, launch T3.exe
  -BuildOnly      Build release\T3-Code-<ver>-x64.exe while T3 stays open
  -InstallBuilt   Install the pre-built release\T3-Code-*.exe after closing T3, clean release\, then launch T3.exe
  -NoOpen         Skip launching T3.exe after install
"@ | Write-Host
  exit 0
}

if ($BuildOnly -and $InstallBuilt) {
  [Console]::Error.WriteLine("ERROR: Cannot combine -BuildOnly and -InstallBuilt.")
  exit 1
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ReleaseDir = Join-Path $RepoRoot "release"
$InstallDir = Join-Path $env:LOCALAPPDATA "Programs\t3code"
$InstallExe = Join-Path $InstallDir "T3.exe"
$ResourceMonitorExe = Join-Path $RepoRoot "native\resource-monitor\target\x86_64-pc-windows-msvc\release\t3-resource-monitor.exe"

function Test-T3Running {
  $procs = Get-Process -Name "T3", "T3 Code*" -ErrorAction SilentlyContinue
  if ($null -ne $procs -and @($procs).Count -gt 0) {
    return $true
  }
  $prefix = ($InstallDir.TrimEnd('\') + '\').ToLowerInvariant()
  $dirProcs = Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.ToLowerInvariant().StartsWith($prefix) }
  return ($null -ne $dirProcs -and @($dirProcs).Count -gt 0)
}

function Assert-T3NotRunning {
  if (Test-T3Running) {
    [Console]::Error.WriteLine("ERROR: T3 desktop app is currently running. Close T3 first (Alt+F4 or tray Quit) so active turns and the database are never disrupted.")
    exit 1
  }
}

function Add-ToolPaths {
  $candidates = @(
    (Join-Path $RepoRoot "node_modules\.bin"),
    "C:\Program Files\nodejs",
    (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages\pnpm.pnpm_Microsoft.Winget.Source_8wekyb3d8bbwe"),
    (Join-Path $env:LOCALAPPDATA "Programs\Python\Python313"),
    (Join-Path $env:LOCALAPPDATA "Programs\Python\Python313\Scripts")
  )
  foreach ($dir in $candidates) {
    if ((Test-Path $dir) -and -not (($env:PATH -split ';') -contains $dir)) {
      $env:PATH = "$dir;$env:PATH"
    }
  }
}

function Get-StableBuildVersion {
  $tags = & git -C $RepoRoot tag --merged HEAD --sort=-v:refname 2>$null
  foreach ($tag in $tags) {
    if ($tag -match '^v(\d+\.\d+\.\d+)$') {
      return $Matches[1]
    }
  }
  return $null
}

if (-not $BuildOnly) {
  Assert-T3NotRunning
}

$BuiltInstaller = $null

if (-not $InstallBuilt) {
  Add-ToolPaths
  Push-Location $RepoRoot
  try {
    $buildVersion = Get-StableBuildVersion
    $argsList = @("scripts/build-desktop-artifact.ts", "--platform", "win", "--target", "nsis", "--arch", "x64")
    if ($buildVersion) {
      Write-Host "==> Resolved stable base version: $buildVersion"
      $argsList += @("--build-version", $buildVersion)
    }

    # Skip native compile-cache generation to match upstream's 71-file packaged payload limit (80 max).
    $env:T3CODE_DESKTOP_UNTRUSTED_BUNDLE = "true"
    if (Test-Path $ResourceMonitorExe) {
      $env:T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR = "1"
      Write-Host "==> Reusing staged t3-resource-monitor.exe"
    }

    Write-Host "==> Building Windows x64 NSIS installer..."
    & node @argsList
    if ($LASTEXITCODE -ne 0) {
      throw "Windows desktop artifact build failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }

  $BuiltInstaller = Get-ChildItem -Path $ReleaseDir -Filter "T3-Code-*-x64.exe" -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if (-not $BuiltInstaller) {
    [Console]::Error.WriteLine("ERROR: Could not locate built T3-Code-*-x64.exe under $ReleaseDir")
    exit 1
  }

  if ($BuildOnly) {
    Write-Host "==> Build-only complete: $($BuiltInstaller.FullName)"
    Write-Host "==> When ready to swap: close T3, then run .\scripts\local-rebuild.ps1 -InstallBuilt"
    exit 0
  }
} else {
  if (Test-Path $ReleaseDir) {
    $BuiltInstaller = Get-ChildItem -Path $ReleaseDir -Filter "T3-Code-*-x64.exe" -File -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending |
      Select-Object -First 1
  }
  if (-not $BuiltInstaller) {
    [Console]::Error.WriteLine("ERROR: No pre-built T3-Code-*-x64.exe found under $ReleaseDir. Run -BuildOnly first.")
    exit 1
  }
}

# Re-verify immediately before launching the installer (closes the build-window race).
Assert-T3NotRunning

Write-Host "==> Installing $($BuiltInstaller.Name) silently (aborting if T3 starts)..."
$proc = Start-Process -FilePath $BuiltInstaller.FullName -ArgumentList "/S", "--abort-if-running" -Wait -PassThru
if ($proc.ExitCode -eq 32) {
  [Console]::Error.WriteLine("ERROR: Installer aborted because T3 was running (exit code 32). Close T3 first and re-run -InstallBuilt.")
  exit 32
}
if ($proc.ExitCode -ne 0) {
  [Console]::Error.WriteLine("ERROR: Silent installer exited with code $($proc.ExitCode)")
  exit $proc.ExitCode
}

if (Test-Path $ReleaseDir) {
  Remove-Item -Path $ReleaseDir -Recurse -Force
}

if (-not $NoOpen) {
  if (Test-Path $InstallExe) {
    Write-Host "==> Launching $InstallExe..."
    Start-Process -FilePath $InstallExe
  } else {
    Write-Warning "Install completed, but $InstallExe was not found to launch."
  }
} else {
  Write-Host "==> Done! Launch T3 from Start Menu or taskbar (-NoOpen set)."
}
