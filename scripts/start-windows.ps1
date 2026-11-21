$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$AppDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$AppUrl = 'http://127.0.0.1:8787/'

function Fail($Message) {
  Write-Host "启动失败：$Message" -ForegroundColor Red
  Write-Host '请查看 data\server-error.log。按任意键关闭窗口。'
  exit 1
}

$sha = [System.Security.Cryptography.SHA256]::Create()
$hashBytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($AppDir))
$RootHash = -join ($hashBytes | ForEach-Object { $_.ToString('x2') })

function Get-WorkbenchInfo {
  try {
    $raw = & curl.exe --noproxy '*' --max-time 2 -fsS "${AppUrl}api/app-info" 2>$null
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($raw)) { return $null }
    return ($raw | ConvertFrom-Json)
  } catch {
    return $null
  }
}

function Test-Workbench {
  $info = Get-WorkbenchInfo
  return ($null -ne $info -and $info.app -eq 'gaojian-workbench' -and $info.rootHash -eq $RootHash)
}

function Test-PortInUse($Port) {
  try {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($conn) { return $true }
  } catch {}
  $lines = & netstat -ano -p TCP 2>$null
  foreach ($line in $lines) {
    if ($line -match "^\s*TCP\s+\S+:$Port\s+\S+\s+LISTENING\s+\d+") { return $true }
  }
  return $false
}

function Find-NodeBinary {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) { return $cmd.Source }
  $candidates = @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'),
    $(if ($env:NVM_SYMLINK) { Join-Path $env:NVM_SYMLINK 'node.exe' })
  ) | Where-Object { $_ -and (Test-Path $_) }
  foreach ($c in $candidates) { return $c }
  return $null
}

function Get-LocalProxyUrl {
  try {
    $reg = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
    if ($null -eq $reg -or $reg.ProxyEnable -ne 1 -or [string]::IsNullOrWhiteSpace($reg.ProxyServer)) { return $null }
    $server = $reg.ProxyServer.Trim()
    if ($server -match '(?:^|;)\s*(?:https=)?(?:http://)?(127\.0\.0\.1|localhost):(\d+)\s*(?:;|$)') {
      return "http://127.0.0.1:$($Matches[2])"
    }
    if ($server -match '^(?:http://)?(127\.0\.0\.1|localhost):(\d+)$') {
      return "http://127.0.0.1:$($Matches[2])"
    }
  } catch {}
  return $null
}

if (Test-Workbench) {
  Write-Host '当前文件夹中的稿间已经在运行，正在打开页面。'
} else {
  if (Test-PortInUse 8787) {
    Fail '8787 端口正在被其他程序或另一份稿间占用，请先关闭该程序。'
  }

  $NodeBin = Find-NodeBinary
  if (-not $NodeBin) {
    Fail '找不到 Node.js，请先安装 Node.js 18 或更新版本。'
  }

  $NodeMajorText = (& $NodeBin -p 'Number(process.versions.node.split(".")[0])' 2>$null)
  $NodeMajor = 0
  if (-not [int]::TryParse(($NodeMajorText | Select-Object -First 1), [ref]$NodeMajor)) {
    Fail '无法运行 Node.js。'
  }
  if ($NodeMajor -lt 18) {
    Fail 'Node.js 版本过低，请安装 Node.js 18 或更新版本。'
  }

  $localProxy = Get-LocalProxyUrl
  if ($localProxy) {
    if (-not $env:RING0_CODEX_PROXY -and -not $env:HTTPS_PROXY -and -not $env:https_proxy -and -not $env:ALL_PROXY -and -not $env:all_proxy) {
      $env:RING0_CODEX_PROXY = $localProxy
    }
    if (-not $env:RING0_GITSTOCK_PROXY) {
      $env:RING0_GITSTOCK_PROXY = $localProxy
    }
  }

  $DataDir = Join-Path $AppDir 'data'
  New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
  $LogFile = Join-Path $DataDir 'server.log'
  $ErrFile = Join-Path $DataDir 'server-error.log'

  try {
    $proc = Start-Process -FilePath $NodeBin -ArgumentList 'server.js' -WorkingDirectory $AppDir -WindowStyle Hidden -RedirectStandardOutput $LogFile -RedirectStandardError $ErrFile -PassThru
  } catch {
    Fail "无法启动后台进程：$($_.Exception.Message)"
  }

  $started = $false
  for ($i = 0; $i -lt 30; $i++) {
    if (Test-Workbench) { $started = $true; break }
    if ($proc.HasExited) { Fail '服务进程已退出。' }
    Start-Sleep -Milliseconds 300
  }
  if (-not $started) {
    Fail '服务未能在规定时间内启动。'
  }
  Write-Host '稿间已启动，正在打开页面。'
}

try {
  Start-Process $AppUrl | Out-Null
} catch {
  Fail '服务已启动，但无法自动打开浏览器。请手动访问 http://127.0.0.1:8787/'
}
Write-Host '服务正在后台运行，可以关闭此窗口。'
