@echo off
rem Starts Simple PDF STEP Viewer (local server + Edge app window) without a console window.
where pyw >nul 2>nul && (start "" pyw -3 "%~dp0launcher.py" & exit /b)
where pythonw >nul 2>nul && (start "" pythonw "%~dp0launcher.py" & exit /b)
echo Python 3 was not found. Install it from https://www.python.org/downloads/ and try again.
pause
