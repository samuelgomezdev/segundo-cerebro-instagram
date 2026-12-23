const APP = 'http://127.0.0.1:47800';
const IG = 'https://www.instagram.com';
const EVERY_MINUTES = 60;
const FULL_EVERY = 7 * 24 * 3600 * 1000;
const MAX_PAGES = 600;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let running = null;

function slim(m) {
  const images = m.image_versions2?.candidates ?? m.carousel_media?.[0]?.image_versions2?.candidates ?? [];
  // Fotos do post em boa resolução, para o app ler o que está escrito nelas.
  const photos = m.media_type === 2 ? [] : (m.carousel_media ?? [m]).map((c) => {
    const all = c.image_versions2?.candidates ?? [];
    return (all.find((x) => x.width <= 1080) ?? all[0])?.url;
  }).filter(Boolean);
  return {
    images: photos,
    code: m.code, mediaType: m.media_type, caption: m.caption?.text ?? '',
    username: m.user?.username, fullName: m.user?.full_name, duration: m.video_duration, takenAt: m.taken_at,
    location: m.location && { name: m.location.name, city: m.location.city, lat: m.location.lat, lng: m.location.lng },
    thumb: (images.find((c) => c.width <= 480) ?? images.at(-1))?.url,
    video: m.video_versions?.at(-1)?.url, subtitles: m.video_subtitles_uri,
    collections: (m.saved_collection_ids ?? []).map(String),
  };
}

async function fetchPage(cursor) {
  const url = `${IG}/api/v1/feed/saved/posts/${cursor ? `?max_id=${encodeURIComponent(cursor)}` : ''}`;
  const res = await fetch(url, { credentials: 'include', headers: { 'x-ig-app-id': '936619743392459', 'x-requested-with': 'XMLHttpRequest' } });
  if (res.status === 429) throw new Error('O Instagram pediu uma pausa. A próxima tentativa é automática.');
  if (!res.ok || !res.headers.get('content-type')?.includes('json')) throw new Error('Entre na sua conta em instagram.com e tente de novo.');
  return res.json();
}

async function app(path, body) {
  let res;
  try {
    res = await fetch(APP + path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('O app não está aberto neste computador (arquivo Abrir Segundo Cerebro).'); }
  const out = await res.json();
  if (!res.ok) throw new Error(out.error);
  return out;
}

async function doSync(forceFull) {
  const status = await app('/api/status');
  // Lê apenas o número da conta logada, nunca o cookie de sessão.
  const account = (await chrome.cookies.get({ url: IG, name: 'ds_user_id' }))?.value;
  if (!account) throw new Error('Entre na sua conta em instagram.com e tente de novo.');

  const full = forceFull || status.needImages || !status.lastFull || Date.now() - Date.parse(status.lastFull) > FULL_EVERY;
  const known = new Set((await app('/api/known')).codes);
  const items = [];
  let cursor = '', complete = false, failure = null;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await fetchPage(cursor);
      const batch = (data.items ?? []).map((i) => i.media).filter((m) => m?.code).map(slim);
      items.push(...batch);
      await chrome.storage.local.set({ state: { running: true, read: items.length } });
      if (!data.more_available || !data.next_max_id) { complete = true; break; }
      if (!full && batch.every((i) => known.has(i.code))) break;
      cursor = data.next_max_id;
      await pause(1200 + Math.random() * 1000);
    }
  } catch (e) { failure = e; }
  if (!items.length && failure) throw failure;

  const { collections = {} } = await chrome.storage.local.get('collections');
  const mine = Object.entries(collections[account] ?? {}).map(([id, name]) => ({ id, name }));
  // Uma leitura interrompida ainda salva o que veio, mas nunca marca nada como removido.
  const result = await app('/api/sync', { account, items, collections: mine, complete: complete && !failure });
  if (failure) throw failure;
  return result;
}

function sync(forceFull = false) {
  running ??= doSync(forceFull)
    .then((r) => ({ ok: true, ...r }), (e) => ({ ok: false, error: e.message }))
    .then(async (r) => {
      await chrome.storage.local.set({ state: { running: false, at: Date.now(), ...r } });
      await chrome.action.setBadgeText({ text: r.ok ? '' : '!' });
      return r;
    })
    .finally(() => { running = null; });
  return running;
}

chrome.runtime.onInstalled.addListener(() => { chrome.alarms.create('sync', { periodInMinutes: EVERY_MINUTES }); sync(); });
chrome.runtime.onStartup.addListener(() => { chrome.alarms.create('sync', { periodInMinutes: EVERY_MINUTES }); sync(); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'sync' || a.name === 'saved') sync(); });

// Quase instantâneo: ao salvar algo pelo navegador, sincroniza logo em seguida.
chrome.webRequest.onSendHeaders.addListener((d) => {
  if (d.method !== 'POST') return;
  const name = d.requestHeaders?.find((h) => h.name.toLowerCase() === 'x-fb-friendly-name')?.value ?? '';
  if (/\/save\//.test(d.url) || (/save/i.test(name) && /mutation/i.test(name))) chrome.alarms.create('saved', { delayInMinutes: 0.5 });
}, { urls: [`${IG}/api/*`, `${IG}/graphql/*`] }, ['requestHeaders']);

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.type === 'sync') { sync(msg.full).then(reply); return true; }
  if (msg.type === 'collections') {
    (async () => {
      const account = (await chrome.cookies.get({ url: IG, name: 'ds_user_id' }))?.value;
      if (!account) return;
      const { collections = {} } = await chrome.storage.local.get('collections');
      const before = collections[account] ?? {};
      if (Object.entries(msg.names).every(([id, n]) => before[id] === n)) return;
      collections[account] = { ...before, ...msg.names };
      await chrome.storage.local.set({ collections });
      chrome.alarms.create('saved', { delayInMinutes: 0.5 });
    })();
  }
});
