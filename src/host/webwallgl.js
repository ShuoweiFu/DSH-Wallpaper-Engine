/**
 * WebWallGL host bridge.
 *
 * The browser half must never touch the filesystem, and scene.pkg files can be
 * larger than a gigabyte, so this module exposes only metadata and individual
 * package entries. The table is parsed once per package and cached by mtime;
 * entry reads use positional I/O and do not load the whole archive.
 */
import { open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, relative, resolve, sep } from 'node:path';
import { weState } from './wallpaper-engine.js';

/** @typedef {{ name: string, offset: number, size: number, filePath?: string }} PkgEntry */

/** @type {Map<string, { kind: 'pkg' | 'dir', mtime: number, size: number, dataStart: number, root?: string, entries: Map<string, PkgEntry>, order: PkgEntry[] }>} */
const tableCache = new Map();
const MAX_TABLE = 64 * 1024 * 1024;
// A single texture can legitimately be tens of megabytes, but nothing in a
// wallpaper project should approach this. It protects the host from a corrupt
// or hostile table entry asking for an unbounded Buffer allocation.
const MAX_ENTRY = 512 * 1024 * 1024;
const MAX_SCENE = 16 * 1024 * 1024;
const MAX_DIR_FILES = 50_000;

const MIME = {
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.vert': 'text/plain; charset=utf-8',
  '.frag': 'text/plain; charset=utf-8',
  '.h': 'text/plain; charset=utf-8',
  '.hlsl': 'text/plain; charset=utf-8',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.ttc': 'font/collection',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.tex': 'application/octet-stream',
  '.mdl': 'application/octet-stream',
};

function mimeFor(name) {
  return MIME[extname(name).toLowerCase()] || 'application/octet-stream';
}

/**
 * Read enough of the package to parse its complete table.
 * @param {string} filePath
 */
async function readTable(filePath) {
  // Loose projects opened straight from a folder have a scene.json on disk
  // instead of a scene.pkg. Everything downstream still asks for entry names,
  // so expose the folder through the same table shape.
  if (basename(filePath).toLowerCase() === 'scene.json') return readLooseTable(filePath);
  const info = await stat(filePath);
  const cached = tableCache.get(filePath);
  if (cached && cached.kind === 'pkg' && cached.mtime === info.mtimeMs && cached.size === info.size) return cached;

  const handle = await open(filePath, 'r');
  try {
    let length = Math.min(Math.max(Number(info.size) || 0, 4096), 4 * 1024 * 1024);
    for (;;) {
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, 0);
      const parsed = parseTable(buffer.subarray(0, bytesRead));
      if (parsed) {
        // Offsets are relative to dataStart; a corrupt table must never make a
        // later read reach outside the file or ask for an absurd allocation.
        for (const entry of parsed.order) {
          if (entry.size > MAX_ENTRY) throw new Error('scene.pkg entry is too large: ' + entry.name);
          if (parsed.dataStart + entry.offset + entry.size > info.size) {
            throw new Error('scene.pkg entry points outside the package: ' + entry.name);
          }
        }
        const value = { kind: 'pkg', mtime: info.mtimeMs, size: info.size, ...parsed };
        tableCache.set(filePath, value);
        return value;
      }
      if (length >= MAX_TABLE || length >= info.size) {
        throw new Error('scene.pkg table is incomplete or too large');
      }
      length = Math.min(length * 2, MAX_TABLE, info.size);
    }
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Build a table for a loose project folder. Entry names are stored exactly as
 * the scene references them (forward slashes, case preserved for display but
 * looked up lower-case), and each entry keeps the real file path discovered by
 * walking the folder. Symlinks are resolved before a read so a link cannot
 * escape the project root.
 * @param {string} filePath
 */
async function readLooseTable(filePath) {
  const info = await stat(filePath);
  const cached = tableCache.get(filePath);
  if (cached && cached.kind === 'dir' && cached.mtime === info.mtimeMs && cached.size === info.size) return cached;
  const walkRoot = dirname(filePath);
  const root = await realpath(walkRoot);
  /** @type {Map<string, PkgEntry>} */
  const entries = new Map();
  /** @type {PkgEntry[]} */
  const order = [];
  const walk = async (dir, depth) => {
    if (depth > 12 || order.length > MAX_DIR_FILES) return;
    let rows;
    try {
      rows = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      return;
    }
    for (const row of rows) {
      if (row.name === 'node_modules' || row.name === '.git') continue;
      const full = resolve(dir, row.name);
      if (row.isDirectory()) {
        await walk(full, depth + 1);
      } else if (row.isFile()) {
        const rel = relative(root, full).split(sep).join('/');
        try {
          const fileInfo = await stat(full);
          if (fileInfo.size > MAX_ENTRY) continue;
          const entry = { name: rel, offset: 0, size: fileInfo.size, filePath: full };
          entries.set(rel.toLowerCase(), entry);
          order.push(entry);
        } catch (error) {
          // A file that vanished during the walk is simply absent.
        }
      }
    }
  };
  await walk(root, 0);
  const value = { kind: 'dir', mtime: info.mtimeMs, size: info.size, dataStart: 0, root, entries, order };
  tableCache.set(filePath, value);
  return value;
}

/**
 * @param {Buffer} buffer
 * @returns {{ dataStart: number, entries: Map<string, PkgEntry>, order: PkgEntry[] } | null}
 */
function parseTable(buffer) {
  if (buffer.length < 12) return null;
  let pointer = 0;
  const magicLength = buffer.readUInt32LE(pointer);
  pointer += 4;
  if (magicLength < 4 || magicLength > 64) return null;
  if (pointer + magicLength + 4 > buffer.length) return null;
  const magic = buffer.toString('latin1', pointer, pointer + magicLength);
  if (!/^PKGV\d+/.test(magic)) throw new Error('not a Wallpaper Engine package: ' + magic);
  pointer += magicLength;
  const count = buffer.readUInt32LE(pointer);
  pointer += 4;
  if (count > 2_000_000) throw new Error('scene.pkg entry count is implausible');
  /** @type {Map<string, PkgEntry>} */
  const entries = new Map();
  /** @type {PkgEntry[]} */
  const order = [];
  for (let index = 0; index < count; index++) {
    if (pointer + 4 > buffer.length) return null;
    const nameLength = buffer.readUInt32LE(pointer);
    pointer += 4;
    if (nameLength > 4096) throw new Error('scene.pkg entry name is implausible');
    if (pointer + nameLength + 8 > buffer.length) return null;
    const name = buffer.toString('utf8', pointer, pointer + nameLength);
    pointer += nameLength;
    const offset = buffer.readUInt32LE(pointer);
    pointer += 4;
    const size = buffer.readUInt32LE(pointer);
    pointer += 4;
    const entry = { name, offset, size };
    entries.set(name.toLowerCase(), entry);
    order.push(entry);
  }
  return { dataStart: pointer, entries, order };
}

async function findItem(id) {
  const state = await weState(false);
  const key = String(id ?? '').trim();
  if (!/^\d+$/.test(key)) return null;
  return state.items.find((item) => item.id === key && item.type === 'scene' && item.filePath) || null;
}

/**
 * List scene packages the ordinary Wallpaper Engine library already knows.
 * @param {boolean} force
 */
export async function wwglScenes(force = false) {
  const state = await weState(force);
  const items = state.items
    .filter((item) => item.type === 'scene' && item.filePath)
    .map((item) => ({ id: item.id, title: item.title, dir: item.dir, file: item.file, size: item.size, mtime: item.mtime, preview: item.preview, tags: item.tags }));
  return { ok: true, items, total: items.length };
}

/**
 * Read a single entry from a parsed package table. The package read is bounded
 * by the table's own file size; a loose entry is resolved through realpath and
 * refused when it leaves the project root.
 * @param {{ kind: 'pkg' | 'dir', dataStart: number, root?: string, order: PkgEntry[], entries: Map<string, PkgEntry> }} table
 * @param {PkgEntry} entry
 * @param {string} packagePath
 */
async function readEntry(table, entry, packagePath, offset = 0, length = entry.size) {
  if (entry.size > MAX_ENTRY) return null;
  const start = Math.max(0, Math.min(entry.size, Math.floor(Number(offset) || 0)));
  const size = Math.max(0, Math.min(entry.size - start, Math.floor(Number(length) || 0)));
  if (!size) return Buffer.alloc(0);
  let source = packagePath;
  let position = table.dataStart + entry.offset + start;
  if (table.kind === 'dir') {
    try {
      const real = await realpath(entry.filePath);
      if (table.root && real !== table.root && !real.startsWith(table.root + sep)) return null;
      source = real;
    } catch (error) {
      return null;
    }
    position = start;
  }
  const handle = await open(source, 'r');
  try {
    const data = Buffer.allocUnsafe(size);
    const { bytesRead } = await handle.read(data, 0, size, position);
    if (bytesRead !== size) return null;
    return data;
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Return the scene JSON plus a directory of package entries. The renderer asks
 * for each asset by name afterwards, so opening a 1.5 GB package still transfers
 * only what the scene actually uses.
 * @param {string} id
 */
export async function wwglManifest(id) {
  const item = await findItem(id);
  if (!item) return { ok: false, error: 'scene wallpaper not found' };
  const table = await readTable(item.filePath);
  const sceneEntry = table.entries.get('scene.json');
  if (!sceneEntry) return { ok: false, error: 'project has no scene.json' };
  if (sceneEntry.size > MAX_SCENE) return { ok: false, error: 'scene.json is too large' };
  const sceneBuffer = await readEntry(table, sceneEntry, item.filePath);
  if (!sceneBuffer) return { ok: false, error: 'could not read scene.json' };
  let scene;
  try {
    scene = JSON.parse(sceneBuffer.toString('utf8'));
  } catch (error) {
    return { ok: false, error: 'scene.json is not valid JSON: ' + String(error?.message || error) };
  }
  const entries = table.order.map((entry) => ({ path: entry.name, size: entry.size, type: mimeFor(entry.name) }));
  return { ok: true, id: item.id, title: item.title, filePath: item.filePath, size: table.size, scene, entries };
}

/**
 * Read one entry. Names are looked up in the parsed table, never joined onto a
 * filesystem path, so a crafted name cannot escape the package.
 * @param {string} id
 * @param {string} path
 */
export async function wwglEntry(id, path) {
  return wwglEntryRange(id, path, 0, Number.MAX_SAFE_INTEGER);
}

/**
 * Read a bounded slice of one entry. The model probe needs the first few bytes
 * of a multi-megabyte .mdl file; without this path the browser would have to
 * download the whole model just to discover it is not JSON.
 * @param {string} id
 * @param {string} path
 * @param {number} offset
 * @param {number} length
 */
export async function wwglEntryRange(id, path, offset, length) {
  const item = await findItem(id);
  if (!item) return null;
  const table = await readTable(item.filePath);
  const entry = table.entries.get(String(path ?? '').replace(/^\/+/, '').toLowerCase());
  if (!entry) return null;
  const data = await readEntry(table, entry, item.filePath, offset, length);
  if (data === null) return null;
  return { data, name: entry.name, mime: mimeFor(entry.name), size: entry.size };
}

/** Drop parsed tables for packages that disappeared or changed. */
export function invalidateWwgl() {
  tableCache.clear();
}
