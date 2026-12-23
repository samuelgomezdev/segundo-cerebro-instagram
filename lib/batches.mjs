import { AiUnavailable } from './ai.mjs';

export const chunk = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

// Processa lotes em paralelo. Sem login ou sem limite de uso, para tudo e deixa o resto na fila.
export async function runBatches(batches, { parallel = 3, work, onFail = () => {}, onStep = () => {} }) {
  const queue = [...batches];
  let error = null, stop = false;
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (queue.length && !stop) {
      const batch = queue.shift();
      try { await work(batch); } catch (e) {
        error = e.message;
        if (e instanceof AiUnavailable) stop = true; else onFail(batch);
      }
      onStep(error);
    }
  }));
  return { error, stopped: stop };
}
