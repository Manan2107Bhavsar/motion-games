@echo off
title Motion Games server
cd /d "%~dp0"

where python >nul 2>nul
if %errorlevel%==0 (
    python serve.py %*
    goto end
)
where py >nul 2>nul
if %errorlevel%==0 (
    py serve.py %*
    goto end
)
echo Python was not found. Install Python 3 from https://www.python.org/ and tick "Add to PATH".

:end
if errorlevel 1 pause
