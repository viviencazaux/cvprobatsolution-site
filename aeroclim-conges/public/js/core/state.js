// Données partagées par les pages : session en cours, types d'absence, choix de l'utilisateur.

export const state = {
  /** Réponse de /api/session : version, user, unread, pendingToReview, types… */
  session: null,
  planningMonth: null,
  planningView: null,
  planningOnlyAbsent: false,
  payrollMonth: null,
  year: null,
  employeesFilter: { search: '', only: '' },
  historyFilter: { status: '', user_id: '', year: '' },
};

export const me = () => state.session?.user || null;
export const isAdmin = () => me()?.role === 'admin';
export const types = () => state.session?.types || [];
export const enabledTypes = () => types().filter((t) => t.enabled);
export const typeOf = (code) =>
  types().find((t) => t.code === code) || { code, label: 'Absent', short: 'Absent', color: '#1E1D1B', ink: '#FFFFFF', unit: 'ouvres' };
export const fullName = (u) => (u ? `${u.first_name} ${u.last_name}` : '');
export const initials = (u) => `${u?.first_name?.[0] || ''}${u?.last_name?.[0] || ''}`.toUpperCase();

/** Préférences gardées dans ce navigateur (menu replié, vue du planning…). */
export const prefs = {
  get(key) {
    try {
      return localStorage.getItem(`aeroclim.${key}`);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`aeroclim.${key}`, value);
    } catch {
      /* navigation privée : la préférence n'est pas gardée */
    }
  },
};
