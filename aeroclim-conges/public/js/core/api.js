// Échanges avec le serveur.

import { state } from './state.js';

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'aeroclim', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Connexion au serveur impossible. Vérifiez votre connexion Internet, puis réessayez.', 0);
  }
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  if (res.status === 401 && state.session?.user) window.dispatchEvent(new CustomEvent('session-ended'));
  throw new ApiError(data?.error || `Le serveur a répondu par une erreur (${res.status}).`, res.status);
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body = {}) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  del: (path) => request('DELETE', path),
};

/** Recharge la session : compteurs, notifications, types d'absence. */
export async function refreshSession() {
  state.session = await api.get('/session');
  return state.session;
}

/** Télécharge un fichier produit par le serveur. */
export function download(path) {
  const a = document.createElement('a');
  a.href = `/api${path}`;
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}
