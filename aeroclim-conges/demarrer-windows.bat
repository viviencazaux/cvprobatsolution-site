@echo off
chcp 65001 >nul
title AEROCLIM - Gestion des conges
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js n'est pas installe. Telechargez la version LTS sur https://nodejs.org puis relancez ce fichier.
  start https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installation des composants, patientez...
  call npm install --omit=dev
)
echo.
echo L'application va s'ouvrir dans votre navigateur : http://localhost:3000
echo Les identifiants provisoires sont dans le dossier data\identifiants-initiaux.csv
echo Base de donnees utilisee : %~dp0data\conges.db
echo Laissez cette fenetre ouverte pendant l'utilisation. Fermez-la pour arreter l'application.
echo.
start "" http://localhost:3000
call npm start
pause
