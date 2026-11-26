@echo off
chcp 65001 >nul
title AEROCLIM - Gestion des conges
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js nest pas installe. Telechargez la version LTS sur https://nodejs.org puis relancez ce fichier.
  start https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installation des composants, patientez...
  call npm install --omit=dev
)
echo.
echo Lapplication va souvrir dans votre navigateur : http://localhost:3000
echo Les identifiants provisoires sont dans le dossier data\identifiants-initiaux.csv
echo Laissez cette fenetre ouverte pendant lutilisation. Fermez-la pour arreter lapplication.
echo.
start "" http://localhost:3000
call npm start
pause
