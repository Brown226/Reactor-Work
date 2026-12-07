$ErrorActionPreference = "Stop"

# Reactor 独立资源包安装脚本（无需 Node，无需管理员）。
# 把同目录的 Reactor-Resources-*.zip 解压到当前用户的资源目录，
# 供 Reactor 主程序读取 Office / 文档 / DWG / 知识库等大资产。

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$zip = Get-ChildItem -Path $root -Filter "Reactor-Resources-*.zip" |
  Sort-Object Name -Descending |
  Select-Object -First 1
if (-not $zip) {
  throw "同目录下找不到 Reactor-Resources-*.zip"
}

if (Get-Process -Name Reactor -ErrorAction SilentlyContinue) {
  throw "检测到 Reactor 正在运行，请先完全退出应用再安装资源包"
}

$target = Join-Path $env:LOCALAPPDATA "Reactor\resources\current"
$staging = "$target.installing"

Write-Host "资源包: $($zip.FullName)"
Write-Host "安装到: $target"

if (Test-Path -LiteralPath $staging) {
  Remove-Item -LiteralPath $staging -Recurse -Force
}
New-Item -ItemType Directory -Path $staging -Force | Out-Null

Expand-Archive -LiteralPath $zip.FullName -DestinationPath $staging -Force
if (-not (Test-Path -LiteralPath (Join-Path $staging "manifest.json"))) {
  throw "资源包内容不完整：缺少 manifest.json"
}

if (Test-Path -LiteralPath $target) {
  Remove-Item -LiteralPath $target -Recurse -Force
}
New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
Move-Item -LiteralPath $staging -Destination $target

Write-Host "完成。资源包已安装到 $target" -ForegroundColor Green
