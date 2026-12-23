import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const extension = new URL('../extension/', import.meta.url);
const MARKUP = '"><img src=x onerror=alert(1)>';
const SCRIPT_LINK = 'javascript:alert(1)';

const hostileListing = (outcome) => ({
  outcome, date: MARKUP, kind: MARKUP, round: 2, starting_price_pln: 100000, final_price_pln: 1, area_m2: 50,
  unsold_reason: MARKUP, source_pdf: SCRIPT_LINK, detail_url: SCRIPT_LINK, wadium_deadline: MARKUP, viewing_date: MARKUP,
});
const property = {
  key: `gliwice|${MARKUP}|1|`, city: 'gliwice', street: MARKUP, street_norm: MARKUP, building: '1', apt: null, kind: MARKUP, area_m2: 50,
  listings: [hostileListing('unsold'), hostileListing('archived'), hostileListing('sold'), hostileListing('active')],
};
const payload = {
  properties: { properties: [property] },
  active: { listings: [{ ...hostileListing('active'), auction_date: `9${MARKUP}`, address_raw: MARKUP, address: { key: property.key } }] },
  meta: {}, fetched_at: 0,
};
const watchlist = { [property.key]: { addr: MARKUP, detail_url: SCRIPT_LINK }, 'gliwice|gone|1|': { addr: MARKUP, detail_url: SCRIPT_LINK } };

function fakeDocument(written) {
  const byName = new Map();
  const element = () => {
    const children = new Map();
    let html = '';
    return {
      dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
      get innerHTML() { return html; },
      set innerHTML(value) { html = value; written.push(value); },
      querySelector(selector) {
        if (!children.has(selector)) children.set(selector, element());
        return children.get(selector);
      },
      querySelectorAll: () => [], addEventListener() {}, appendChild() {}, insertBefore() {}, remove() {},
    };
  };
  return {
    body: element(), documentElement: element(), createElement: element, querySelectorAll: () => [],
    getElementById(id) {
      if (!byName.has(id)) byName.set(id, Object.assign(element(), { value: id === 'filter-search' ? '' : 'all' }));
      return byName.get(id);
    },
  };
}

async function writtenBy(scripts) {
  const written = [];
  const chrome = {
    runtime: { sendMessage: async () => ({ ok: true, payload: structuredClone(payload) }) },
    storage: { local: { async get(key) { return key === 'watchlist' ? { watchlist } : {}; }, async set() {} }, onChanged: { addListener() {} } },
    tabs: { create() {} },
  };
  const context = vm.createContext({
    chrome, URL, Intl, console: { log() {}, warn(...args) { throw new Error(args.join(' ')); } }, setTimeout, clearTimeout, structuredClone,
    navigator: { language: 'pl' }, location: { hostname: 'zgm-gliwice.pl', pathname: '/x', href: 'https://zgm-gliwice.pl/x' },
    document: fakeDocument(written),
  });
  context.window = context;
  for (const name of scripts) vm.runInContext(readFileSync(new URL(name, extension), 'utf8'), context);
  return { written, context };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

function assertInert(written) {
  const html = written.join('\n');
  assert.ok(html.includes('&lt;img'), 'the hostile text is shown as text');
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /(?:href|data-url)="javascript:/);
}

test('the popup shows markup in the data as text', async () => {
  const { written } = await writtenBy(['i18n.js', 'safe-html.js', 'watchlist.js', 'popup.js']);
  await settle();
  assertInert(written);
});

test('the archive page shows markup in the data as text', async () => {
  const { written } = await writtenBy(['i18n.js', 'safe-html.js', 'archive.js']);
  await settle();
  assertInert(written);
});

test('the panel and the tooltip on the city page show markup in the data as text', async () => {
  for (const isDetail of [true, false]) {
    const { written, context } = await writtenBy(['i18n.js', 'safe-html.js', 'watchlist.js']);
    const address = { key: `${MARKUP}|1|` };
    context.ZGM_SITES = {
      findFor: () => ({
        city: 'gliwice', isListingIndex: () => !isDetail, isDetail: () => isDetail,
        detailAddress: () => ({ address, addressRaw: MARKUP }), injectTarget: () => null,
        collectCards: () => [{ element: context.document.createElement('div'), address }],
      }),
    };
    vm.runInContext(readFileSync(new URL('content.js', extension), 'utf8'), context);
    await settle();
    assertInert(written);
  }
});

test('only http and https links are kept', async () => {
  const { context } = await writtenBy(['safe-html.js']);
  assert.equal(context.ZGM_HTML.safeHref('https://zgm-gliwice.pl/a.pdf'), 'https://zgm-gliwice.pl/a.pdf');
  for (const link of [SCRIPT_LINK, 'data:text/html,x', '', null]) assert.equal(context.ZGM_HTML.safeHref(link), '');
});
