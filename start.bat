@echo off
chcp 65001 >nul
echo ========================================
echo   TingEar (TingBan) - dev mode launcher
echo ========================================
echo.

cd /d "%~dp0"

echo [1] Checking dependencies...
if not exist "node_modules" (
    echo node_modules not found, installing...
    call npm install
    if errorlevel 1 (
        echo Install failed. Exiting in 8 seconds.
        timeout /t 8 /nobreak >nul
        exit /b 1
    )
)

echo [2] Starting Electron dev server...
echo    npm run dev
echo.
echo ========================================
echo   Tips:
echo   - Close window = minimize to tray (not quit)
echo   - Right-click tray icon to exit
echo   - Floating ball at bottom-right
echo   - Settings: https://dashscope.console.aliyun.com
echo ========================================
echo.

npm run dev
