import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

export async function atomicJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
    await rename(temporary, file);
  } catch (error) { throw new Error('Could not save your selection. Please try again.', { cause: error }); }
}

export function createSelectionStore(file, write = atomicJson) {
  let queue = Promise.resolve();
  return {
    read: () => queue.then(() => readJson(file, { version: 1, removed: [] })),
    update(id, selected) {
      const operation = queue.then(async () => {
        const current = await readJson(file, { version: 1, removed: [] });
        const removed = new Set(current.removed.map(String));
        if (selected) removed.delete(String(id)); else removed.add(String(id));
        const next = { version: 1, removed: [...removed], updatedAt: new Date().toISOString() };
        await write(file, next);
        return next;
      });
      queue = operation.catch(() => {});
      return operation;
    },
  };
}
