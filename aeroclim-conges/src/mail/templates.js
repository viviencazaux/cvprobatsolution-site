'use strict';

// Mise en page des e-mails : une version HTML aux couleurs AEROCLIM et une version texte.
// Le HTML des e-mails doit rester en tableaux avec des styles en ligne : c'est ce que comprend Outlook.

const COLORS = { red: '#CD2B29', yellow: '#FBED4E', black: '#1E1D1B', grey: '#55606A', line: '#D9E2E7', frost: '#F1F5F7' };
const FONT = "font-family:'Segoe UI',Arial,Helvetica,sans-serif";

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * @param {object} m
 * @param {string} m.title       Titre du message
 * @param {string} m.firstName   Prénom du destinataire
 * @param {string[]} m.paragraphs
 * @param {[string, string][]} [m.rows]   Détails présentés en tableau
 * @param {{label: string, url: string}} [m.button]
 * @param {string[]} [m.notes]   Précisions en petits caractères
 */
function renderMail({ title, firstName, paragraphs, rows = [], button = null, notes = [] }) {
  const details = rows.filter(([, v]) => v);
  const text = [
    `Bonjour${firstName ? ` ${firstName}` : ''},`,
    ...paragraphs,
    details.map(([k, v]) => `${k} : ${v}`).join('\n'),
    button ? `${button.label} : ${button.url}` : '',
    ...notes,
    'AEROCLIM – Gestion des congés',
  ]
    .filter(Boolean)
    .join('\n\n');

  const p = (t, style = '') => `<p style="margin:0 0 14px;${FONT};font-size:16px;line-height:1.55;color:${COLORS.black};${style}">${esc(t)}</p>`;
  const html = `<!doctype html>
<html lang="fr">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:${COLORS.frost}">
<div style="display:none;max-height:0;overflow:hidden">${esc(paragraphs[0] || '')}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLORS.frost}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#FFFFFF;border:1px solid ${COLORS.line}">
<tr><td style="background:${COLORS.red};padding:18px 28px"><img src="cid:logo-aeroclim" width="220" height="65" alt="AEROCLIM" style="display:block;border:0;${FONT};font-size:24px;font-weight:bold;color:${COLORS.yellow}"></td></tr>
<tr><td style="padding:28px 28px 10px">
<h1 style="margin:0 0 16px;${FONT};font-size:22px;line-height:1.3;color:${COLORS.black}">${esc(title)}</h1>
${p(`Bonjour${firstName ? ` ${firstName}` : ''},`)}
${paragraphs.map((t) => p(t)).join('\n')}
${
  details.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 20px;border-top:1px solid ${COLORS.line}">${details
        .map(
          ([k, v]) =>
            `<tr><td valign="top" style="padding:9px 14px 9px 0;border-bottom:1px solid ${COLORS.line};${FONT};font-size:14px;color:${COLORS.grey};white-space:nowrap">${esc(k)}</td><td valign="top" style="padding:9px 0;border-bottom:1px solid ${COLORS.line};${FONT};font-size:15px;font-weight:bold;color:${COLORS.black}">${esc(v)}</td></tr>`
        )
        .join('')}</table>`
    : ''
}
${
  button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 22px"><tr><td style="background:${COLORS.red};border-radius:8px"><a href="${esc(button.url)}" style="display:inline-block;padding:13px 24px;${FONT};font-size:16px;font-weight:bold;color:#FFFFFF;text-decoration:none">${esc(button.label)}</a></td></tr></table>`
    : ''
}
${notes.map((t) => p(t, `font-size:13px;color:${COLORS.grey};margin-bottom:10px`)).join('\n')}
</td></tr>
<tr><td style="padding:14px 28px 20px;border-top:1px solid ${COLORS.line};${FONT};font-size:12px;line-height:1.5;color:${COLORS.grey}">AEROCLIM – Gestion des congés. Message envoyé automatiquement par l'application.</td></tr>
</table></td></tr></table>
</body></html>`;
  return { text, html };
}

module.exports = { renderMail };
