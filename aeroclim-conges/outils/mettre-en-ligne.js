'use strict';

// Assistant de mise en ligne : envoie l'application sur le serveur et lance son installation.
// Démarré par « mettre-en-ligne-windows.bat » ; fonctionne aussi sous macOS et Linux (node outils/mettre-en-ligne.js).
// N'utilise que Node.js et le client SSH fourni avec Windows.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dns = require('node:dns/promises');
const net = require('node:net');
const zlib = require('node:zlib');
const readline = require('node:readline');
const { spawn, spawnSync } = require('node:child_process');

const APP_DIR = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(APP_DIR, 'data');
const MEMO_FILE = path.join(DATA_DIR, 'mise-en-ligne.json');
const KEY_FILE = path.join(os.homedir(), '.ssh', 'aeroclim_conges');
const UPLOAD_DIR = '~/aeroclim-envoi'; // dossier provisoire sur le serveur
const UPLOAD_FILE = 'aeroclim-envoi.tar.gz';
const SSH_PORT = process.env.SSH_PORT || '22';

class Stop extends Error {}

// ---------- Affichage et questions ----------
const color = (code) => (t) => (process.stdout.isTTY ? `\x1b[${code}m${t}\x1b[0m` : t);
const bold = color(1);
const green = color('1;32');
const yellow = color('1;33');
const say = (t = '') => console.log(t);
let step = 0;
const heading = (t) => say(`\n${bold(`${++step}. ${t}`)}`);

async function ask(question, fallback = '') {
  // Une interface par question : elle doit être fermée quand SSH prend la main sur le clavier…
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => {
    rl.once('close', () => resolve(null));
    rl.question(`${question}${fallback ? ` [${fallback}]` : ''} : `, resolve);
  });
  rl.close();
  // … et Node.js ne rend vraiment le clavier qu'au tour suivant : sans cette attente, sous Windows, il avalerait le mot de passe tapé pour SSH
  await new Promise((resolve) => setImmediate(resolve));
  if (answer === null) throw new Stop('Abandon.');
  return answer.trim() || fallback;
}

async function choose(question, allowed, fallback) {
  for (;;) {
    const r = (await ask(question, fallback)).toLowerCase();
    if (allowed.includes(r)) return r;
    say(`  Répondez par ${allowed.map((v) => v.toUpperCase()).join(' ou ')}.`);
  }
}

// ---------- Réponses gardées d'une fois sur l'autre ----------
function readMemo() {
  try {
    return JSON.parse(fs.readFileSync(MEMO_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveMemo(memo) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(MEMO_FILE, JSON.stringify(memo, null, 2));
}

async function resolveIp(server) {
  if (net.isIPv4(server)) return server;
  if (/^[\d.]*$/.test(server)) return null; // adresse incomplète, que le système compléterait à sa façon
  try {
    return (await dns.lookup(server, { family: 4 })).address;
  } catch {
    return null;
  }
}

const cleanDomain = (d) => d.toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, '').replace(/\.$/, '');
const isDomain = (d) => /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(d);

async function askSettings() {
  const memo = readMemo();
  if (memo.server && memo.domain) {
    say(`  Serveur : ${memo.user}@${memo.server}`);
    say(`  Adresse : https://${memo.domain}`);
    if ((await choose('Entrée pour continuer, M pour modifier', ['o', 'm'], 'O')) === 'o') return { ...memo, ip: await resolveIp(memo.server) };
  } else {
    say("  Les deux premières réponses sont dans l'e-mail envoyé par OVH à la livraison du serveur (VPS).");
  }
  let server;
  let ip;
  for (;;) {
    server = (await ask('Adresse IP du serveur (exemple : 51.68.12.34)', memo.server)).toLowerCase();
    ip = server ? await resolveIp(server) : null;
    if (ip) break;
    say("  Cette adresse n'est pas valide. Elle se compose de quatre nombres séparés par des points.");
  }
  let user;
  for (;;) {
    user = await ask("Nom d'utilisateur du serveur", memo.user || 'ubuntu');
    if (/^[a-z_][a-z0-9_-]*$/i.test(user)) break;
    say("  Ce nom n'est pas valide. Pour un serveur Ubuntu chez OVH, c'est « ubuntu ».");
  }
  let domain;
  for (;;) {
    domain = cleanDomain(await ask("Adresse voulue pour l'application", memo.domain || 'conges.aeroclim.fr'));
    if (isDomain(domain)) break;
    say('  Adresse non valide. Exemple : conges.aeroclim.fr');
  }
  const answers = { server, user, domain };
  saveMemo({ ...memo, ...answers });
  return { ...answers, ip };
}

// ---------- SSH ----------
const PORT = ['-o', `Port=${SSH_PORT}`]; // même écriture pour ssh et scp
const COMMON = [...PORT, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=20', '-o', 'LogLevel=ERROR'];
const WITH_KEY = [...COMMON, '-i', KEY_FILE, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes'];
const WITH_PASSWORD = [...COMMON, '-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=keyboard-interactive,password'];

function checkSsh() {
  const r = spawnSync('ssh', ['-V'], { encoding: 'utf8' });
  if (!r.error) return;
  throw new Stop(
    "Le client SSH de Windows n'est pas installé.\n" +
      "Dans le menu Démarrer, tapez « Fonctionnalités facultatives », ouvrez cette page, ajoutez « Client OpenSSH », puis relancez ce fichier."
  );
}

function prepareKey() {
  if (fs.existsSync(KEY_FILE) && fs.existsSync(`${KEY_FILE}.pub`)) return;
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true, mode: 0o700 });
  const r = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'aeroclim-conges', '-f', KEY_FILE], { encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Stop(`La clé d'accès au serveur n'a pas pu être créée. ${r.stderr || r.error?.message || ''}`);
}

/** État de la connexion par clé : 'ok', 'refus', 'expire', 'empreinte', 'injoignable' ou 'autre'. */
function testConnection(target) {
  const r = spawnSync('ssh', [...WITH_KEY, target, 'echo connexion-prete'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
  const output = `${r.stdout || ''}\n${r.stderr || ''}`;
  if (r.status === 0 && output.includes('connexion-prete')) return { state: 'ok' };
  if (/password change required|password has expired|change your password/i.test(output)) return { state: 'expire' };
  if (/identification has changed|host key verification failed/i.test(output)) return { state: 'empreinte' };
  if (/permission denied|too many authentication failures/i.test(output)) return { state: 'refus', keyOnly: /\(publickey\)/.test(output) };
  if (r.error?.code === 'ETIMEDOUT' || /timed out|refused|no route|unreachable|could not resolve|connection reset|connection closed/i.test(output)) return { state: 'injoignable' };
  return { state: 'autre', detail: output.trim() };
}

async function openAccess(target, server) {
  const publicKey = fs.readFileSync(`${KEY_FILE}.pub`, 'utf8').trim();
  const addKey = `umask 077; mkdir -p ~/.ssh; grep -qxF '${publicKey}' ~/.ssh/authorized_keys 2>/dev/null || printf '\\n%s\\n' '${publicKey}' >> ~/.ssh/authorized_keys`;
  let explained = false;
  for (let attempt = 0; attempt < 6; attempt++) {
    const { state, keyOnly, detail } = testConnection(target);
    if (state === 'ok') return;
    if (state === 'injoignable') {
      say('  Le serveur ne répond pas. Il vient peut-être d’être livré ou redémarre (comptez quelques minutes).');
      say("  Vérifiez aussi l'adresse IP dans l'e-mail d'OVH.");
      await ask('Entrée pour réessayer');
      continue;
    }
    if (state === 'empreinte') {
      say("  L'identité du serveur a changé depuis la dernière connexion. C'est normal si vous l'avez réinstallé chez OVH.");
      say("  Sinon, arrêtez-vous là et demandez conseil : quelqu'un pourrait se faire passer pour votre serveur.");
      if ((await choose('Avez-vous réinstallé ce serveur ? (O/N)', ['o', 'n'], 'N')) !== 'o') throw new Stop('Mise en ligne arrêtée.');
      spawnSync('ssh-keygen', ['-R', SSH_PORT === '22' ? server : `[${server}]:${SSH_PORT}`], { stdio: 'ignore' });
      continue;
    }
    if (state === 'autre') throw new Stop(`La connexion au serveur a échoué : ${detail || 'raison inconnue'}`);
    if (keyOnly) {
      throw new Stop(
        "Ce serveur n'accepte pas les mots de passe, seulement les clés SSH.\n" +
          `Ajoutez cette clé au compte (fichier ~/.ssh/authorized_keys), puis relancez :\n\n${publicKey}`
      );
    }

    if (!explained) {
      say();
      say(yellow('  Le serveur va demander son mot de passe. Rien ne s’affiche pendant que vous le tapez : c’est normal.'));
      say('  Astuce : copiez le mot de passe, puis collez-le ici avec un clic droit.');
      say();
      say("  Si c'est la toute première connexion, le serveur impose un nouveau mot de passe. Dans l'ordre :");
      say("    - « password » : le mot de passe provisoire, donné par le lien de l'e-mail d'OVH ;");
      say('    - « Current password » : le même mot de passe provisoire, une seconde fois ;');
      say('    - « New password », puis « Retype new password » : un nouveau mot de passe long, à garder précieusement.');
      say();
      explained = true;
    } else {
      say();
      say(yellow('  Le serveur a fermé la connexion. Si vous venez de changer le mot de passe, c’est normal :'));
      say(yellow('  tapez maintenant le NOUVEAU mot de passe.'));
      say();
    }
    spawnSync('ssh', [...WITH_PASSWORD, '-t', target, addKey], { stdio: 'inherit' });
  }
  throw new Stop("L'accès au serveur n'a pas pu être ouvert. Vérifiez le nom d'utilisateur et le mot de passe, puis relancez ce fichier.");
}

function onServer(target, command, options = {}) {
  return spawnSync('ssh', [...WITH_KEY, ...(options.terminal ? ['-t'] : []), target, command], {
    encoding: options.terminal ? undefined : 'utf8',
    input: options.input,
    stdio: options.terminal ? 'inherit' : [options.input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
    timeout: options.timeout,
  });
}

/** Dépose l'application dans un dossier provisoire du serveur. */
function upload(target, archive) {
  const unpack = (source) => `umask 077; rm -rf ${UPLOAD_DIR} && mkdir ${UPLOAD_DIR} && tar -xzf ${source} -C ${UPLOAD_DIR}`;
  if (onServer(target, unpack('-'), { input: archive, timeout: 120_000 }).status === 0) return;

  // Certaines versions du client SSH de Windows gèrent mal l'envoi direct : on passe alors par un fichier
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aeroclim-'));
  try {
    const file = path.join(folder, 'envoi.tar.gz');
    fs.writeFileSync(file, archive, { mode: 0o600 });
    const copy = spawnSync('scp', ['-q', ...WITH_KEY, file, `${target}:${UPLOAD_FILE}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const result = copy.status === 0 ? onServer(target, `${unpack(UPLOAD_FILE)}; r=$?; rm -f ${UPLOAD_FILE}; exit $r`) : copy;
    if (result.status !== 0) throw new Stop(`L'envoi a échoué. Relancez ce fichier pour réessayer.\n${result.stderr || ''}`);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// ---------- Archive envoyée au serveur ----------
const FILES = ['Dockerfile', 'docker-compose.yml', '.dockerignore', '.env.example', 'README.md', 'package.json', 'package-lock.json', 'server.js', 'salaries.csv', 'reglages.json'];
const FOLDERS = ['src', 'public', 'serveur'];

function listFiles(folder) {
  return fs.readdirSync(path.join(APP_DIR, folder), { withFileTypes: true }).flatMap((e) => {
    const name = `${folder}/${e.name}`;
    return e.isDirectory() ? listFiles(name) : [name];
  });
}

/** Entrée d'archive au format « ustar ». */
function tarEntry(name, content) {
  const header = Buffer.alloc(512);
  const octal = (n, size) => `${n.toString(8).padStart(size - 1, '0')}\0`;
  if (Buffer.byteLength(name) > 99) throw new Error(`Nom de fichier trop long : ${name}`);
  header.write(name, 0);
  header.write(octal(0o644, 8), 100);
  header.write(octal(0, 8), 108);
  header.write(octal(0, 8), 116);
  header.write(octal(content.length, 12), 124);
  header.write(octal(Math.floor(Date.now() / 1000), 12), 136);
  header.write('        ', 148);
  header.write('0', 156);
  header.write('ustar\x0000', 257, 'latin1');
  const checksum = header.reduce((s, o) => s + o, 0);
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([header, content, Buffer.alloc((512 - (content.length % 512)) % 512)]);
}

function buildArchive(databaseFile) {
  const names = [...FILES.filter((f) => fs.existsSync(path.join(APP_DIR, f))), ...FOLDERS.flatMap(listFiles)];
  const entries = names.map((name) => {
    let content = fs.readFileSync(path.join(APP_DIR, name));
    // Un fichier rouvert et enregistré sous Windows peut avoir changé de fins de ligne : le serveur n'accepte que les siennes
    if (/(\.sh|\.yml|Caddyfile|Dockerfile)$/.test(name)) content = Buffer.from(content.toString('utf8').replace(/\r\n/g, '\n'));
    return tarEntry(name, content);
  });
  if (databaseFile) entries.push(tarEntry('data/conges.db', fs.readFileSync(databaseFile)));
  return zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

// ---------- Données de ce poste ----------
function localData() {
  const file = path.join(DATA_DIR, 'conges.db');
  if (!fs.existsSync(file)) return null;
  const { openDatabase } = require('../src/db');
  const db = openDatabase(file);
  const count = (sql) => db.prepare(sql).get().n;
  return {
    db,
    accounts: count('SELECT COUNT(*) AS n FROM users'),
    emails: count("SELECT COUNT(*) AS n FROM users WHERE email IS NOT NULL AND email != ''"),
    requests: count('SELECT COUNT(*) AS n FROM leave_requests'),
    mailbox: count("SELECT COUNT(*) AS n FROM settings WHERE key = 'smtp_password' AND value != ''") > 0,
  };
}

async function chooseData() {
  const local = localData();
  if (!local) return null;
  const { db, accounts, emails, requests, mailbox } = local;
  const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
  try {
    if (!accounts) return null;
    say(`  Sur cet ordinateur : ${plural(accounts, 'compte')}, ${plural(emails, 'adresse')} e-mail, ${plural(requests, 'demande')}${mailbox ? ", et le réglage de la boîte d'envoi" : ''}.`);
    say('  Que faut-il envoyer sur le serveur ?');
    say("    1 - Les comptes, les adresses e-mail et les réglages, SANS les demandes ni la paie de vos essais (conseillé)");
    say('    2 - Tout, y compris les demandes et la paie');
    say('    3 - Rien : repartir de la liste des salariés, avec de nouveaux mots de passe provisoires');
    const choice = await choose('Votre choix', ['1', '2', '3'], '1');
    if (choice === '3') return null;
    const { snapshot, clearTrialData } = require('../src/backup');
    const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aeroclim-')), 'conges.db');
    snapshot(db, copy);
    if (choice === '1') clearTrialData(copy);
    return copy;
  } finally {
    db.close();
  }
}

// ---------- Vérification finale ----------
async function responds(address) {
  try {
    const r = await fetch(`${address}/health`, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
    return r.ok;
  } catch {
    return false;
  }
}

function openBrowser(url) {
  if (process.platform !== 'win32') return;
  spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
}

async function main() {
  say(bold('AEROCLIM Congés – mise en ligne'));
  say("Cet assistant installe l'application sur votre serveur, ou la met à jour. Comptez cinq à dix minutes la première fois.");

  heading('Le serveur');
  checkSsh();
  const { server, user, domain, ip } = await askSettings();
  if (!ip) throw new Stop(`L'adresse ${server} est introuvable. Relancez et tapez M pour la corriger.`);
  const target = `${user}@${server}`;

  heading('Connexion');
  prepareKey();
  await openAccess(target, server);
  say(`  ${green('Connecté.')} Le mot de passe ne sera plus demandé depuis cet ordinateur.`);

  heading('Les données');
  const installed = onServer(target, 'test -f /opt/aeroclim-conges/.installee').status === 0;
  let copy = null;
  if (installed) say("  L'application est déjà installée : les données du serveur sont conservées, seul le programme est mis à jour.");
  else copy = await chooseData();
  if (!installed && !copy) say('  Les comptes seront créés à partir de la liste des salariés.');

  heading('Envoi');
  let archive;
  try {
    archive = buildArchive(copy);
  } finally {
    if (copy) fs.rmSync(path.dirname(copy), { recursive: true, force: true });
  }
  upload(target, archive);
  say(`  Envoyé (${(archive.length / 1024 / 1024).toFixed(1)} Mo).`);

  heading('Installation sur le serveur');
  if (onServer(target, 'sudo -n true').status !== 0) {
    say(yellow('  Si « [sudo] password » s’affiche, tapez le mot de passe du serveur, puis Entrée. Là aussi, rien ne s’affiche pendant la saisie.'));
  }
  const install = onServer(target, `sudo bash ${UPLOAD_DIR}/serveur/installer.sh ${domain} ${ip}`, { terminal: true });
  onServer(target, `rm -rf ${UPLOAD_DIR}`);
  if (install.status !== 0) {
    throw new Stop("L'installation s'est arrêtée avant la fin : la raison est affichée ci-dessus.\nVous pouvez relancer ce fichier sans risque. Si l'erreur persiste, envoyez une capture de cette fenêtre.");
  }

  heading('Vérification depuis cet ordinateur');
  const finalUrl = `https://${domain}`;
  const temporaryUrl = `https://${ip}`;
  const address = (await responds(finalUrl)) ? finalUrl : (await responds(temporaryUrl)) ? temporaryUrl : null;
  if (!address) {
    say(yellow("  L'application est installée, mais son adresse ne répond pas encore depuis cet ordinateur."));
    say(`  Attendez quelques minutes, puis ouvrez ${finalUrl} ou ${temporaryUrl}`);
    return;
  }
  say(`  ${green(`C'est en ligne : ${address}`)}`);
  if (address === temporaryUrl) {
    say(`  Cette adresse est provisoire. Dès que le domaine sera réglé (voir ci-dessus), l'application passera toute seule à ${finalUrl}`);
    say('  et les administrateurs seront prévenus.');
  }
  say('  Pour installer une prochaine version : relancez simplement ce fichier.');
  openBrowser(address);
}

main().catch((err) => {
  say();
  if (err instanceof Stop) say(yellow(err.message));
  else console.error(err);
  process.exitCode = 1;
});
