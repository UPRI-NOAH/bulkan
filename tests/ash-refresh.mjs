// Checks that an open page picks up new ash simulations without disturbing
// what the user is looking at. Expects frontend/ to be served at BASE_URL.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.BASE_URL || 'http://localhost:8082';

function model(day, plumeKm, runDate = `${day}T00:00:00Z`) {
  const set = `kanlaon_${day.replaceAll('-', '')}`;
  const id = `${set}_8am_${plumeKm}km`;
  return {
    id, title: `${day} ${plumeKm}km`, eruptionStart: `${day}T00:00:00Z`, runDate,
    scenario: { set, setTitle: day, date: day, time: '8AM', plumeKm },
    url: `./data/ash/${id}.geojson`,
  };
}
const geojson = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: { VALUE: 1, UNITS: 'mm' },
    geometry: { type: 'LineString', coordinates: [[123, 10.3], [123.3, 10.3], [123.3, 10.6], [123, 10.3]] },
  }],
};

const browser = await chromium.launch();

async function scenario(name, run) {
  const page = await browser.newPage();
  const site = { models: [model('2026-12-01', 2), model('2026-12-01', 4)], downloads: [], failing: false, hold: null };
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.clock.install();
  await page.route('**/data/ash_deposits.json', r => r.fulfill({ json: { models: { Kanlaon: site.models, Mayon: [], Taal: [] } } }));
  await page.route('**/data/ash/*.geojson', async r => {
    site.downloads.push(r.request().url().split('/').pop());
    if (site.hold) await site.hold;
    return site.failing ? r.fulfill({ status: 404 }) : r.fulfill({ json: geojson });
  });
  await page.goto(base, { waitUntil: 'networkidle' });
  const title = text => page.waitForFunction(t => document.getElementById('ash-deposit-title').textContent.includes(t), text.toUpperCase(), { polling: 50, timeout: 5000 });
  const minute = async () => {
    const manifest = page.waitForResponse('**/data/ash_deposits.json');
    await page.clock.runFor(60_000);
    await manifest;
    await page.waitForLoadState('networkidle');
    await new Promise(r => setTimeout(r, 200));
  };
  // Survives only if the school list and map aren't redrawn.
  const mark = () => page.evaluate(() => { document.querySelector('#ash-deposit-schools > *').dataset.mark = '1'; });
  const marked = () => page.evaluate(() => !!document.querySelector('#ash-deposit-schools [data-mark]'));
  const plumes = () => page.locator('#ash-scenario-plume button').allTextContents();
  await page.evaluate(() => window.selectVol('Kanlaon')).catch(() => {});
  await title('2026-12-01');
  await page.waitForLoadState('networkidle');
  site.downloads.length = 0;
  await run({ page, site, title, minute, mark, marked, plumes });
  assert.deepEqual(errors, []);
  await page.close();
  console.log(`ok - ${name}`);
}

try {
  await scenario('nothing new: no redraw', async ({ site, minute, mark, marked }) => {
    await mark();
    await minute();
    assert.ok(await marked());
    assert.deepEqual(site.downloads, []);
  });

  await scenario('new plume height on the same date is added without a redraw', async ({ site, minute, mark, marked, plumes, title }) => {
    await mark();
    site.models = [...site.models, model('2026-12-01', 6), model('2026-12-01', 7), model('2026-12-01', 8)];
    await minute();
    assert.deepEqual(await plumes(), ['2 KM', '4 KM', '6 KM', '7 KM', '8 KM']);
    assert.ok(await marked());
    await title('2026-12-01 4km');
  });

  await scenario('moves to a new date when none was picked', async ({ site, minute, title }) => {
    site.models = [model('2026-12-02', 2), ...site.models];
    await minute();
    await title('2026-12-02 2km');
  });

  await scenario('stays on a picked date, and an open calendar stays open', async ({ page, site, minute, mark, marked, title }) => {
    await page.click('#ash-calendar-trigger');
    await page.click('[data-date="2026-12-01"]');
    await page.waitForLoadState('networkidle');
    await title('2026-12-01 4km');
    await page.click('#ash-calendar-trigger');
    await mark();
    site.models = [model('2026-12-02', 2), ...site.models];
    await minute();
    await title('2026-12-01 4km');
    assert.ok(await marked());
    assert.ok(await page.isVisible('#ash-calendar-pop button[data-date="2026-12-02"]'));
  });

  await scenario('a corrected run is downloaded again', async ({ site, minute, marked, mark }) => {
    await mark();
    site.models = [site.models[0], model('2026-12-01', 4, '2026-12-03T00:00:00Z')];
    await minute();
    assert.deepEqual(site.downloads, ['kanlaon_20261201_8am_4km.geojson']);
    assert.ok(!await marked());
  });

  await scenario('a failed download keeps the map up and is retried', async ({ page, site, minute, marked, mark, title }) => {
    await mark();
    site.failing = true;
    site.models = [model('2026-12-02', 2), ...site.models];
    await minute();
    await title('2026-12-01 4km');
    assert.ok(await marked());
    assert.ok(await page.isVisible('#ash-deposit-body'));
    site.failing = false;
    await minute();
    await title('2026-12-02 2km');
  });

  await scenario("a refresh doesn't undo a click that is still loading", async ({ page, site, title }) => {
    let release;
    site.hold = new Promise(r => { release = r; });
    await page.click('#ash-scenario-plume button[data-value="2"]');
    site.models = [...site.models, model('2026-12-01', 6)];
    const manifest = page.waitForResponse('**/data/ash_deposits.json');
    await page.clock.runFor(60_000);
    await manifest;
    release();
    await title('2026-12-01 2km');
    await page.waitForLoadState('networkidle');
    await title('2026-12-01 2km');
  });

  await scenario('a hidden tab waits, then checks when shown again', async ({ page, site, title }) => {
    const setHidden = hidden => page.evaluate(h => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await setHidden(true);
    site.models = [model('2026-12-02', 2), ...site.models];
    await page.clock.runFor(180_000);
    await title('2026-12-01');
    await setHidden(false);
    await title('2026-12-02 2km');
  });
} finally {
  await browser.close();
}
