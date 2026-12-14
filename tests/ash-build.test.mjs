// Runs scripts/build-ash-deposits.mjs against a fake Drive (fake-drive.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/build-ash-deposits.mjs', import.meta.url));
const FAKE_DRIVE = new URL('./fake-drive.mjs', import.meta.url).href;
const KANLAON = readFileSync(SCRIPT, 'utf8').match(/Kanlaon: '([^']+)'/)[1];

const KEY = JSON.stringify({
  client_email: 'test@example.com',
  token_uri: 'https://token.test/',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
});

// ── Sample Ash3d shapefile: one contour ─────────────────────────────────────

function makeShp() {
  const points = [[123, 10], [123.1, 10], [123.1, 10.1], [123, 10]];
  const body = Buffer.alloc(48 + points.length * 16);
  body.writeInt32LE(3, 0); // PolyLine
  body.writeInt32LE(1, 36); // parts
  body.writeInt32LE(points.length, 40);
  points.forEach(([x, y], i) => {
    body.writeDoubleLE(x, 48 + i * 16);
    body.writeDoubleLE(y, 56 + i * 16);
  });
  const head = Buffer.alloc(8);
  head.writeInt32BE(1, 0);
  head.writeInt32BE(body.length / 2, 4);
  return Buffer.concat([Buffer.alloc(100), head, body]);
}

function makeDbf(row) {
  const WIDTH = 30;
  const names = Object.keys(row);
  const head = Buffer.alloc(32 + names.length * 32 + 1);
  head.writeUInt32LE(1, 4);
  head.writeUInt16LE(head.length, 8);
  head.writeUInt16LE(1 + names.length * WIDTH, 10);
  names.forEach((name, i) => {
    head.write(name, 32 + i * 32, 'latin1');
    head.write(typeof row[name] === 'number' ? 'N' : 'C', 43 + i * 32, 'latin1');
    head[48 + i * 32] = WIDTH;
  });
  head[head.length - 1] = 0x0d;
  return Buffer.concat([head, Buffer.from(` ${names.map(n => String(row[n]).padEnd(WIDTH)).join('')}`, 'latin1')]);
}

// A run uploaded as a subfolder. `value` is the contour's thickness in mm.
function makeRun(id, plumeKm, { value = plumeKm, uploaded = '2026-12-01T00:00:00.000Z' } = {}) {
  const file = (name, data) => ({
    id: `${id}-${name}`, parent: id, name,
    createdTime: uploaded, modifiedTime: uploaded,
    md5Checksum: createHash('md5').update(data).digest('hex'),
    content: data.toString('base64'),
  });
  return [
    { id, parent: KANLAON, name: `Kanlaon-12-01-2026-8AM-${plumeKm}KM-shp`, createdTime: uploaded, modifiedTime: uploaded },
    file('depothik.shp', makeShp()),
    file('depothik.dbf', makeDbf({
      VOLC: 'Kanlaon', VAR: 'Final Deposit Thickness', VALUE: value, UNITS: 'mm', INDEX: 0,
      E_STIME: '2026-12-01T00:00:00Z', 'RUN DATE': '2026-12-01T00:00:00Z',
    })),
  ];
}

// ── Running the build ───────────────────────────────────────────────────────

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ash-build-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const data = join(dir, 'data');
  const cache = join(dir, 'cache');
  const drive = join(dir, 'drive.json');
  const log = join(dir, 'log');
  return {
    cacheFiles: join(cache, 'files'),
    models: () => readdirSync(join(data, 'ash')).sort(),
    manifest: () => readFileSync(join(data, 'ash_deposits.json'), 'utf8'),
    model: name => JSON.parse(readFileSync(join(data, 'ash', name), 'utf8')),
    removeModel: name => rmSync(join(data, 'ash', name)),
    build(files, ...args) {
      writeFileSync(drive, JSON.stringify(files));
      writeFileSync(log, '');
      const run = spawnSync(process.execPath, ['--import', FAKE_DRIVE, SCRIPT, ...args], {
        encoding: 'utf8',
        env: { ...process.env, GDRIVE_SA_KEY: KEY, ASH_DATA_DIR: data, ASH_CACHE_DIR: cache, FAKE_DRIVE: drive, FAKE_DRIVE_LOG: log },
      });
      const requests = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
      return {
        ok: run.status === 0,
        output: run.stdout + run.stderr,
        downloads: requests.flatMap(r => r.download ?? []).sort(),
      };
    },
    buildOk(files, ...args) {
      const result = this.build(files, ...args);
      assert.ok(result.ok, result.output);
      return result;
    },
  };
}

const modelName = plumeKm => `kanlaon_20261201_8am_${plumeKm}km.geojson`;
const two = [...makeRun('a', 2), ...makeRun('b', 3)];

test('publishes every run found across several folders', t => {
  const site = setup(t);
  site.buildOk(two);
  assert.deepEqual(site.models(), [modelName(2), modelName(3)]);
  assert.equal(JSON.parse(site.manifest()).models.Kanlaon.length, 2);
  assert.equal(site.model(modelName(2)).features[0].properties.VALUE, 2);
});

test('stops without downloading when nothing changed', t => {
  const site = setup(t);
  site.buildOk(two);
  const { output, downloads } = site.buildOk(two);
  assert.match(output, /no changes/);
  assert.deepEqual(downloads, []);
});

test('downloads only the new run', t => {
  const site = setup(t);
  site.buildOk(two);
  const { downloads } = site.buildOk([...two, ...makeRun('c', 4)]);
  assert.ok(downloads.length > 0 && downloads.every(id => id.startsWith('c-')), downloads.join());
  assert.deepEqual(site.models(), [modelName(2), modelName(3), modelName(4)]);
});

test('restores a missing model although Drive is unchanged', t => {
  const site = setup(t);
  site.buildOk(two);
  site.removeModel(modelName(2));
  site.buildOk(two);
  assert.deepEqual(site.models(), [modelName(2), modelName(3)]);
});

test('refuses to publish when a folder looks empty', t => {
  const site = setup(t);
  site.buildOk(two);
  const before = site.manifest();
  const { ok, output } = site.build([]);
  assert.equal(ok, false);
  assert.match(output, /Kanlaon would drop from 2 to 0 models/);
  assert.equal(site.manifest(), before);
  assert.deepEqual(site.models(), [modelName(2), modelName(3)]);
});

test('--allow-removals publishes an intended deletion', t => {
  const site = setup(t);
  site.buildOk(two);
  site.buildOk(makeRun('a', 2), '--allow-removals');
  assert.deepEqual(site.models(), [modelName(2)]);
});

test('uses the newest upload of the same run, whatever the listing order', t => {
  const older = makeRun('old', 2, { value: 10 });
  const newer = makeRun('new', 2, { value: 20, uploaded: '2026-12-02T00:00:00.000Z' });
  for (const files of [[...older, ...newer], [...newer, ...older]]) {
    const site = setup(t);
    site.buildOk(files);
    assert.equal(site.model(modelName(2)).features[0].properties.VALUE, 20);
  }
});

test('downloads a damaged cache file again', t => {
  const site = setup(t);
  site.buildOk(two);
  const dbf = two.find(f => f.id === 'a-depothik.dbf');
  const cached = join(site.cacheFiles, dbf.md5Checksum);
  assert.ok(existsSync(cached));
  writeFileSync(cached, 'damaged');
  const { downloads } = site.buildOk(two, '--force');
  assert.deepEqual(downloads, [dbf.id]);
  assert.equal(site.model(modelName(2)).features[0].properties.VALUE, 2);
});
