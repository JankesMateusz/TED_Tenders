@echo off
rem Uruchamia aplikacje Tender Explorer (POC) i otwiera ja w przegladarce.
rem   uruchom.bat          zwykly tryb
rem   uruchom.bat slepy    tryb pilotazu: werdykt systemu ukryty do zapisania Twojej decyzji
rem Zatrzymanie: Ctrl+C w tym oknie. Adres/port: zmienne TENDER_HOST i TENDER_PORT (domyslnie 127.0.0.1:8000).
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
  echo Brak srodowiska .venv - najpierw zainstaluj zaleznosci ^(patrz docs\HANDOFF.md, sekcja "Jak uruchamiac"^).
  pause
  exit /b 1
)

set PYTHONPATH=src
if /i "%~1"=="slepy" (
  set TENDER_BLIND=1
  echo Tryb slepy: werdykt systemu jest ukryty do zapisania Twojej decyzji.
)
if not defined TENDER_PORT set TENDER_PORT=8000
if not defined TENDER_HOST set TENDER_HOST=127.0.0.1

echo Aplikacja: http://%TENDER_HOST%:%TENDER_PORT%   ^(zatrzymanie: Ctrl+C^)
rem Przegladarke otwieramy z kilkusekundowym opoznieniem, zeby serwer zdazyl wstac.
start "" /b cmd /c "timeout /t 3 /nobreak >nul & start "" http://%TENDER_HOST%:%TENDER_PORT%"

".venv\Scripts\python.exe" -m tender_explorer.web
if errorlevel 1 pause
