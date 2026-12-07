@echo off
setlocal
rem G1: an installed Unimux runs the CLI with its own Electron binary in Node mode, so Node.js
rem is not needed (bin is INSTALL\resources\app.asar.unpacked\bin). A dev checkout uses node.
rem No parenthesised block around the arguments: one with a closing bracket would end it.
set "UNIMUX_EXE=%~dp0..\..\..\Unimux.exe"
if not exist "%UNIMUX_EXE%" goto node
set ELECTRON_RUN_AS_NODE=1
"%UNIMUX_EXE%" "%~dp0unimux.js" %*
exit /b %ERRORLEVEL%
:node
node "%~dp0unimux.js" %*
exit /b %ERRORLEVEL%
