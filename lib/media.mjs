import { existsSync, mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isMediaUrl } from './sanitize.mjs';

async function download(url, maxBytes) {
  if (!isMediaUrl(url)) return null;
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length <= maxBytes ? buf : null;
}

export function parseSubtitles(raw) {
  const lines = raw.replace(/\r/g, '').split('\n')
    .filter((l) => l.trim() && !/^\d+$/.test(l.trim()) && !l.includes('-->') && !/^(WEBVTT|NOTE|Kind:|Language:)/.test(l))
    .map((l) => l.replace(/<[^>]+>/g, '').trim());
  return lines.filter((l, i) => l !== lines[i - 1]).join(' ');
}

// Os endereços de mídia do Instagram expiram, então miniaturas e legendas são guardadas já na sincronização.
export async function saveMedia(db, items, dir) {
  mkdirSync(dir, { recursive: true });
  const queue = [...items];
  let failed = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const it = queue.shift();
      const file = join(dir, `${it.code}.jpg`);
      try {
        if (it.thumb && !existsSync(file)) {
          const buf = await download(it.thumb, 5e6);
          if (buf) await writeFile(file, buf); else failed++;
        }
        if (it.subtitles && !db.item(it.code)?.transcript) {
          const buf = await download(it.subtitles, 2e6);
          const text = buf && parseSubtitles(buf.toString('utf8'));
          if (text) db.setTranscript(it.code, text);
        }
      } catch { failed++; }
    }
  }));
  return { failed };
}
