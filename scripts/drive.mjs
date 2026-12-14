// File sources for the shapefile builders: a Google Drive folder tree read
// with the service account, or a local directory tree with the same layout.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const FOLDERS_PER_QUERY = 50;

const md5 = data => createHash('md5').update(data).digest('hex');

export function driveSource(token) {
  const get = async (url) => {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Drive ${url.split('?')[0]}: HTTP ${res.status} ${await res.text()}`);
    return res;
  };
  const query = async (q, extra = {}) => {
    const files = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({
        q,
        fields: 'nextPageToken, incompleteSearch, files(id, name, mimeType, parents, md5Checksum, createdTime, modifiedTime)',
        pageSize: '1000',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        ...extra,
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await (await get(`${DRIVE_API}?${params}`)).json();
      if (page.incompleteSearch) throw new Error('Drive returned an incomplete file list');
      files.push(...page.files.map(f => ({ ...f, isFolder: f.mimeType === FOLDER_MIME })));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
  };
  return {
    list: folderId => query(`'${folderId}' in parents and trashed = false`),
    // Everything below the given folders, as folder id → its files. Asks for
    // many folders at once: one request per folder takes minutes.
    async tree(rootIds) {
      const children = new Map(rootIds.map(id => [id, []]));
      let level = rootIds;
      while (level.length) {
        const batches = [];
        for (let i = 0; i < level.length; i += FOLDERS_PER_QUERY) batches.push(level.slice(i, i + FOLDERS_PER_QUERY));
        // Without corpora=allDrives, a query naming several shared-drive
        // folders returns no files and no error.
        const found = (await Promise.all(batches.map(ids => query(
          `(${ids.map(id => `'${id}' in parents`).join(' or ')}) and trashed = false`,
          { corpora: 'allDrives' },
        )))).flat();
        for (const f of found) {
          for (const parent of f.parents) children.get(parent)?.push(f);
          if (f.isFolder) children.set(f.id, []);
        }
        level = found.filter(f => f.isFolder).map(f => f.id);
      }
      return children;
    },
    async download(file) {
      return Buffer.from(await (await get(`${DRIVE_API}/${file.id}?alt=media&supportsAllDrives=true`)).arrayBuffer());
    },
  };
}

// Same interface as driveSource; ids are paths.
export function localSource() {
  return {
    async tree(dirs) {
      const children = new Map();
      for (const queue = [...dirs]; queue.length;) {
        const dir = queue.shift();
        const files = await this.list(dir);
        children.set(dir, files);
        queue.push(...files.filter(f => f.isFolder).map(f => f.id));
      }
      return children;
    },
    async list(dir) {
      const entries = await readdir(dir, { withFileTypes: true });
      return Promise.all(entries.filter(e => !e.name.startsWith('.')).map(async e => {
        const s = await stat(join(dir, e.name));
        return {
          id: join(dir, e.name),
          name: e.name,
          isFolder: e.isDirectory(),
          createdTime: s.birthtime.toISOString(),
          modifiedTime: s.mtime.toISOString(),
        };
      }));
    },
    download: file => readFile(file.id),
  };
}

// Wraps a source so each file's contents are downloaded once and then read from
// `dir`, named by checksum. prune() drops files the last build didn't use.
export function cachedSource(source, dir) {
  const used = new Set();
  return {
    ...source,
    downloads: 0,
    async download(file) {
      if (!file.md5Checksum) return source.download(file);
      const path = join(dir, file.md5Checksum);
      used.add(file.md5Checksum);
      const cached = await readFile(path).catch(() => null);
      if (cached && md5(cached) === file.md5Checksum) return cached;
      const data = await source.download(file);
      this.downloads++;
      // Replaced on Drive since it was listed: stop, the next run lists it again.
      if (md5(data) !== file.md5Checksum) throw new Error(`${file.name}: contents don't match the Drive checksum`);
      await mkdir(dir, { recursive: true });
      await writeFile(path, data);
      return data;
    },
    async prune() {
      for (const name of await readdir(dir).catch(() => [])) {
        if (!used.has(name)) await rm(join(dir, name));
      }
    },
  };
}
