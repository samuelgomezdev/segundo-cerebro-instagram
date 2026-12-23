import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const norm = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const squash = (s) => norm(s).replace(/[^a-z0-9]/g, '');

export const isPrivate = (ip) => /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(ip)
  || /^(::1?$|f[cd]|fe80|::ffff:)/i.test(ip);

async function isPublic(u) {
  if (u.protocol !== 'https:' || u.port || u.username || isIP(u.hostname) || !u.hostname.includes('.')) return false;
  const found = await lookup(u.hostname, { all: true });
  return found.length > 0 && found.every((a) => !isPrivate(a.address));
}

export function mentions(name, text) {
  const hay = squash(text);
  if (hay.includes(squash(name))) return true;
  return norm(name).split(/[^a-z0-9]+/).some((w) => w.length > 3 && hay.includes(w));
}

// Confere se o endereço sugerido existe mesmo e fala do que foi citado. Devolve o endereço limpo ou null.
export async function checkLink(url, name, fetchFn = fetch) {
  try {
    let u = new URL(/^https?:\/\//i.test(url) ? url.replace(/^http:/i, 'https:') : `https://${url}`);
    // Guarda o endereço de entrada: o destino dos redirecionamentos pode ser uma tela de login.
    const clean = u.href, entry = u.hostname + u.pathname;
    for (let hop = 0; hop < 5; hop++) {
      if (!await isPublic(u)) return null;
      const res = await fetchFn(u, { redirect: 'manual', signal: AbortSignal.timeout(12_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; segundo-cerebro)', accept: 'text/html' } });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { u = new URL(res.headers.get('location'), u); continue; }
      const address = `${entry} ${u.hostname}${u.pathname}`;
      if (res.ok) {
        const html = (await res.text()).slice(0, 200_000);
        const head = (html.match(/<title[^>]*>[^<]*|<meta[^>]+(?:description|og:title|og:site_name)[^>]*>/gi) ?? []).join(' ');
        return mentions(name, `${address} ${head}`) ? clean : null;
      }
      // Alguns sites recusam programas, mas existem: aceita se o próprio endereço traz o nome.
      return [401, 403, 405, 429, 503].includes(res.status) && mentions(name, address) ? clean : null;
    }
  } catch { /* endereço inexistente ou fora do ar */ }
  return null;
}
