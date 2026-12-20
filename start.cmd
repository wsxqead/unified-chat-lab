@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 가 필요합니다(22.18 이상). https://nodejs.org 에서 설치한 뒤 다시 실행하세요.
  pause
  exit /b 1
)
if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo .env 를 만들었어요. 플랫폼 앱 정보를 채우면 실제 연동이 켜집니다. 지금은 모의 이벤트만 쓸 수 있어요.
)
if not exist "node_modules" call npm install --no-audit --no-fund
start "" "http://localhost:4173"
node --env-file-if-exists=.env --disable-warning=ExperimentalWarning src/main.ts
pause
