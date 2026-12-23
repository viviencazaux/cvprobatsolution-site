@echo off
title AEROCLIM - Gestion des conges
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto sans_node
node outils\preparer.js
if errorlevel 1 goto fin
echo.
echo  Laissez cette fenetre ouverte pendant l'utilisation. Fermez-la pour arreter l'application.
echo.
set OUVRIR_NAVIGATEUR=1
node --no-warnings server.js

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
