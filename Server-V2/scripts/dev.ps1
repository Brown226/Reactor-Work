# Reactor 开发态一键启动：后端 air 热重载 + 前端 Vite HMR，对外只有 http://127.0.0.1:5173。
#
# 用法（在仓库根或任意目录）：
#   powershell -ExecutionPolicy Bypass -File Server-V2\scripts\dev.ps1
#
# 为什么只有一个地址：PUBLIC_URL 设成 5173，后端 issuer 就是 5173；Vite 再把
# /api /oauth /v1 /mcp /v2 全代理到后端 8083。浏览器、管理台、客户端看到的
# 都是同一个 5173，不会再出现「填哪个地址」的问题。
#
# 依赖的常驻服务只有 db(5432) 和 rustfs(9000)，compose 里已经跑着。
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot          # Server-V2
$repo = Split-Path -Parent $root                   # 仓库根
$web  = Join-Path $root 'web'
$backend = Join-Path $root 'backend'

# 1) 加载 .env.local（bash 风格 export KEY='value'），转成当前进程的环境变量。
$envFile = Join-Path $root '.env.local'
if (-not (Test-Path $envFile)) { throw "缺少 $envFile" }
foreach ($line in Get-Content $envFile -Encoding UTF8) {
    if ($line -match "^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$") {
        $name = $Matches[1]
        $value = $Matches[2].Trim()
        if ($value -match "^'(.*)'$" -or $value -match '^"(.*)"$') { $value = $Matches[1] }
        Set-Item -Path "Env:$name" -Value $value
    }
}

# 2) 定位 node（PATH 上可能没有，取 harness 自带的运行时）。
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
    $candidate = 'C:\Users\tiankd\AppData\Local\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
    if (Test-Path $candidate) { $node = $candidate } else { throw '找不到 node' }
}
$env:PATH = (Split-Path $node) + ';' + $env:PATH

# 3) 定位 air（go install 装到 GOPATH/bin）。
$air = (Get-Command air -ErrorAction SilentlyContinue).Source
if (-not $air) {
    $gobin = & go env GOPATH
    $air = Join-Path $gobin 'bin\air.exe'
    if (-not (Test-Path $air)) { throw '找不到 air，先跑：go install github.com/air-verse/air@latest' }
}

# 4) 前置检查：db 与 rustfs 必须是通的，否则后端起来也会报错，浪费时间。
try {
    docker exec reactor-dev-db pg_isready -U monkeyai -d monkeyai | Out-Null
} catch {
    throw 'reactor-dev-db 未就绪，先执行：docker compose -f Server-V2\docker-compose.dev.yml up -d db rustfs'
}

# 5) Web 兼容接口（/auth/login 等）默认关闭，桌面端「使用账号密码登录」会 404「接口未启用」。
#    本地开发一律打开；线上是否开放由部署方按 webAccess 策略决定。
$env:REACTOR_WEB_COMPAT_ENABLED = 'true'

# 6) 起后端热重载（8083）与前端 HMR（5173）。
Write-Host '后端热重载 -> http://127.0.0.1:8083  (air, 改 .go 自动重编译)' -ForegroundColor Cyan
Write-Host '前端 HMR    -> http://127.0.0.1:5173  (Vite, 改 .tsx 立即生效)' -ForegroundColor Cyan
Write-Host '开发入口只有一个：http://127.0.0.1:5173' -ForegroundColor Green

$airProc = Start-Process -FilePath $air -WorkingDirectory $backend -PassThru -NoNewWindow
$viteProc = Start-Process -FilePath $node `
    -ArgumentList 'node_modules\vite\bin\vite.js', '--host', '127.0.0.1', '--port', '5173', '--strictPort' `
    -WorkingDirectory $web -PassThru -NoNewWindow

Write-Host "air pid=$($airProc.Id)  vite pid=$($viteProc.Id)；Ctrl+C 结束两个进程。" -ForegroundColor DarkGray
try {
    Wait-Process -Id $viteProc.Id
} finally {
    foreach ($p in @($airProc, $viteProc)) {
        if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
    }
}
