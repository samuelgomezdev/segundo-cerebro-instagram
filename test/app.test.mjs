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
import { cleanItem } from '../lib/sanitize.mjs';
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
