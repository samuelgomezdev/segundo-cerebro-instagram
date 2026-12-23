import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../lib/db.mjs';
import { AiUnavailable } from '../lib/ai.mjs';
import { buildGraph } from '../lib/graph.mjs';
import { parseSubtitles } from '../lib/media.mjs';
import { cleanResult, organize } from '../lib/organize.mjs';
import { cleanDetails, enrich } from '../lib/enrich.mjs';
import { checkLink, isPrivate, norm } from '../lib/weblink.mjs';
import { cleanItem } from '../lib/sanitize.mjs';
import { needsAudio } from '../lib/transcribe.mjs';
import { addsInfo, needsScreen, pickFrames } from '../lib/screen.mjs';
import { exportVault } from '../lib/vault.mjs';
import { createApp, loadDemo } from '../server.mjs';

const EXT = 'chrome-extension://abcdefghijklmnop';
const item = (code, extra = {}) => ({ code, caption: `Legenda ${code}`, username: 'x', collections: ['1'], ...extra });
const fakeAsk = async ({ schema, prompt }) => (schema.properties.areas
  ? { areas: [{ name: 'Viagens', description: 'd', topics: ['Roteiros'] }] }
  : { items: [...prompt.matchAll(/^n=(\d+)/gm)].map((m) => ({ n: +m[1], title: `T${m[1]}`, summary: 's', area: 'viagens', topics: ['roteiros'], entities: [] })) });

async function withApp(options, fn) {
  const db = openDb(':memory:'), dir = mkdtempSync(join(tmpdir(), 'cerebro-'));
  const server = createApp({ db, dataDir: dir, autoOrganize: false, ...options });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, origin = EXT) => fetch(`${base}/api/sync`, { method: 'POST', headers: { origin }, body: JSON.stringify(body) });
  try { await fn({ db, base, post, port: server.address().port }); } finally { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); }
}

test('sincroniza só o que é novo, mantém a ordem e respeita remoções', () => withApp({}, async ({ db, post }) => {
  assert.deepEqual(await (await post({ account: '1', items: [item('BBBBB'), item('AAAAA')], complete: true })).json(), { added: 2, removed: 0 });
  assert.deepEqual(await (await post({ account: '1', items: [item('CCCCC'), item('BBBBB')], complete: false })).json(), { added: 1, removed: 0 });
  assert.deepEqual(db.items().map((i) => i.code), ['CCCCC', 'BBBBB', 'AAAAA']);
  assert.equal((await (await post({ account: '1', items: [item('CCCCC')], complete: true })).json()).removed, 2);
  await post({ account: '1', items: [item('AAAAA')], complete: false });
  assert.deepEqual(db.items().map((i) => i.code).sort(), ['AAAAA', 'CCCCC'], 'salvo de novo volta ao grafo');
}));

test('uma lista completa vazia não apaga nada', () => withApp({}, async ({ db, post }) => {
  await post({ account: '1', items: [item('AAAAA')], complete: true });
  await post({ account: '1', items: [], complete: true });
  assert.equal(db.items().length, 1);
}));

test('recusa outra conta, outros sites e outro Host', () => withApp({}, async ({ db, base, post, port }) => {
  await post({ account: '1', items: [item('AAAAA')] });
  assert.equal((await post({ account: '2', items: [item('BBBBB')], complete: true })).status, 409);
  assert.equal((await post({ account: '1', items: [] }, 'https://site.example')).status, 403);
  assert.equal(db.items().length, 1);
  const status = await new Promise((r) => http.get({ host: '127.0.0.1', port, path: '/api/graph', headers: { host: 'site.example' } }, (res) => { res.resume(); r(res.statusCode); }));
  assert.equal(status, 403);
  assert.equal((await fetch(`${base}/..%2fpackage.json`)).status, 404);
}));

test('o modo demonstração não aceita gravação e não traz dados reais', () => withApp({ demo: true }, async ({ db, base, post }) => {
  loadDemo(db);
  assert.equal((await post({ account: '1', items: [] })).status, 403);
  const g = await (await fetch(`${base}/api/graph`)).json();
  assert.equal(g.pending, 0);
  assert.ok(g.nodes.filter((n) => n.type === 'video').every((n) => n.code.startsWith('DEMO') && n.username.endsWith('.exemplo')));
  const ids = new Set(g.nodes.map((n) => n.id));
  assert.equal(ids.size, g.nodes.length);
  assert.ok(g.links.every((l) => ids.has(l.source) && ids.has(l.target)));
}));

test('descarta códigos inválidos e mídia fora do Instagram', () => {
  assert.equal(cleanItem({ code: '../../x' }), null);
  assert.equal(cleanItem(item('AAAAA', { thumb: 'http://127.0.0.1/x' })).thumb, null);
  assert.equal(cleanItem(item('AAAAA', { thumb: 'https://cdninstagram.com.site.example/x' })).thumb, null);
  assert.ok(cleanItem(item('AAAAA', { thumb: 'https://a.cdninstagram.com/x' })).thumb);
});

test('a IA não consegue inventar links nem áreas', () => {
  const taxonomy = { areas: [{ name: 'Código', topics: ['Front-end'] }] };
  const r = cleanResult({ title: 't', summary: 's', area: 'codigo', topics: ['front-end', 'Front-End'], entities: [
    { name: 'A', kind: 'site', url: 'https://real.dev' }, { name: 'B', kind: 'site', url: 'https://inventado.com' }, { name: 'C', kind: 'site', url: 'javascript:alert(1)' }] },
  { caption: 'veja em real.dev javascript:alert(1)' }, taxonomy);
  assert.equal(r.area, 'Código');
  assert.deepEqual(r.topics, ['Front-end']);
  assert.deepEqual(r.entities.map((e) => e.url), ['https://real.dev', null, null]);
  assert.equal(cleanResult({ title: 't', summary: 's', area: 'Nova', topics: [], entities: [] }, { caption: '' }, taxonomy).area, 'Outros');
});

test('organiza em lotes e guarda a fila quando a IA está indisponível', async () => {
  const db = openDb(':memory:');
  db.upsertItems(Array.from({ length: 45 }, (_, i) => item(`CODE${i}`)));
  const down = await organize(db, { ask: async () => { throw new AiUnavailable('sem login'); }, log() {} }).catch((e) => e);
  assert.ok(down instanceof AiUnavailable);
  let calls = 0;
  const half = await organize(db, { log() {}, ask: (q) => { if (++calls > 2) throw new AiUnavailable('limite'); return fakeAsk(q); } });
  assert.equal(half.done, 20);
  assert.equal(db.pending().length, 25);
  assert.equal((await organize(db, { ask: fakeAsk, log() {} })).done, 25);
  assert.equal(db.pending().length, 0);
});

test('exporta o cofre sem apagar notas da pessoa', () => {
  const db = openDb(':memory:'), dir = mkdtempSync(join(tmpdir(), 'cofre-'));
  loadDemo(db);
  const g = buildGraph(db.items(), db.collections());
  assert.equal(exportVault(g, dir), g.nodes.length);
  const note = readFileSync(join(dir, 'Vídeos', 'Mapa de ideias com Obsidian e IA.md'), 'utf8');
  assert.match(note, /\[\[Tópicos\/IA no estudo\|IA no estudo\]\]/);
  writeFileSync(join(dir, 'Vídeos', 'minha nota.md'), 'oi');
  exportVault({ nodes: [], links: [] }, dir);
  assert.ok(existsSync(join(dir, 'Vídeos', 'minha nota.md')));
  assert.ok(!existsSync(join(dir, 'Vídeos', 'Mapa de ideias com Obsidian e IA.md')));
  rmSync(dir, { recursive: true, force: true });
});

test('lê legendas WebVTT', () => {
  assert.equal(parseSubtitles('WEBVTT\n\n1\n00:00.000 --> 00:01.000\nOlá\n\n00:01.000 --> 00:02.000\nOlá\n<b>mundo</b>'), 'Olá mundo');
});

test('endereço, horário e preço só passam se os números estiverem na legenda', () => {
  const raw = { points: ['a', ' '], ordered: false, ingredients: ['500 g de farinha', '3 ovos'], copy: 'rm -rf /', missing: '',
    places: [{ name: 'Café', address: 'Rua A, 10', hours: '9h às 18h', price: 'R$ 99' }] };
  const d = cleanDetails(raw, { caption: 'Café na Rua A, 10, das 9h. 500 g de farinha' });
  assert.deepEqual(d.places, [{ name: 'Café', address: 'Rua A, 10', hours: '', price: '' }]);
  assert.deepEqual(d.ingredients, ['500 g de farinha']);
  assert.deepEqual(d.points, ['a']);
  assert.equal(d.copy, '', 'comando que não está na legenda não vira texto para copiar');
});

test('confere o site antes de guardar', async () => {
  const page = (status, body = '', headers = {}) => async () => new Response(body, { status, headers });
  assert.equal(await checkLink('https://example.com/', 'Playwright', page(200, '<title>Playwright</title>')), 'https://example.com/');
  assert.equal(await checkLink('https://example.com/', 'Playwright', page(200, '<title>Domínio à venda</title>')), null);
  assert.equal(await checkLink('https://example.com/', 'Playwright', page(404)), null);
  const never = async () => { throw new Error('não deveria acessar'); };
  for (const u of ['https://127.0.0.1/', 'https://localhost/', 'https://192.168.0.1/', 'file:///c:/x', 'https://example.com:8443/']) assert.equal(await checkLink(u, 'x', never), null);
  assert.equal(await checkLink('https://example.com/', 'x', page(302, '', { location: 'https://127.0.0.1/' })), null);
  assert.ok(isPrivate('10.0.0.1') && isPrivate('::1') && isPrivate('172.20.0.1') && !isPrivate('8.8.8.8'));
});

test('completa detalhes e sites uma vez só', async () => {
  const db = openDb(':memory:');
  db.upsertItems([item('AAAAA', { caption: 'Conheça a ferramenta Notion para organizar a semana inteira' }), item('BBBBB', { caption: '#tech @alguem' })]);
  for (const c of ['AAAAA', 'BBBBB']) db.setAi(c, { title: c, summary: 's', area: 'X', topics: [], entities: [{ name: 'Notion', kind: 'ferramenta', url: null }] });
  let calls = 0;
  const ask = async ({ web }) => { calls++; return { items: [web ? { n: 0, url: 'https://notion.com' } : { n: 0, points: ['p'], ordered: false, ingredients: [], places: [], copy: '', missing: '' }] }; };
  const options = { ask, check: async (u) => u, log() {} };
  await enrich(db, options);
  assert.equal(calls, 2);
  assert.match(db.item('BBBBB').details.missing, /próprio vídeo/);
  const video = buildGraph(db.items(), [], db.links()).nodes.find((n) => n.code === 'AAAAA');
  assert.deepEqual(video.entities[0], { name: 'Notion', kind: 'ferramenta', url: 'https://notion.com', direct: true });
  assert.equal(db.links()[0].key, norm('Notion'));
  await enrich(db, options);
  assert.equal(calls, 2);
});

test('ouve só vídeos com pouca informação e refaz a organização uma vez', async () => {
  const video = 'https://a.cdninstagram.com/v.mp4', long = 'x'.repeat(300);
  assert.ok(needsAudio({ transcript: null, video, caption: 'curta', details: null }));
  assert.ok(!needsAudio({ transcript: '', video, caption: 'curta', details: null }), 'já ouvido, sem fala');
  assert.ok(!needsAudio({ transcript: null, video, caption: long, details: null }));
  assert.ok(!needsAudio({ transcript: null, video: null, caption: 'curta', details: null }));

  const db = openDb(':memory:');
  db.upsertItems([item('AAAAA'), item('BBBBB')]);
  await organize(db, { ask: fakeAsk, log() {} });
  db.setTranscript('AAAAA', 'fala '.repeat(30));
  db.setTranscript('BBBBB', 'la la la');
  assert.equal((await organize(db, { ask: fakeAsk, log() {} })).total, 1);
  assert.equal((await organize(db, { ask: fakeAsk, log() {} })).total, 0);
});

test('escolhe os quadros que mostram a lista inteira', () => {
  const texts = Array.from({ length: 60 }, (_, i) => `fala${i} solta${i}`);
  ['Amelia', 'Birdman', 'Casablanca', 'Drive', 'Encanto', 'Fargo', 'Gravidade'].forEach((f, k) => { for (let i = 0; i < 3; i++) texts[k * 8 + i] = `filme ${f}`; });
  const seen = pickFrames(texts).map((i) => texts[i]).join(' ');
  for (const f of ['Amelia', 'Birdman', 'Casablanca', 'Drive', 'Encanto', 'Fargo', 'Gravidade']) assert.ok(seen.includes(f), f);
  assert.ok(pickFrames(texts).length <= 18);
  assert.deepEqual(pickFrames(['', '', '']), [0, 1, 2]);
  assert.equal(pickFrames(Array(60).fill('')).length, 9);
});

test('texto da tela refaz a organização uma vez e só se trouxer novidade', async () => {
  assert.ok(needsScreen({ screen: null, video: 'x' }) && needsScreen({ screen: null, images: ['x'] }));
  assert.ok(!needsScreen({ screen: '', video: 'x' }) && !needsScreen({ screen: null, images: [] }));
  assert.ok(!addsInfo({ screen: 'Bolo de cenoura com chocolate', caption: 'Bolo de CENOURA com chocolate quente', transcript: null }));

  const db = openDb(':memory:');
  db.upsertItems([item('AAAAA'), item('BBBBB')]);
  await organize(db, { ask: fakeAsk, log() {} });
  db.setScreen('AAAAA', '1. Zodíaco\n2. Amnésia\n3. Os Infiltrados\n4. Django Livre');
  db.setScreen('BBBBB', '');
  assert.equal((await organize(db, { ask: fakeAsk, log() {} })).total, 1);
  assert.equal((await organize(db, { ask: fakeAsk, log() {} })).total, 0);
  assert.match(buildGraph(db.items(), []).nodes.find((n) => n.code === 'AAAAA').screen, /Amnésia/);
});

test('listas longas não são cortadas', () => {
  const names = Array.from({ length: 30 }, (_, i) => `Filme ${i + 1}`);
  const d = cleanDetails({ points: names, ordered: false, ingredients: [], places: [], copy: '', missing: '' }, { caption: '' });
  assert.equal(d.points.length, 30);
});

test('pede leitura completa só enquanto faltarem as fotos dos posts', () => withApp({}, async ({ base, post }) => {
  const status = async () => (await (await fetch(`${base}/api/status`)).json()).needImages;
  await post({ account: '1', items: [item('AAAAA', { mediaType: 8 }), item('BBBBB', { mediaType: 2 })] });
  assert.equal(await status(), true);
  await post({ account: '1', items: [item('AAAAA', { mediaType: 8, images: ['https://a.cdninstagram.com/1.jpg', 'https://evil.example/2.jpg'] })] });
  assert.equal(await status(), false);
}));
