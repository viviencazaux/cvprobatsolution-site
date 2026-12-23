'use strict';

// Adresse publique de l'application, celle des liens envoyés par e-mail.
//
// Sur le serveur, l'installation en fixe deux : la définitive (https://conges.aeroclim.fr), qui ne répond qu'une fois le nom
// de domaine relié au serveur, et une provisoire (https://adresse-ip), utilisable tout de suite. Les liens doivent marcher :
// ils utilisent la provisoire jusqu'à ce que la définitive réponde, puis l'application bascule toute seule.
// Sans adresse fixée par l'installation, c'est celle de l'onglet Paramètres qui sert.

const CONFIRMED = 'app_url_confirmed'; // adresse définitive qui a déjà répondu
const MINUTE = 60_000;

function createPublicAddress({ settings, config, fetchHealth = defaultFetch, onReady = () => {}, everyMs = 5 * MINUTE }) {
  const final = config.appUrl || '';
  const provisional = config.provisionalUrl || '';
  let timer = null;

  const waiting = () => Boolean(final && provisional) && settings.get(CONFIRMED) !== final;

  function confirm() {
    if (!waiting()) return;
    settings.set(CONFIRMED, final);
    clearInterval(timer);
    onReady(final);
  }

  /** Vrai si l'adresse définitive répond (elle est alors adoptée). */
  async function check() {
    if (waiting() && (await fetchHealth(`${final}/health`))) confirm();
    return !waiting();
  }

  return {
    /** Adresse à utiliser maintenant ('' si aucune n'est connue). */
    current: () => (final ? (waiting() ? provisional : final) : settings.get('app_url').replace(/\/+$/, '')),
    /** Pour l'écran de réglage : qui fixe l'adresse, et ce qu'on attend encore. */
    describe: () => ({ fixed: Boolean(final), waiting: waiting(), final, provisional }),
    check,
    /** Un administrateur connecté par l'adresse définitive prouve qu'elle fonctionne, même si le serveur ne peut pas se joindre lui-même. */
    seenAt(origin) {
      if (origin === final) confirm();
    },
    /** Adresse définitive à proposer à quelqu'un qui utilise encore une autre adresse du serveur. */
    betterThan: (origin) => (final && provisional && !waiting() && origin === provisional ? final : null),
    start() {
      if (!waiting()) return;
      const quietly = () => check().catch(() => {});
      quietly();
      timer = setInterval(quietly, everyMs);
      timer.unref();
    },
    stop: () => clearInterval(timer),
  };
}

/**
 * L'application répond-elle à cette adresse ? (page d'attente, domaine inconnu ou certificat absent : non)
 * La première visite d'un domaine qui vient d'être relié déclenche l'obtention de son certificat : elle peut durer.
 */
async function defaultFetch(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(45_000), redirect: 'error' });
    return res.ok && (await res.json()).app === 'aeroclim-conges';
  } catch {
    return false;
  }
}

module.exports = { createPublicAddress };
