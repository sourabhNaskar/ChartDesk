@echo off
cd /d "%~dp0"
if not exist "python\pythonw.exe" echo First double-click "Setup Python (run once).bat" && pause && exit /b 1
start "" "python\pythonw.exe" "launch\launch.py" --gui
