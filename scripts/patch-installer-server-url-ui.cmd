@echo off
chcp 65001 >nul
setlocal
title Reactor 安装包 · 服务器地址注入

set "NODE_EXE="
for %%I in (node.exe) do if not defined NODE_EXE set "NODE_EXE=%%~$PATH:I"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE for /d %%D in ("%LOCALAPPDATA%\Programs\node-v*") do if exist "%%~fD\node.exe" set "NODE_EXE=%%~fD\node.exe"

if not defined NODE_EXE (
  echo [错误] 没找到 node.exe（需要 Node 18+）。请先安装 Node，或把 node 加进 PATH 后再试。
  pause
  exit /b 1
)

echo 正在打开「Reactor 安装包 · 服务器地址注入」界面……
"%NODE_EXE%" "%~dp0patch-installer-server-url-ui.mjs" %*
if errorlevel 1 pause
