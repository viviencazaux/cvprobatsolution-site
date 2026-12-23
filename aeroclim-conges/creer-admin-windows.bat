@echo off
title AEROCLIM - Creer un compte administrateur
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto sans_node
node outils\preparer.js
if errorlevel 1 goto fin
node --no-warnings src\cli.js create-admin

:fin
echo.
pause
exit /b

:sans_node
echo.
echo  Node.js n'est pas installe sur cet ordinateur.
echo  Sur la page qui s'ouvre, telechargez la version LTS et installez-la.
echo  Relancez ensuite ce fichier.
start "" https://nodejs.org/fr/download
goto fin
