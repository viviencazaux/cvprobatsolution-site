# AEROCLIM – Gestion des congés

Application web de gestion des congés de l'entreprise AEROCLIM.

## Fonctionnalités

**Accès à l'application**
- Connexion avec l'identifiant (`prenom.nom`) ou l'adresse e-mail
- **Première connexion** : le salarié saisit son adresse e-mail (celle enregistrée par l'administration), reçoit
  un e-mail de confirmation et crée son mot de passe via le lien (valable 48 h, usage unique)
- **Mot de passe oublié** : lien de réinitialisation envoyé par e-mail (valable 1 h, usage unique)
- Les administrateurs peuvent envoyer le lien de première connexion à un salarié ou à tous les salariés jamais
  connectés en un clic (onglet Salariés)
- Ces fonctions nécessitent l'envoi d'e-mails configuré (onglet Paramètres). En ligne, renseignez aussi
  l'adresse de l'application dans les Paramètres : les liens envoyés par e-mail l'utilisent.

**Pour chaque salarié**
- Tableau de bord : compteur des congés payés pris, à venir et en attente, et des autres absences, par année
- Demande d'absence : congés payés, arrêt maladie, événement familial, congé sans solde, absence exceptionnelle, avec gestion des demi-journées
- Calcul automatique : congés payés en jours ouvrables (lundi → samedi, règle de la caisse du BTP), autres absences en jours ouvrés, hors jours fériés français
- Suivi et annulation de ses demandes
- Planning partagé de l'équipe (les collègues voient « Absent », sans le motif)
- Choix des valideurs à chaque demande : valideur prioritaire (l'administrateur principal par défaut) et second valideur
  (le second administrateur par défaut)
- Notifications dans l'application **et par e-mail** à l'adresse enregistrée dans l'application : les deux valideurs
  reçoivent la demande, le salarié reçoit une confirmation d'envoi puis la décision ; l'autre valideur est prévenu
  quand la demande a été traitée

**Pour les administrateurs** (l'administrateur principal, le second administrateur)
- Validation ou refus des demandes (motif obligatoire en cas de refus), avec la liste des collègues déjà absents
- Un administrateur ne peut pas valider sa propre demande : c'est l'autre administrateur qui le fait
- Saisie directe d'une absence (ex. arrêt maladie), annulation d'une absence acceptée
- Gestion des salariés : ajout, modification, désactivation, rôle, date d'entrée, compteurs de l'année
- Adresses e-mail visibles et saisissables directement dans la liste des salariés, avec le nombre de salariés
  sans adresse et un filtre pour les retrouver
- Réinitialisation des mots de passe
- Export CSV (ouvrable dans Excel) de toutes les absences d'une année

**Paramètres** (onglet réservé aux administrateurs)
- Boîte e-mail qui envoie les notifications (OVH, Gmail…), avec test d'envoi et message d'erreur explicite
- Valideurs proposés par défaut dans « Nouvelle demande », et adresse e-mail de chaque administrateur
- Adresse de l'application, ajoutée en lien dans les e-mails

**Saisie de paie** (onglet « Paie », réservé aux administrateurs)
- Chaque fin de mois, saisie par salarié des éléments variables : paniers repas, absences (congés payés,
  maladie, événement familial, sans solde, absence exceptionnelle), heures supplémentaires à 25 % et 50 %, primes
  (montant et motif), grands déplacements, indemnités de trajet, acompte, observations
- Absences et paniers repas préremplis depuis les congés acceptés (repas = jours ouvrés du mois − jours ouvrés d'absence),
  modifiables ; un ⚠ signale une saisie qui ne correspond plus aux congés acceptés
- « Clôturer le mois » fige la saisie et prévient l'autre administrateur ; le mois peut être rouvert pour correction
- Export Excel (.xlsx) mis en forme aux couleurs AEROCLIM, avec totaux, prêt à envoyer au cabinet de paie

## Règles de calcul

- **Congés payés** : AEROCLIM relève de la caisse des congés payés du BTP (CIBTP), qui calcule les droits et
  verse les congés payés. L'application **ne calcule aucun solde** : elle compte les jours posés (pris, à venir,
  en attente), en **jours ouvrables** (lundi → samedi, hors dimanches et jours fériés) comme la caisse.
  Le mode de décompte se change dans l'onglet Paramètres (jours ouvrés possibles).
- **Autres absences** : comptées en jours ouvrés (lundi → vendredi, hors jours fériés).
- **RTT** : désactivés (pas d'accord RTT dans l'entreprise). Ils peuvent être réactivés dans l'onglet Paramètres,
  comme les autres types d'absence.
- Les compteurs d'une année regroupent les absences qui commencent dans cette année.

## Envoi des e-mails

Les e-mails partent vers l'adresse renseignée pour chaque personne (liste des salariés ou page « Mon profil »).
Pour activer l'envoi, un administrateur ouvre l'onglet **Paramètres** (réservé aux administrateurs), choisit le
fournisseur (OVH, Gmail…), saisit l'adresse et le mot de passe de la boîte qui enverra les notifications,
enregistre puis clique sur « Envoyer un e-mail de test ». En cas d'échec, la cause est indiquée (mot de passe
refusé, serveur injoignable…). Il est aussi possible d'utiliser un fichier `.env` (voir `.env.example`).

## Lancer en local

**Sous Windows, le plus simple :** installer Node.js (version LTS, https://nodejs.org), puis double-cliquer sur
`demarrer-windows.bat`. Le navigateur s'ouvre sur l'application.

**Ou en ligne de commande :**

Prérequis : Node.js 22.5 ou plus récent.

```bash
cd aeroclim-conges
npm install
npm start
```

Ouvrez ensuite http://localhost:3000.

Au premier démarrage, les 40 comptes sont créés et leurs **mots de passe provisoires** sont écrits dans
`data/identifiants-initiaux.csv`. Ce fichier est à transmettre aux salariés, puis à **supprimer**. Chacun doit
choisir son propre mot de passe à sa première connexion.

Tests automatiques : `npm test`

### Outils de secours

Sous Windows, `creer-admin-windows.bat` crée un compte administrateur avec le mot de passe de votre choix.

```bash
node src/cli.js create-admin Prenom NOM            # crée un administrateur (mot de passe demandé)
node src/cli.js list                              # liste des comptes
node src/cli.js reset-password l'administrateur principal  # nouveau mot de passe provisoire
```

## Logo

Le logo officiel est `public/img/logo.png` (utilisé dans l'application et dans l'export Excel de paie). Pour le changer,
remplacez simplement ce fichier.

## Mise en ligne sur un VPS OVH

Prérequis : un VPS (Ubuntu 22.04/24.04 ou Debian 12), un accès SSH, et un enregistrement DNS
`A` `conges.aeroclim.fr` → adresse IP du VPS (ne pas toucher aux enregistrements MX du domaine).

1. **Installer Docker et Caddy** (Caddy fournit le HTTPS avec un certificat Let's Encrypt automatique) :
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo apt install -y caddy sqlite3
   ```
2. **Copier l'application** sur le serveur (contenu de l'archive dans `/opt/aeroclim-conges`), puis :
   ```bash
   cd /opt/aeroclim-conges
   cp .env.example .env
   nano .env            # APP_URL=https://conges.aeroclim.fr et COOKIE_SECURE=true
   mkdir -p data
   sudo chown -R 1000:1000 data   # l'application tourne avec l'utilisateur 1000 dans le conteneur
   docker compose up -d --build
   docker compose logs  # doit afficher « AEROCLIM Congés démarré »
   ```
   Les paramètres d'envoi des e-mails se règlent ensuite dans l'application (onglet Paramètres).
3. **HTTPS** : fichier `/etc/caddy/Caddyfile` :
   ```
   conges.aeroclim.fr {
       reverse_proxy 127.0.0.1:3000
   }
   ```
   puis `sudo systemctl reload caddy`. Ouvrir https://conges.aeroclim.fr.
4. **Dans l'application** (compte administrateur) : onglet Paramètres → adresse de l'application
   `https://conges.aeroclim.fr` (indispensable pour les liens « Première connexion » et « Mot de passe oublié »).

### Reprendre les données d'un test local (facultatif)

Arrêter l'application sur le PC (fermer la fenêtre), puis copier **tous** les fichiers `data/conges.db*` du PC
dans `/opt/aeroclim-conges/data/` sur le serveur, **avant** le premier `docker compose up`, puis refaire
`sudo chown -R 1000:1000 data`. Ces fichiers contiennent les comptes et le mot de passe de la boîte d'envoi :
les transmettre de façon sécurisée (pas par un lien public). Ne pas copier `identifiants-initiaux.csv`.

### Mettre à jour l'application

Remplacer les fichiers de `/opt/aeroclim-conges` par ceux de la nouvelle version **sans toucher au dossier
`data/` ni au fichier `.env`**, puis `docker compose up -d --build`. La base est mise à jour automatiquement.

### Sauvegardes

Toutes les données sont dans `data/conges.db`. Sauvegarde quotidienne à 2 h (crontab de l'utilisateur root) :
```
0 2 * * * sqlite3 /opt/aeroclim-conges/data/conges.db ".backup /root/sauvegardes/conges-$(date +\%u).db"
```
(créer d'abord le dossier `/root/sauvegardes` ; garde les 7 derniers jours). Copier régulièrement ces sauvegardes
hors du serveur.

## Structure

```
server.js          démarrage du serveur
src/app.js         API (authentification, demandes, administration)
src/balances.js    types d'absence, réglages et compteurs de jours posés
src/payroll.js     saisie mensuelle de paie et export Excel
src/calendar.js    jours ouvrés / ouvrables et jours fériés
src/db.js          base de données SQLite
src/seed.js        liste initiale des salariés
public/            interface web (HTML, CSS, JavaScript)
test/              tests automatiques
```
