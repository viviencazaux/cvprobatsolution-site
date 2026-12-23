# AEROCLIM Congés

Application de gestion des congés et de préparation de la paie d'AEROCLIM : demandes, validation, planning partagé, éléments de paie du mois et export Excel.

- **Utiliser l'application sur un ordinateur** : [ci-dessous](#sur-un-ordinateur-windows)
- **La mettre en ligne** : [sur un VPS OVH](#mettre-en-ligne-sur-un-vps-ovh)
- **Comprendre le code** : [organisation](#organisation-du-code)

## Sur un ordinateur Windows

1. Installer Node.js, version « LTS » : https://nodejs.org/fr (une seule fois ; la version 22.13 est le minimum).
2. Double-cliquer sur `demarrer-windows.bat`. Le premier démarrage installe les composants, puis le navigateur s'ouvre sur http://localhost:3000.
3. Garder la fenêtre noire ouverte pendant l'utilisation. La fermer arrête l'application.

Au tout premier démarrage, un compte est créé pour chaque personne de `salaries.csv`. Les mots de passe provisoires sont dans `data/identifiants-initiaux.csv` : chacun change le sien à sa première connexion.

| Fichier | Rôle |
| --- | --- |
| `demarrer-windows.bat` | Démarre l'application sur ce poste |
| `creer-admin-windows.bat` | Crée un administrateur, ou lui redonne un mot de passe |
| `mettre-en-ligne-windows.bat` | Installe ou met à jour l'application sur le serveur |
| `salaries.csv` | Liste de départ : `Nom;Prénom;E-mail;Rôle;Valideur;Équipe` (absente du dépôt, car nominative) |
| `reglages.json` | Facultatif : réglages appliqués **une seule fois** au démarrage (voir `src/requested-settings.js`). Ce qui est changé ensuite dans l'application est conservé. Absent du dépôt, comme `salaries.csv` |
| `data/` | Base de données et sauvegardes : **à ne jamais supprimer** |

**Mettre à jour** : fermer la fenêtre noire, extraire la nouvelle archive dans le même dossier en remplaçant les fichiers, relancer `demarrer-windows.bat`. Le dossier `data` n'est pas dans l'archive : il est conservé, et la base est adaptée automatiquement (une copie de l'ancienne est gardée dans `data/sauvegardes`).

## Mettre en ligne sur un VPS OVH

Le guide pas à pas, avec le message à envoyer à la personne qui gère le domaine, est dans `GUIDE-MISE-EN-LIGNE.pdf`.

Il faut :

- un **VPS** sous Ubuntu 24.04 ou 26.04 (la plus petite offre suffit pour 40 personnes) ;
- le droit d'ajouter **un enregistrement DNS** au domaine, ou la personne qui le gère.

### Depuis Windows (conseillé)

Double-cliquer sur `mettre-en-ligne-windows.bat` et répondre aux questions : adresse IP du serveur, utilisateur (`ubuntu`), adresse voulue (`conges.aeroclim.fr`), mot de passe du serveur. L'assistant envoie l'application, l'installe et vérifie qu'elle répond. Relancer le même fichier installe une nouvelle version, sans toucher aux données du serveur.

### Directement sur le serveur

Copier l'archive sur le serveur, puis :

```bash
unzip aeroclim-conges.zip -d ~/aeroclim-envoi      # sudo apt install -y unzip si besoin
sudo bash ~/aeroclim-envoi/serveur/installer.sh conges.aeroclim.fr
rm -rf ~/aeroclim-envoi
```

Pour reprendre les comptes et les réglages d'un poste, placer sa base dans `~/aeroclim-envoi/data/conges.db` **avant** la première installation. Elle s'exporte, application ouverte ou fermée, avec `node src/cli.js snapshot conges.db`.

### Ce que fait l'installation

`serveur/installer.sh` peut être relancé sans risque. Il :

1. copie l'application dans `/opt/aeroclim-conges` (les données du serveur et le fichier `.env` sont conservés) ;
2. installe Docker s'il manque, et une protection contre les tentatives de connexion au serveur (fail2ban, mises à jour de sécurité automatiques) ;
3. démarre deux conteneurs : l'application, et Caddy qui gère le HTTPS ;
4. vérifie l'adresse et affiche ce qu'il reste à faire. Le journal est dans `/var/log/aeroclim-conges-installation.log`.

### Le nom de domaine

Dans la zone DNS du domaine, ajouter **un seul** enregistrement, sans toucher aux autres (en particulier les `MX`, qui font fonctionner les e-mails de l'entreprise) :

| Type | Sous-domaine | Cible |
| --- | --- | --- |
| `A` | `conges` | adresse IPv4 du serveur |

En attendant, l'application est utilisable à son adresse provisoire, `https://` suivi de l'adresse IP. Elle vérifie toutes les cinq minutes si le domaine mène à elle : dès que c'est le cas, elle obtient son certificat, utilise la nouvelle adresse dans les e-mails et prévient les administrateurs.

### Entretien

Commandes à lancer dans `/opt/aeroclim-conges` :

| Besoin | Commande |
| --- | --- |
| État | `sudo docker compose ps` |
| Journal | `sudo docker compose logs --tail 100 conges` (ou `caddy` pour l'adresse et le HTTPS) |
| Redémarrer | `sudo docker compose restart` |
| Lister les administrateurs | `sudo docker compose exec conges node src/cli.js admins` |
| Nouveau mot de passe provisoire | `sudo docker compose exec conges node src/cli.js reset-password prenom.nom` |
| Créer un administrateur | `sudo docker compose exec conges node src/cli.js create-admin` |

**Sauvegardes** : une copie par jour est gardée 30 jours dans `data/sauvegardes`, sur le serveur lui-même. Il faut aussi en garder une ailleurs : dans l'application, **Paramètres** permet d'en télécharger une, et OVH propose une sauvegarde automatique du serveur en option.

**Restaurer une sauvegarde** :

```bash
cd /opt/aeroclim-conges
sudo docker compose stop conges
sudo mkdir -p data/avant-restauration && sudo mv data/conges.db* data/avant-restauration/
sudo cp data/sauvegardes/conges-2027-01-15.db data/conges.db
sudo chown 1000:1000 data/conges.db
sudo docker compose start conges
```

## Règles appliquées

- **Congés payés** : l'entreprise relève de la caisse des congés payés du bâtiment (CIBTP), qui calcule les droits. L'application n'affiche donc **aucun solde** : elle compte les jours posés, en jours ouvrables (du lundi au samedi, hors jours fériés). Le décompte en jours ouvrés se choisit dans Paramètres.
- **Autres absences** (maladie, événement familial, sans solde, absence exceptionnelle) : en jours ouvrés. Les RTT sont désactivés, et réactivables dans Paramètres.
- **Validation** : dans **Paramètres > Congés et valideurs**, on coche les administrateurs qui valident les demandes, et on choisit le valideur prioritaire et le second présélectionnés. Le salarié peut en changer dans sa demande. Les deux sont prévenus et l'un ou l'autre peut répondre. Personne ne valide sa propre demande.
- **Administrateur qui ne valide pas** : il garde tous ses accès, sans être proposé aux salariés ni prévenu des demandes. Une demande en attente qui lui était adressée passe aux valideurs habituels.
- **Équipes** (fiche du salarié) : quand une autre personne de l'équipe est absente en même temps, une alerte s'affiche pour le salarié et pour les valideurs, à l'écran et par e-mail. Elle ne bloque jamais la demande. Le salarié ne voit que les absences acceptées ; les valideurs voient aussi les demandes en attente.
- **Compte retiré du planning et de la paie** (case à décocher dans la fiche du salarié) : il donne accès à l'application, sans compter dans l'effectif.
- **Confidentialité** : sur le planning, les salariés voient qui est absent, jamais le motif.
- **Paie** : absences et paniers repas sont préremplis depuis les demandes acceptées (paniers = jours ouvrés du mois moins les absences) et restent modifiables. Clôturer un mois fige sa saisie et prévient les autres personnes qui valident les congés.

## Sécurité

Mots de passe chiffrés (bcrypt), sessions révocables, liens de mot de passe à usage unique, limitation des essais de connexion, HTTPS et cookies protégés en ligne, conteneur sans privilèges et en lecture seule. Le mot de passe de la boîte d'envoi n'est jamais réaffiché, mais il est enregistré dans la base : une copie de `data/` se garde comme un document confidentiel.

## Organisation du code

Node.js, Express et la base SQLite intégrée à Node.js. L'interface est en JavaScript sans étape de compilation.

```
server.js              démarrage, entretien (sauvegarde du jour, comptes des personnes parties)
src/app.js             assemblage du serveur web ; src/routes/ : une route par écran
src/seed.js            comptes du premier démarrage ; src/requested-settings.js : réglages livrés, appliqués une fois
src/requests.js        demandes d'absence ; src/payroll.js : saisie du mois ; src/excel/ : export
src/mail/              boîte d'envoi, file d'attente et modèles des e-mails
src/public-address.js  adresse provisoire et passage au domaine
src/lib/               calendrier français, mots de passe, textes
public/                interface : css, js/pages (écrans), js/parts (éléments partagés), js/core
outils/                préparation du poste et assistant de mise en ligne
serveur/               installation du serveur et réglages de Caddy
docs/                  source du guide de mise en ligne
test/                  tests automatiques
```

```bash
npm ci          # composants
npm run dev     # démarre et recharge à chaque modification
npm test        # tests automatiques
```
