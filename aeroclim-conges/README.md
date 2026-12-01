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
- Tableau de bord des soldes : congés payés à prendre, CP en cours d'acquisition, RTT
- Demande d'absence : congés payés, RTT, arrêt maladie, événement familial, congé sans solde, absence exceptionnelle, avec gestion des demi-journées
- Calcul automatique en jours ouvrés (hors week-ends et jours fériés français), avertissement en cas de solde insuffisant
- Suivi et annulation de ses demandes
- Planning partagé de l'équipe (les collègues voient « Absent », sans le motif)
- Choix des valideurs à chaque demande : valideur prioritaire (Elodie Cordonnier par défaut) et second valideur
  (Marco Morera par défaut)
- Notifications dans l'application **et par e-mail** à l'adresse enregistrée dans l'application : les deux valideurs
  reçoivent la demande, le salarié reçoit une confirmation d'envoi puis la décision ; l'autre valideur est prévenu
  quand la demande a été traitée

**Pour les administrateurs** (Elodie Cordonnier, Marco Morera)
- Validation ou refus des demandes (motif obligatoire en cas de refus), avec le solde du salarié et la liste des collègues déjà absents
- Un administrateur ne peut pas valider sa propre demande : c'est l'autre administrateur qui le fait
- Saisie directe d'une absence (ex. arrêt maladie), annulation d'une absence acceptée
- Gestion des salariés : ajout, modification, désactivation, rôle, date d'entrée, droits CP/RTT
- Adresses e-mail visibles et saisissables directement dans la liste des salariés, avec le nombre de salariés
  sans adresse et un filtre pour les retrouver
- Réinitialisation des mots de passe
- Corrections de solde (reprise des soldes existants, report, erreur)
- Export CSV (ouvrable dans Excel) de toutes les absences d'une année

**Paramètres** (onglet réservé aux administrateurs)
- Boîte e-mail qui envoie les notifications (OVH, Gmail…), avec test d'envoi et message d'erreur explicite
- Valideurs proposés par défaut dans « Nouvelle demande », et adresse e-mail de chaque administrateur
- Adresse de l'application, ajoutée en lien dans les e-mails

**Saisie de paie** (onglet « Paie », réservé aux administrateurs)
- Chaque fin de mois, saisie par salarié des éléments variables : paniers repas, absences (congés payés, RTT,
  maladie, événement familial, sans solde, absence exceptionnelle), heures supplémentaires à 25 % et 50 %, primes
  (montant et motif), grands déplacements, indemnités de trajet, acompte, observations
- Absences et paniers repas préremplis depuis les congés acceptés (repas = jours ouvrés du mois − absences),
  modifiables ; un ⚠ signale une saisie qui ne correspond plus aux congés acceptés
- « Clôturer le mois » fige la saisie et prévient l'autre administrateur ; le mois peut être rouvert pour correction
- Export Excel (.xlsx) mis en forme aux couleurs AEROCLIM, avec totaux, prêt à envoyer au cabinet de paie

## Règles de calcul

- **Congés payés** : 25 jours ouvrés par an (modifiable par salarié), acquis à raison de 2,08 j par mois travaillé sur la période de référence du 1er juin au 31 mai. Les jours acquis sur une période se prennent du 1er juin suivant au 31 mai de l'année d'après. La pose par anticipation est possible (avertissement affiché à l'admin).
- **RTT** : nombre de jours par an défini pour chaque salarié (0 par défaut), à utiliser dans l'année civile.
- **Mise en service** : sans date d'entrée renseignée, le salarié est considéré comme présent sur toute la période. **Pensez à saisir les soldes actuels de chacun** (fiche salarié → « Corriger un solde ») pour partir des bons chiffres.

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
node src/cli.js reset-password elodie.cordonnier  # nouveau mot de passe provisoire
```

## Logo

Le logo officiel est `public/img/logo.png` (utilisé dans l'application et dans l'export Excel de paie). Pour le changer,
remplacez simplement ce fichier.

## Mise en ligne sur un VPS OVH

1. Commander un VPS OVHcloud (Ubuntu ou Debian) et un nom de domaine, par exemple `conges.aeroclim.fr`.
2. Dans la zone DNS du domaine, faire pointer un enregistrement `A` vers l'adresse IP du VPS.
3. Sur le VPS, installer Docker, copier le dossier `aeroclim-conges`, puis :
   ```bash
   cp .env.example .env    # puis remplir APP_URL et les paramètres SMTP
   docker compose up -d --build
   ```
4. Mettre un reverse proxy HTTPS devant l'application, par exemple Caddy (certificat Let's Encrypt automatique).
   Fichier `/etc/caddy/Caddyfile` :
   ```
   conges.aeroclim.fr {
       reverse_proxy 127.0.0.1:3000
   }
   ```
5. **Sauvegardes** : toutes les données sont dans le dossier `data/` (fichier `conges.db`). Sauvegardez-le régulièrement
   (par exemple chaque nuit avec `sqlite3 data/conges.db ".backup sauvegarde.db"`).

## Structure

```
server.js          démarrage du serveur
src/app.js         API (authentification, demandes, administration)
src/balances.js    calcul des soldes et types d'absence
src/payroll.js     saisie mensuelle de paie et export Excel
src/calendar.js    jours ouvrés et jours fériés
src/db.js          base de données SQLite
src/seed.js        liste initiale des salariés
public/            interface web (HTML, CSS, JavaScript)
test/              tests automatiques
```
