import { spawn } from 'node:child_process';
import http from 'node:http';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDb } from './lib/db.mjs';
import { buildGraph } from './lib/graph.mjs';
import { saveMedia } from './lib/media.mjs';
import { enrich } from './lib/enrich.mjs';
import { organize } from './lib/organize.mjs';
import { readScreens } from './lib/screen.mjs';
import { cleanCollections, cleanItem } from './lib/sanitize.mjs';
import { transcribe } from './lib/transcribe.mjs';
import { exportVault } from './lib/vault.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src https://www.instagram.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

async function readJson(req, limit = 40e6) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Envio grande demais'), { status: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks)); } catch { throw Object.assign(new Error('JSON inválido'), { status: 400 }); }
}

export function createApp({ db, dataDir, vaultDir, demo = false, autoOrganize = true, organizeFn = organize, enrichFn = enrich, transcribeFn = transcribe, screenFn = readScreens }) {
  const thumbs = join(dataDir, 'thumbs');
  const graph = () => buildGraph(db.items(), db.collections(), db.links());
  const job = { running: false, again: false, done: 0, total: 0, failed: 0, error: null };

  async function runJob() {
    if (job.running) { job.again = true; return; }
    job.running = true;
    try {
      do {
        job.again = false;
        Object.assign(job, { done: 0, total: 0, failed: 0, error: null });
        const onProgress = (p) => Object.assign(job, p);
        await transcribeFn(db, { dataDir, onProgress });
        await screenFn(db, { dataDir, onProgress });
        const first = await organizeFn(db, { onProgress });
        const last = first.stopped ? null : await enrichFn(db, { onProgress });
        job.error = last?.error ?? first.error;
        if (vaultDir) exportVault(graph(), vaultDir);
      } while (job.again);
    } catch (e) {
      job.error = e.message;
      console.error('Erro ao organizar:', e.message);
    } finally { job.running = false; }
  }

  const status = () => ({ app: 'segundo-cerebro', demo, total: db.items().length, needImages: db.items().some((i) => i.mediaType && i.mediaType !== 2 && !i.images), lastSync: db.getMeta('lastSync'), lastFull: db.getMeta('lastFull'), job });

  async function sync(body) {
    const account = String(body.account ?? '');
    if (!/^\d{1,30}$/.test(account)) return [400, { error: 'Conta não identificada' }];
    const owner = db.getMeta('account');
    // Evita misturar (ou apagar) salvos quando outra conta está logada no navegador.
    if (owner && owner !== account) return [409, { error: 'Este cérebro pertence a outra conta do Instagram.' }];
    const items = (Array.isArray(body.items) ? body.items : []).map(cleanItem).filter(Boolean);
    if (!owner) db.setMeta('account', account);
    db.saveCollections(cleanCollections(body.collections));
    const added = db.upsertItems(items);
    const removed = body.complete === true ? db.markMissing(items.map((i) => i.code)) : 0;
    const at = new Date().toISOString();
    db.setMeta('lastSync', at);
    if (body.complete === true) db.setMeta('lastFull', at);
    console.log(`Sincronizado: ${added} novos, ${removed} removidos, ${items.length} lidos`);
    const media = saveMedia(db, items, thumbs).then((r) => { if (r.failed) console.log(`${r.failed} mídias não baixadas`); });
    if (autoOrganize) media.then(runJob);
    return [200, { added, removed }];
  }

  return http.createServer(async (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    try {
      // Só atende este computador; conferir o Host impede que um site aponte um domínio para cá.
      const host = req.headers.host ?? '';
      if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return send(403, { error: 'Host não permitido' });
      const { pathname } = new URL(req.url, `http://${host}`);

      if (req.method === 'POST') {
        const origin = req.headers.origin ?? '';
        if (origin !== `http://${host}` && !/^(chrome|moz)-extension:\/\/[\w-]+$/.test(origin)) return send(403, { error: 'Origem não permitida' });
        if (demo) return send(403, { error: 'Modo demonstração' });
        if (pathname === '/api/sync') return send(...await sync(await readJson(req)));
        if (pathname === '/api/organize') { runJob(); return send(202, { ok: true }); }
        return send(404, { error: 'Não encontrado' });
      }
      if (req.method !== 'GET') return send(405, { error: 'Método não permitido' });
      if (pathname === '/api/status') return send(200, status());
      if (pathname === '/api/known') return send(200, { codes: db.items().map((i) => i.code) });
      if (pathname === '/api/graph') return send(200, { ...graph(), demo });

      const thumb = pathname.match(/^\/thumb\/([\w-]{5,40})$/);
      if (thumb) {
        const file = join(thumbs, `${thumb[1]}.jpg`);
        if (!existsSync(file)) return send(404, { error: 'Sem miniatura' });
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'max-age=86400', 'x-content-type-options': 'nosniff' });
        return createReadStream(file).pipe(res);
      }
      if (Object.hasOwn(STATIC, pathname)) {
        const file = join(ROOT, 'public', STATIC[pathname]);
        res.writeHead(200, { 'content-type': TYPES[extname(file)], 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' });
        return res.end(readFileSync(file));
      }
      send(404, { error: 'Não encontrado' });
    } catch (e) {
      if (!res.headersSent) send(e.status ?? 500, { error: e.status ? e.message : 'Erro interno' });
      if (!e.status) console.error(e);
    }
  });
}

export function loadDemo(db) {
  const demo = JSON.parse(readFileSync(join(ROOT, 'demo', 'salvos.json'), 'utf8'));
  db.saveCollections(demo.collections);
  db.upsertItems(demo.items.map(({ ai, details, ...it }) => it));
  for (const it of demo.items) { db.setAi(it.code, it.ai); if (it.details) db.setDetails(it.code, it.details); }
  (demo.links ?? []).forEach((l) => db.setLink(l.key, l.url));
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', windowsHide: true }).on('error', () => {});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const demo = process.argv.includes('--demo');
  const port = Number(process.env.PORT) || (demo ? 47801 : 47800);
  const dataDir = join(ROOT, demo ? 'demo' : 'data');
  const db = openDb(demo ? ':memory:' : join(dataDir, 'cerebro.db'));
  if (demo) loadDemo(db);
  const server = createApp({ db, dataDir, vaultDir: demo ? null : join(ROOT, 'vault'), demo });
  const url = `http://127.0.0.1:${port}`, open = process.argv.includes('--abrir');
  server.on('error', (e) => {
    // Já está aberto: só mostra a página.
    if (e.code === 'EADDRINUSE' && open) { openBrowser(url); setTimeout(() => process.exit(0), 800); return; }
    console.error(e.code === 'EADDRINUSE' ? `A porta ${port} já está em uso. O app já está aberto?` : e);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Segundo cérebro${demo ? ' (demonstração)' : ''}: ${url}`);
    if (open) { console.log('Deixe esta janela aberta. Para encerrar, feche-a.'); openBrowser(url); }
  });
}
