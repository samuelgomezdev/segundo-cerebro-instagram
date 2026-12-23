// Testa a extensão de verdade em um Chrome isolado, com um Instagram simulado neste computador.
// Precisa do Chrome (ou CHROME_BIN) e do openssl. Usa uma cópia da extensão em outra porta: o app pode ficar aberto.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import https from 'node:https';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../lib/db.mjs';
import { createApp } from '../server.mjs';

const dir = mkdtempSync(join(tmpdir(), 'extensao-'));
const cfg = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=www.instagram.com', '-keyout', 'k.pem', '-out', 'c.pem'];
execFileSync('openssl', cfg, { cwd: dir, stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });

const photo = (name) => ({ image_versions2: { candidates: [1440, 1080, 480].map((width) => ({ width, url: `https://a.cdninstagram.com/${name}-${width}.jpg` })) } });
const media = (code) => ({ media: { code, media_type: code === 'PAGE3A' ? 8 : 2, ...(code === 'PAGE3A' && { carousel_media: [photo('um'), photo('dois')] }), caption: { text: `Legenda ${code}` }, user: { username: 'teste' }, saved_collection_ids: ['123'] } });
let pages = [['PAGE1A', 'PAGE1B'], ['PAGE2A', 'PAGE2B'], ['PAGE3A']];
let reads = [];
const ig = https.createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
  const url = new URL(req.url, 'https://www.instagram.com');
  if (url.pathname === '/api/v1/feed/saved/posts/') {
    const p = Number(url.searchParams.get('max_id') || 0);
    reads.push({ p, cookie: req.headers.cookie ?? '', app: req.headers['x-ig-app-id'] });
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ items: pages[p].map(media), more_available: p < pages.length - 1, next_max_id: p < pages.length - 1 ? String(p + 1) : undefined }));
  }
  if (req.method === 'POST') return res.end('{}');
  res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['ds_user_id=42; Path=/; Secure', 'sessionid=falso; Path=/; Secure; HttpOnly'] });
  res.end('<body><a href="/teste/saved/viagens/123/">Viagens</a></body>');
});
await new Promise((r) => ig.listen(0, '127.0.0.1', r));

const db = openDb(':memory:');
const app = createApp({ db, dataDir: dir, autoOrganize: false });
await new Promise((ok, no) => app.on('error', no).listen(0, '127.0.0.1', ok));
const extension = join(dir, 'extension');
cpSync(join(import.meta.dirname, '..', 'extension'), extension, { recursive: true });
const background = readFileSync(join(extension, 'background.js'), 'utf8');
assert.ok(background.includes(':47800'));
writeFileSync(join(extension, 'background.js'), background.replace(':47800', `:${app.address().port}`));

const chrome = spawn(process.env.CHROME_BIN || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', `--user-data-dir=${join(dir, 'perfil')}`, '--no-first-run', '--disable-sync', '--ignore-certificate-errors',
  `--host-resolver-rules=MAP www.instagram.com:443 127.0.0.1:${ig.address().port}`,
  '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let id = 0, buf = '';
const waiting = new Map();
chrome.stdio[4].on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\0')) >= 0) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (waiting.has(m.id)) { const [ok, no] = waiting.get(m.id); waiting.delete(m.id); m.error ? no(new Error(m.error.message)) : ok(m.result); }
  }
});
const cdp = (method, params = {}, sessionId) => new Promise((ok, no) => {
  waiting.set(++id, [ok, no]);
  chrome.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
});
const until = async (what, fn, ms = 50_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await fn()) return console.log('ok:', what);
  throw new Error(`Tempo esgotado: ${what}`);
};

let failed = false;
try {
  await cdp('Extensions.loadUnpacked', { path: extension });
  const { targetId } = await cdp('Target.createTarget', { url: 'https://www.instagram.com/teste/saved/' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });

  await until('visitar os salvos dispara a primeira leitura completa', () => db.getMeta('lastFull'));
  assert.deepEqual(db.items().map((i) => i.code), pages.flat());
  assert.deepEqual(db.item('PAGE3A').images, ['um', 'dois'].map((n) => `https://a.cdninstagram.com/${n}-1080.jpg`), 'traz todas as fotos do post');
  assert.deepEqual(db.collections(), [{ id: '123', name: 'Viagens' }]);
  assert.ok(reads.every((r) => r.cookie.includes('sessionid=falso') && r.app), 'usa a sessão já aberta no navegador');

  reads = [];
  pages = [['NOVO01', 'PAGE1A'], ['PAGE1B', 'PAGE2A'], ['PAGE2B', 'PAGE3A']];
  await cdp('Runtime.evaluate', { expression: "fetch('/api/graphql', { method: 'POST', headers: { 'x-fb-friendly-name': 'usePolarisSaveMediaSaveMutation' } })" }, sessionId);
  await until('salvar um vídeo dispara a atualização', () => db.items()[0].code === 'NOVO01');
  assert.deepEqual(reads.map((r) => r.p), [0, 1], 'para na primeira página já conhecida');
  assert.equal(db.items().length, 6);
  console.log('Extensão aprovada.');
} catch (e) { failed = true; console.error(e); } finally {
  await cdp('Browser.close').catch(() => {});
  if (chrome.exitCode === null) await Promise.race([new Promise((r) => chrome.on('exit', r)), new Promise((r) => setTimeout(r, 4000))]);
  chrome.kill(); ig.close(); app.close(); ig.closeAllConnections(); app.closeAllConnections();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
