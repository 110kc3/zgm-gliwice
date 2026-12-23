import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const extension = new URL('../extension/', import.meta.url);
const HOUR = 3600_000;
const ALARM = 'zgm-watchlist-check';
const CACHE = 'cache:v2:gliwice:merged';
const STARRED = 'gliwice|kozielska|62|3';
const SEEN = { auction_date: '2027-01-25', starting_price_pln: 90000 };

const dataset = (extra = {}) => ({
  properties: { properties: [{ key: 'kozielska|62|3', listings: [{ outcome: 'active', date: SEEN.auction_date, starting_price_pln: SEEN.starting_price_pln }], ...extra }] },
  active: { listings: [], wykaz: [] },
  meta: { generated_at: '2026-12-20T00:00:00Z' },
});

function startWorker({ storage = {}, alarms = {}, remote = dataset(), online = true } = {}) {
  const handlers = {};
  const createdAlarms = [];
  const notifications = [];
  const event = (name) => ({ addListener: (handler) => { handlers[name] = handler; } });
  const chrome = {
    storage: {
      local: {
        async get(key) { return key in storage ? { [key]: structuredClone(storage[key]) } : {}; },
        async set(values) { Object.assign(storage, structuredClone(values)); },
      },
      onChanged: event('changed'),
    },
    runtime: { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message') },
    alarms: {
      onAlarm: event('alarm'),
      async get(name) { return alarms[name]; },
      async create(name, options) { alarms[name] = options; createdAlarms.push(options); },
    },
    notifications: { onClicked: event('clicked'), async create(id) { notifications.push(id); }, clear() {} },
    tabs: { create() {} },
  };
  const network = { online };
  const context = vm.createContext({
    chrome, Intl, console: { warn() {} },
    fetch: async (url) => {
      if (!network.online) throw new Error('offline');
      return { ok: true, json: async () => structuredClone(remote[/(\w+)\.json$/.exec(url)[1]]) };
    },
  });
  const load = (name) => vm.runInContext(readFileSync(new URL(name, extension), 'utf8'), context);
  context.importScripts = (...names) => names.forEach(load);
  load('background.js');
  return { handlers, storage, createdAlarms, notifications, network, run: (code) => vm.runInContext(code, context) };
}

const watched = (entry = {}) => ({ [STARRED]: { addr: 'Kozielska 62/3', last_seen_active: null, ...entry } });

test('a failed download keeps the last data and the seen state of a star', async () => {
  const worker = startWorker({ storage: { watchlist: watched({ last_seen_active: SEEN }), 'watchlist:migrated_v2': true } });
  await worker.run('getOrFetch(true)');
  const saved = structuredClone(worker.storage[CACHE]);
  worker.network.online = false;
  await worker.run('runWatchlistCheck()');
  assert.deepEqual(worker.storage[CACHE], saved);
  assert.deepEqual(worker.storage.watchlist[STARRED].last_seen_active, SEEN);
  assert.equal(worker.storage['watchlist:last_check_at'], undefined);
  const shown = await worker.run('getOrFetch(true)');
  assert.equal(shown.properties.properties.length, 1);
  worker.network.online = true;
  await worker.run('runWatchlistCheck()');
  assert.equal(worker.notifications.length, 0, 'the same auction is not announced again');
});

test('a failed first download is reported and nothing empty is saved', async () => {
  const worker = startWorker({ online: false });
  await assert.rejects(worker.run('getOrFetch(false)'));
  assert.equal(worker.storage[CACHE], undefined);
});

test('an empty dataset saved by an older version is not served', async () => {
  const empty = { fetched_at: Date.now(), data: { properties: { properties: [] }, active: { listings: [] }, meta: { per_city: {} } } };
  const worker = startWorker({ storage: { [CACHE]: empty } });
  assert.equal((await worker.run('getOrFetch(false)')).properties.properties.length, 1);
});

test('a browser start does not reset an alarm that already counts down', async () => {
  const worker = startWorker({
    storage: { 'watchlist:last_check_at': Date.now() - HOUR, watchlist: watched() },
    alarms: { [ALARM]: { periodInMinutes: 240 } },
  });
  await worker.handlers.startup();
  await worker.handlers.installed();
  assert.equal(worker.createdAlarms.length, 0);
  assert.equal(worker.notifications.length, 0);
});

test('a browser start runs the check when the last one is older than four hours', async () => {
  const worker = startWorker({
    storage: { 'watchlist:last_check_at': Date.now() - 5 * HOUR, watchlist: watched() },
    alarms: { [ALARM]: { periodInMinutes: 240 } },
  });
  await worker.handlers.startup();
  assert.equal(worker.notifications.length, 1);
  assert.ok(Date.now() - worker.storage['watchlist:last_check_at'] < HOUR);
});

test('a lost alarm is created again for the remaining time', async () => {
  const worker = startWorker({ storage: { 'watchlist:last_check_at': Date.now() - 3 * HOUR } });
  await worker.handlers.startup();
  const [alarm] = worker.createdAlarms;
  assert.ok(alarm.delayInMinutes > 59 && alarm.delayInMinutes <= 60);
});

test('a star saved under a corrected key moves to the current key', async () => {
  const worker = startWorker({
    storage: { watchlist: { 'gliwice|kozielskiej|62|3': { addr: 'Kozielskiej 62/3', last_seen_active: SEEN } }, 'watchlist:migrated_v2': true },
    remote: dataset({ legacy_keys: ['kozielskiej|62|3'] }),
  });
  await worker.run('runWatchlistCheck()');
  assert.deepEqual(Object.keys(worker.storage.watchlist), [STARRED]);
  assert.equal(worker.notifications.length, 0);
});

test('the auction that is open when the user adds the star is not reported as new', async () => {
  const remote = dataset();
  const worker = startWorker({ storage: { 'watchlist:migrated_v2': true }, remote });
  const star = (listing) => worker.run(`ZGM_WATCH.watch('${STARRED}', { addr: 'Kozielska 62/3', current_auction: ZGM_WATCH.currentAuction({ listings: [${JSON.stringify(listing)}] }) })`);
  const [listing] = remote.properties.properties[0].listings;
  delete listing.starting_price_pln;
  await star(listing);
  await worker.run('runWatchlistCheck()');
  assert.equal(worker.notifications.length, 0);
  listing.starting_price_pln = 80000;
  await worker.run('runWatchlistCheck()');
  await worker.run('runWatchlistCheck()');
  assert.equal(worker.notifications.length, 1);
});
