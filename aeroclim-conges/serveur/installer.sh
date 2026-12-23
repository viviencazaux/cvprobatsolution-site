#!/usr/bin/env bash
#
# Installe ou met à jour AEROCLIM Congés sur ce serveur (Ubuntu ou Debian).
#
#   sudo bash serveur/installer.sh conges.aeroclim.fr [adresse IP publique]
#
# Peut être relancé sans risque : la base de données (data) et les réglages (.env) sont toujours conservés.
# L'application est installée dans /opt/aeroclim-conges, quel que soit le dossier d'où ce fichier est lancé.
set -euo pipefail

CIBLE=/opt/aeroclim-conges
JOURNAL=/var/log/aeroclim-conges-installation.log
SOURCE=$(dirname "$(dirname "$(readlink -f "$0")")")
UTILISATEUR_APPLI=1000 # utilisateur « node » de l'image

gras=''; rouge=''; vert=''; fin=''
if [ -t 1 ]; then gras=$'\033[1m'; rouge=$'\033[31m'; vert=$'\033[32m'; fin=$'\033[0m'; fi
titre() { printf '\n%s%s%s\n' "$gras" "$*" "$fin"; }
info() { printf '  %s\n' "$*"; }
erreur() { printf '\n%sErreur : %s%s\n' "$rouge" "$*" "$fin" >&2; exit 1; }

# Le détail des commandes va dans le journal ; il n'est affiché qu'en cas d'échec.
executer() {
  printf '\n+ %s\n' "$*" >>"$JOURNAL"
  "$@" >>"$JOURNAL" 2>&1 && return
  local code=$?
  [ -n "${SANS_DETAIL:-}" ] || { printf '\nDernières lignes du journal (%s) :\n' "$JOURNAL"; tail -n 25 "$JOURNAL"; }
  return $code
}

# attendre <secondes> <commande…> : réessaie jusqu'à ce que la commande réussisse
attendre() {
  local limite=$((SECONDS + $1))
  shift
  until "$@" >/dev/null 2>&1; do
    [ "$SECONDS" -lt "$limite" ] || return 1
    sleep 2
  done
}

apt_get() { executer apt-get -o DPkg::Lock::Timeout=600 -qq "$@"; }

# ---------- Vérifications ----------
[ "$(id -u)" = 0 ] || exec sudo bash "$0" "$@"
command -v apt-get >/dev/null || erreur "ce script est prévu pour Ubuntu ou Debian."
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
umask 022
: >>"$JOURNAL"
chmod 600 "$JOURNAL"

valeur_env() { [ -f "$CIBLE/.env" ] && sed -n "s/^$1=//p" "$CIBLE/.env" | tr -d '\r' | tail -n 1 || true; }

DOMAINE=${1:-$(valeur_env DOMAINE)}
if [ -z "$DOMAINE" ] && [ -t 0 ]; then
  read -rp "Adresse de l'application (exemple : conges.aeroclim.fr) : " DOMAINE
fi
DOMAINE=$(printf '%s' "$DOMAINE" | tr '[:upper:]' '[:lower:]' | sed -E 's#^https?://##; s#[/:].*$##; s#\.$##')
[[ $DOMAINE =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || erreur "adresse invalide : « $DOMAINE ». Exemple attendu : conges.aeroclim.fr"

IP=${2:-$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)}
[[ $IP =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || erreur "adresse IP publique introuvable. Indiquez-la après le domaine : sudo bash serveur/installer.sh $DOMAINE 203.0.113.10"

# ---------- Copie des fichiers ----------
installee() { [ -f "$CIBLE/.installee" ]; }

if installee; then titre "Mise à jour de l'application"; else titre "Installation de l'application"; fi
if [ "$SOURCE" != "$CIBLE" ]; then
  mkdir -p "$CIBLE"
  for element in src public serveur; do
    rm -rf "${CIBLE:?}/$element"
    cp -R "$SOURCE/$element" "$CIBLE/$element"
  done
  for element in server.js package.json package-lock.json Dockerfile docker-compose.yml .dockerignore .env.example README.md salaries.csv reglages.json; do
    [ ! -f "$SOURCE/$element" ] || cp "$SOURCE/$element" "$CIBLE/$element"
  done
fi
cd "$CIBLE"
mkdir -p data
if [ "$SOURCE" != "$CIBLE" ] && [ -f "$SOURCE/data/conges.db" ]; then
  if installee; then
    info "Le serveur a déjà ses données : elles sont conservées, celles envoyées sont ignorées."
  else
    if [ -f data/conges.db ]; then
      ancien="data/remplacee-$(date +%Y%m%d-%H%M%S)"
      mkdir -p "$ancien"
      mv data/conges.db* "$ancien/"
    fi
    cp "$SOURCE/data/conges.db" data/conges.db
    info "Données reprises."
  fi
fi
for element in salaries.csv reglages.json; do
  [ ! -f "$element" ] || chmod 644 "$element"
done
chown -R "$UTILISATEUR_APPLI:$UTILISATEUR_APPLI" data
chmod 700 data
info "Fichiers en place dans $CIBLE"

# ---------- Réglages ----------
regler() { # regler CLE VALEUR : remplace la ligne si elle existe, l'ajoute sinon
  { grep -v "^$1=" .env || true; printf '%s=%s\n' "$1" "$2"; } >.env.tmp
  mv .env.tmp .env
}
[ -f .env ] || printf '# Réglages du serveur, écrits par serveur/installer.sh\n' >.env
sed -i 's/\r$//' .env
regler DOMAINE "$DOMAINE"
regler IP_SERVEUR "$IP"
regler APP_URL "https://$DOMAINE"
regler ADRESSE_PROVISOIRE "https://$IP"
regler COOKIE_SECURE true
chmod 600 .env

# ---------- Docker ----------
if ! docker compose version >/dev/null 2>&1; then
  titre "Installation de Docker (une à trois minutes)"
  # Un serveur tout neuf termine d'abord sa propre préparation
  if command -v cloud-init >/dev/null; then timeout 300 cloud-init status --wait >/dev/null 2>&1 || true; fi
  apt_get update || erreur "la liste des logiciels n'a pas pu être téléchargée. Vérifiez la connexion du serveur, puis relancez."
  if ! command -v docker >/dev/null && apt-cache show docker-compose-v2 >/dev/null 2>&1; then
    apt_get install -y docker.io docker-compose-v2 docker-buildx || erreur "Docker n'a pas pu être installé."
  else
    apt_get install -y ca-certificates curl || erreur "curl n'a pas pu être installé."
    curl -fsSL https://get.docker.com -o /tmp/installer-docker.sh || erreur "le programme d'installation de Docker n'a pas pu être téléchargé."
    executer sh /tmp/installer-docker.sh || erreur "Docker n'a pas pu être installé."
    rm -f /tmp/installer-docker.sh
  fi
fi
systemctl enable --now docker >>"$JOURNAL" 2>&1 || true
attendre 30 docker info || erreur "Docker est installé mais ne répond pas. Redémarrez le serveur (sudo reboot), puis relancez."
command -v curl >/dev/null || apt_get install -y curl || true

occupants=$(ss -Hltnp 'sport = :80 or sport = :443' 2>/dev/null | grep -v '"docker-proxy"' | sed -n 's/.*(("\([^"]*\)".*/\1/p' | sort -u | paste -sd ' ' || true)
[ -z "$occupants" ] || erreur "les ports 80 et 443 sont déjà utilisés par un autre programme ($occupants). Arrêtez-le, puis relancez."

# ---------- Protection du serveur (sans conséquence sur l'application en cas d'échec) ----------
if ! installee; then
  if command -v ufw >/dev/null && [[ $(ufw status) == "Status: active"* ]]; then
    SANS_DETAIL=1 executer ufw allow 80/tcp || true
    SANS_DETAIL=1 executer ufw allow 443 || true
  fi
  if ! command -v fail2ban-client >/dev/null; then
    titre "Protection contre les tentatives de connexion au serveur"
    apt_get update || true
    if apt_get install -y fail2ban python3-systemd unattended-upgrades; then
      printf '[sshd]\nenabled = true\nbackend = systemd\n' >/etc/fail2ban/jail.d/aeroclim.local
      systemctl enable fail2ban >>"$JOURNAL" 2>&1 || true
      systemctl restart fail2ban >>"$JOURNAL" 2>&1 || true
      info "Active : une adresse qui se trompe trop souvent de mot de passe est bloquée."
    else
      info "Non installée. L'application fonctionnera normalement."
    fi
  fi
fi

# ---------- Démarrage ----------
titre "Préparation de l'application (une à deux minutes)"
if installee; then
  docker compose exec -T conges node --no-warnings src/cli.js snapshot data/sauvegardes/avant-mise-a-jour.db >>"$JOURNAL" 2>&1 || true
fi
# Dernières corrections de sécurité de Node.js et de Caddy ; à défaut de réseau, les versions déjà présentes suffisent
SANS_DETAIL=1 executer docker pull -q "$(sed -n 's/^FROM //p' Dockerfile)" || true
SANS_DETAIL=1 executer docker compose pull -q caddy || true
executer docker compose build || erreur "la préparation de l'application a échoué."
if ! executer docker compose up -d --remove-orphans; then
  docker compose logs --tail 20 conges || true
  erreur "l'application n'a pas démarré. Le détail est affiché ci-dessus."
fi
nouvelle=true
if installee; then nouvelle=false; fi
date '+%d/%m/%Y %H:%M' >.installee
# Relance Caddy pour qu'il lise ses réglages à jour et redemande tout de suite un certificat manquant
executer docker compose up -d --no-deps --force-recreate caddy || erreur "le service qui gère l'adresse et le HTTPS n'a pas démarré."
SANS_DETAIL=1 executer docker image prune -f --filter label=fr.aeroclim.application=conges || true
info "Application démarrée."

# ---------- Adresse et certificat ----------
repond() { curl -fsS --max-time 30 "https://$1/health"; } # la première réponse attend le certificat
adresses_ipv4() { getent ahostsv4 "$DOMAINE" | awk '{print $1}' | sort -u | paste -sd ' ' || true; }
ipv6_etrangere() { # adresse IPv6 du domaine qui n'est pas celle de ce serveur
  local a
  for a in $(getent ahostsv6 "$DOMAINE" 2>/dev/null | awk '{print $1}' | grep -v '^::ffff:' | sort -u); do
    [[ $(ip -6 -o addr show scope global) == *" $a/"* ]] || { echo "$a"; return; }
  done
}

titre "Vérification de l'adresse et du HTTPS (jusqu'à une minute)"
resolvectl flush-caches >/dev/null 2>&1 || true
en_ligne=''
if [[ " $(adresses_ipv4) " == *" $IP "* ]]; then
  if attendre 45 repond "$DOMAINE"; then en_ligne=definitive; fi
  domaine_pret=true
else
  domaine_pret=false
fi
if [ -z "$en_ligne" ] && attendre 45 repond "$IP"; then en_ligne=provisoire; fi

case $en_ligne in
  definitive)
    printf '\n%s%sL'"'"'application est en ligne : https://%s%s\n' "$gras" "$vert" "$DOMAINE" "$fin"
    ;;
  provisoire)
    printf '\n%s%sL'"'"'application est en ligne à son adresse provisoire : https://%s%s\n' "$gras" "$vert" "$IP" "$fin"
    ;;
  *)
    printf '\n%sL'"'"'application tourne, mais son adresse ne répond pas encore en HTTPS.%s\n' "$gras" "$fin"
    info "Vérifiez que les ports 80 et 443 du serveur sont ouverts (pare-feu réseau OVH), puis relancez."
    info "Détail technique : cd $CIBLE && sudo docker compose logs --tail 50 caddy"
    ;;
esac
if [ "$en_ligne" != definitive ]; then
  if [ "$domaine_pret" = false ]; then
    actuelle=$(adresses_ipv4)
    zone=${DOMAINE#*.}
    info ""
    if [ -n "$actuelle" ]; then
      info "Le domaine $DOMAINE pointe vers $actuelle, et pas encore vers ce serveur."
    else
      info "Le domaine $DOMAINE ne pointe encore nulle part."
    fi
    info "À demander à la personne qui gère $zone : ajouter un enregistrement"
    info "    type A, nom « ${DOMAINE%%.*} », valeur $IP"
    info "sans toucher aux autres, en particulier les MX (e-mails de l'entreprise)."
    info "Une fois l'enregistrement ajouté, l'application passera toute seule à l'adresse https://$DOMAINE"
  else
    etrangere=$(ipv6_etrangere || true)
    if [ -n "$etrangere" ]; then
      info "Le domaine a aussi une adresse IPv6 ($etrangere) qui mène ailleurs : faites supprimer l'enregistrement AAAA de $DOMAINE."
    else
      info "Le domaine $DOMAINE est bien réglé, mais son certificat n'est pas encore délivré : réessayez dans quelques minutes."
    fi
  fi
fi

# ---------- Première connexion ----------
if $nouvelle && [ -f data/identifiants-initiaux.csv ]; then
  titre "Mots de passe provisoires des administrateurs"
  tr -d '\r' <data/identifiants-initiaux.csv | awk -F';' '$5 == "Administrateur" { printf "  %-28s %s\n", $3, $4 }'
  info ""
  info "Ils sont à changer à la première connexion. Les salariés, eux, créent leur mot de passe avec l'invitation"
  info "envoyée depuis le menu Salariés de l'application, une fois la boîte d'envoi réglée dans Paramètres."
fi
echo
