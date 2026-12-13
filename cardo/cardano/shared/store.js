import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';

const folder = join(process.env.LOCALAPPDATA || homedir(), 'Kado', 'shared-preprod');
const path = name => {
  if (!/^[a-z0-9-]{1,80}$/.test(name)) throw Error('Invalid record name');
  return join(folder, name + '.json');
};

export async function read(name) {
  try {
    return JSON.parse(await readFile(path(name), 'utf8'), (_, value) =>
      value && typeof value === 'object' && Object.hasOwn(value, '$integer') ? BigInt(value.$integer) : value);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function save(name, value) {
  const file = path(name);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID();
  const json = JSON.stringify(value, (_, item) => typeof item === 'bigint' ? { $integer: String(item) } : item);
  await writeFile(tmp, json, { flag: 'wx', mode: 0o600 });
  await rename(tmp, file);
}
