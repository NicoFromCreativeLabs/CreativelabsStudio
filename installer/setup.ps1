<#
  CreativelabsStudio - installer steps (called by the setup wizard, or by hand).

  powershell -ExecutionPolicy Bypass -File installer\setup.ps1 -Step check
  powershell -ExecutionPolicy Bypass -File installer\setup.ps1 -Step all

  Steps: check | venv | deps | vendor | extensions | models | finish | all | tool -Tool python|git|node|vs|blender
         | modelsdir -ModelsDir <folder that already has the models>
  Every step is safe to re-run. Output is plain lines; lines starting with "##" are progress markers
  ("##PROGRESS 0.4") that the wizard turns into its bar.
#>
param(
  [string]$Step = "check",
  [string]$Tool = "",
  [string]$ModelsDir = "",
  [switch]$SkipModels
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Backend = Join-Path $Root "backend"
$Venv = Join-Path $Backend ".venv-hy21"
$VenvPy = Join-Path $Venv "Scripts\python.exe"
$Vendor = Join-Path $Backend "vendor\Hunyuan3D-2.1"
$StateFile = Join-Path $Root "installer\install-state.json"
$HunyuanRepo = "https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1.git"
$HunyuanCommit = "82920d643c0dc2f7bfd7255f45f62d386edfe60c"   # the revision our patch was made against
$MinVramMB = 7500

function Say($m) { Write-Host $m }

function Find-Python310 {
  try {
    $p = & py -3.10 -c "import sys;print(sys.executable)" 2>$null
    if ($LASTEXITCODE -eq 0 -and $p) { return $p.Trim() }
  } catch {}
  foreach ($c in @("$env:LOCALAPPDATA\Programs\Python\Python310\python.exe", "C:\Python310\python.exe", "C:\Program Files\Python310\python.exe")) {
    if (Test-Path $c) { return $c }
  }
  return $null
}

function Find-Cmd($name) {
  $c = Get-Command $name -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  return $null
}

function Find-VcVars {
  $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
  if (-not (Test-Path $vswhere)) { return $null }
  $path = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
  if (-not $path) { return $null }
  $bat = Join-Path ($path | Select-Object -First 1) "VC\Auxiliary\Build\vcvarsall.bat"
  if (Test-Path $bat) { return $bat }
  return $null
}

function Find-Cuda118 {
  $cands = @($env:CUDA_PATH_V11_8, "C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v11.8") | Where-Object { $_ }
  foreach ($c in $cands) { if (Test-Path (Join-Path $c "bin\nvcc.exe")) { return $c } }
  return $null
}

function Find-Blender {
  if ($env:BLENDER_EXE -and (Test-Path $env:BLENDER_EXE)) { return $env:BLENDER_EXE }
  $dirs = Get-ChildItem "C:\Program Files\Blender Foundation" -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
  foreach ($d in $dirs) { $e = Join-Path $d.FullName "blender.exe"; if (Test-Path $e) { return $e } }
  return $null
}

function Run-Native {
  # Runs a native command, streams its output, and fails the step on a non-zero exit code.
  param([string]$Exe, [string[]]$Arguments)
  & $Exe @Arguments 2>&1 | ForEach-Object { Say $_ }
  if ($LASTEXITCODE -ne 0) { throw "$Exe exited with code $LASTEXITCODE" }
}

# --------------------------------------------------------------------------------------------- check
function Step-Check {
  $r = [ordered]@{}
  $gpu = $null
  $smi = Find-Cmd "nvidia-smi"
  if ($smi) {
    $line = & $smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits 2>$null | Select-Object -First 1
    if ($line) {
      $p = $line -split ","
      $gpu = [ordered]@{ name = $p[0].Trim(); vram_mb = [int]$p[1].Trim(); driver = $p[2].Trim() }
    }
  }
  $r.gpu = $gpu
  $r.min_vram_mb = $MinVramMB
  $drive = (Get-Item $Root).PSDrive
  $r.disk_free_gb = [math]::Round($drive.Free / 1GB, 1)
  $r.disk_needed_gb = 45
  $r.python310 = Find-Python310
  $r.git = Find-Cmd "git"
  $r.node = Find-Cmd "node"
  $r.vs_build_tools = Find-VcVars
  $r.cuda118 = Find-Cuda118
  $r.blender = Find-Blender
  $r.winget = Find-Cmd "winget"
  $r.venv = (Test-Path $VenvPy)
  $r.vendor = (Test-Path (Join-Path $Vendor "hy3dpaint"))
  $r.installed = (Test-Path $StateFile)
  $r.root = $Root
  # models already on this PC (from this copy, another copy, or the shared folder) are not downloaded again
  $r.models = Get-ModelStatus $r.python310
  if ($r.models) {
    $have = ($r.models.models | Where-Object { $_.found } | Measure-Object -Property size_gb -Sum).Sum
    $r.disk_needed_gb = [math]::Max(15, [math]::Round(45 - $have))
  }
  $r | ConvertTo-Json -Compress -Depth 5
}

function Get-ModelStatus($py) {
  if (-not $py) { return $null }
  try {
    $json = & $py -I (Join-Path $Backend "app\model_store.py") status $Backend 2>$null
    if ($LASTEXITCODE -eq 0 -and $json) { return $json | ConvertFrom-Json }
  } catch {}
  return $null
}

# ------------------------------------------------------------------------------------------- modelsdir
function Step-ModelsDir {
  # the user points at a folder that already holds the models (an older copy of the app, a shared drive...)
  $py = Find-Python310
  if (-not $py) { throw "Python 3.10 is needed first." }
  if (-not $ModelsDir) { throw "No folder given." }
  & $py -I (Join-Path $Backend "app\model_store.py") set-dir $Backend $ModelsDir
  if ($LASTEXITCODE -ne 0) { exit 1 }
}

# ----------------------------------------------------------------------------------------------- tool
function Step-Tool {
  $winget = Find-Cmd "winget"
  if (-not $winget) { throw "winget is not available on this PC. Install the tool by hand (see the link shown in the wizard)." }
  $ids = @{
    python  = @("Python.Python.3.10")
    git     = @("Git.Git")
    node    = @("OpenJS.NodeJS.LTS")
    blender = @("BlenderFoundation.Blender")
    vs      = @("Microsoft.VisualStudio.2022.BuildTools", "--override", "--add Microsoft.VisualStudio.Workload.VCTools --includeRecommended --passive --norestart")
  }
  if (-not $ids.ContainsKey($Tool)) { throw "Unknown tool '$Tool' (python, git, node, vs, blender). CUDA 11.8 must be installed by hand." }
  $a = @("install", "--id") + $ids[$Tool] + @("-e", "--accept-package-agreements", "--accept-source-agreements")
  Say "Installing $Tool with winget (Windows may ask for permission)..."
  Run-Native $winget $a
}

# ------------------------------------------------------------------------------------------------ venv
function Step-Venv {
  $py = Find-Python310
  if (-not $py) { throw "Python 3.10 was not found. Install it first (wizard: 'Install' next to Python 3.10)." }
  if (Test-Path $VenvPy) {
    Say "Python environment already exists: $Venv"
  } else {
    Say "Creating Python environment with $py"
    Run-Native $py @("-m", "venv", $Venv)
  }
  Run-Native $VenvPy @("-m", "pip", "install", "--upgrade", "pip", "wheel", "setuptools<70")
}

# ------------------------------------------------------------------------------------------------ deps
function Step-Deps {
  if (-not (Test-Path $VenvPy)) { throw "Run the 'venv' step first." }
  Say "Installing Python packages (PyTorch CUDA 11.8 build is ~2.5 GB, this takes a while)..."
  Run-Native $VenvPy @("-m", "pip", "install", "-r", (Join-Path $Backend "requirements-hy21.txt"))
}

# ---------------------------------------------------------------------------------------------- vendor
function Step-Vendor {
  $git = Find-Cmd "git"
  if (-not $git) { throw "Git was not found. Install it first." }
  New-Item -ItemType Directory -Force -Path (Join-Path $Backend "vendor") | Out-Null
  if (-not (Test-Path (Join-Path $Vendor ".git"))) {
    Say "Cloning Tencent Hunyuan3D-2.1 (source code only, a few MB)..."
    Run-Native $git @("clone", "--filter=blob:none", $HunyuanRepo, $Vendor)
  }
  Push-Location $Vendor
  try {
    Run-Native $git @("checkout", "-q", $HunyuanCommit)
    $patch = Join-Path $Backend "patches\hunyuan3d21-8gb-windows.patch"
    # already applied? then the reverse patch applies cleanly
    & $git apply --reverse --check $patch 2>$null
    if ($LASTEXITCODE -eq 0) {
      Say "Creativelabs patches are already applied."
    } else {
      Say "Applying Creativelabs patches (8 GB GPU mode, Windows fixes, progress hooks, multi-photo texturing)..."
      Run-Native $git @("apply", "--whitespace=nowarn", $patch)
    }
    $refViews = Join-Path $Backend "patches\reference_views.py"
    if (Test-Path $refViews) { Copy-Item $refViews (Join-Path $Vendor "hy3dpaint\utils\reference_views.py") -Force }
    Copy-Item (Join-Path $Backend "patches\setup_mesh_inpaint.py") (Join-Path $Vendor "hy3dpaint\DifferentiableRenderer\setup_mesh_inpaint.py") -Force
  } finally { Pop-Location }
}

# ------------------------------------------------------------------------------------------- extensions
function Step-Extensions {
  if (-not (Test-Path $VenvPy)) { throw "Run the 'venv' step first." }
  if (-not (Test-Path (Join-Path $Vendor "hy3dpaint"))) { throw "Run the 'vendor' step first." }
  $vc = Find-VcVars
  if (-not $vc) { throw "Visual Studio Build Tools (C++ workload) were not found." }
  $cuda = Find-Cuda118
  if (-not $cuda) { throw "CUDA Toolkit 11.8 was not found. Install it from https://developer.nvidia.com/cuda-11-8-0-download-archive (custom install: only 'CUDA > Development' is needed)." }
  $bat = Join-Path $env:TEMP "creativelabsstudio-build-ext.bat"
  @"
@echo off
call "$vc" x64
if errorlevel 1 exit /b 1
set "CUDA_HOME=$cuda"
set "PATH=$cuda\bin;%PATH%"
set "DISTUTILS_USE_SDK=1"
set "TORCH_CUDA_ARCH_LIST=7.5;8.0;8.6;8.9"
echo === Building custom_rasterizer ===
cd /d "$Vendor\hy3dpaint\custom_rasterizer"
"$VenvPy" -m pip install --no-build-isolation .
if errorlevel 1 exit /b 1
echo === Building mesh_inpaint_processor ===
cd /d "$Vendor\hy3dpaint\DifferentiableRenderer"
"$VenvPy" setup_mesh_inpaint.py build_ext --inplace
if errorlevel 1 exit /b 1
"@ | Set-Content -Encoding ASCII $bat
  Say "Compiling the CUDA rasterizer (needs the C++ build tools and CUDA 11.8; a few minutes)..."
  Run-Native "cmd.exe" @("/c", $bat)
}

# ---------------------------------------------------------------------------------------------- models
function Step-Models {
  if (-not (Test-Path $VenvPy)) { throw "Run the 'venv' step first." }
  if ($SkipModels) { Say "Skipping model download (you chose to download on first use)."; return }
  Say "Checking model weights; only missing ones are downloaded (up to about 25 GB, resumable)..."
  Run-Native $VenvPy @((Join-Path $PSScriptRoot "download_models.py"), $Backend)
}

# ----------------------------------------------------------------------------------------------- finish
function Step-Finish {
  $state = [ordered]@{ installed_at = (Get-Date).ToString("s"); version = "0.3"; python = (& $VenvPy --version 2>&1 | Out-String).Trim() }
  $state | ConvertTo-Json | Set-Content -Encoding UTF8 $StateFile
  # Desktop shortcut that starts the app
  try {
    $ws = New-Object -ComObject WScript.Shell
    $lnk = $ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath("Desktop")) "CreativelabsStudio.lnk"))
    $lnk.TargetPath = Join-Path $Root "CreativelabsStudio.bat"
    $lnk.WorkingDirectory = $Root
    $lnk.WindowStyle = 7
    $lnk.Description = "CreativelabsStudio - image to 3D, CreativeLabsGTO"
    $lnk.Save()
    Say "Desktop shortcut created."
  } catch { Say "Could not create the desktop shortcut: $_" }
  Say "Done."
}

try {
  switch ($Step) {
    "check"      { Step-Check }
    "modelsdir"  { Step-ModelsDir }
    "tool"       { Step-Tool }
    "venv"       { Step-Venv }
    "deps"       { Step-Deps }
    "vendor"     { Step-Vendor }
    "extensions" { Step-Extensions }
    "models"     { Step-Models }
    "finish"     { Step-Finish }
    "all" {
      $order = @("venv", "deps", "vendor", "extensions", "models", "finish")
      for ($i = 0; $i -lt $order.Count; $i++) {
        Say ("== {0} ({1}/{2})" -f $order[$i], ($i + 1), $order.Count)
        & $PSCommandPath -Step $order[$i] @(if ($SkipModels) { "-SkipModels" })
        if ($LASTEXITCODE -ne 0) { throw "Step $($order[$i]) failed" }
      }
    }
    default { throw "Unknown step '$Step'" }
  }
  exit 0
} catch {
  Write-Host "ERROR: $($_.Exception.Message)"
  exit 1
}
