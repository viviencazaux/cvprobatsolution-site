@echo off
chcp 65001 >nul
title AEROCLIM - Creer un compte administrateur
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js n'est pas installe. Telechargez la version LTS sur https://nodejs.org puis relancez ce fichier.
  pause
  exit /b 1
)
if not exist node_modules call npm install --omit=dev
echo Creation d'un compte administrateur (tous les droits).
echo.
set /p PRENOM=Prenom : 
set /p NOM=Nom : 
echo.
echo Choisissez le mot de passe (au moins 8 caracteres, une lettre et un chiffre).
node --no-warnings=ExperimentalWarning src\cli.js create-admin "%PRENOM%" "%NOM%"
echo.
echo Base de donnees utilisee : %~dp0data\conges.db
echo Comptes administrateurs :
node --no-warnings=ExperimentalWarning src\cli.js admins
echo.
echo IMPORTANT : lancez l'application avec demarrer-windows.bat de CE MEME dossier.
echo.
pause
