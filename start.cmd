@echo off
rem Opens the simulator in its own Chrome window with sound allowed from the start.
set "C=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%C%" set "C=%LocalAppData%\Google\Chrome\Application\chrome.exe"
set "R=%~dp0"
set "U=%R:\=/%"
rem Operation log: Chrome writes the page log to log\enginesim.log. The last 5 runs are kept.
if not exist "%R%log" mkdir "%R%log"
if exist "%R%log\enginesim.3.log" move /y "%R%log\enginesim.3.log" "%R%log\enginesim.4.log" >nul 2>nul
if exist "%R%log\enginesim.2.log" move /y "%R%log\enginesim.2.log" "%R%log\enginesim.3.log" >nul 2>nul
if exist "%R%log\enginesim.1.log" move /y "%R%log\enginesim.1.log" "%R%log\enginesim.2.log" >nul 2>nul
if exist "%R%log\enginesim.log" move /y "%R%log\enginesim.log" "%R%log\enginesim.1.log" >nul 2>nul
start "" "%C%" --app="file:///%U%index.html" --user-data-dir="%R%.chrome" --autoplay-policy=no-user-gesture-required --no-first-run --no-default-browser-check --disable-component-update --disk-cache-size=1 --enable-logging --log-file="%R%log\enginesim.log"
