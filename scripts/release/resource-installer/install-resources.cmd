@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-resources.ps1"
if errorlevel 1 (
  echo.
  echo 资源包安装失败，请查看上面的错误信息。
)
pause
