import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRateService } from '../backend/rates.js';
import { createApp } from '../backend/server.js';
import { openStore } from '../backend/store.js';
import { convert, toMinor, totals } from '../frontend/assets/js/money.js';

const exchange = { date: '2026-11-29', eur: { EUR: 1, USD: 1.1, RWF: 1650 } };

test('monthly and yearly estimates preserve billing cycles and handle unavailable rates', () => {
  const subscriptions = [
    { currency: 'USD', amountMinor: 1200, cycle: 'monthly' },
    { currency: 'EUR', amountMinor: 1200, cycle: 'yearly' },
    { currency: 'RWF', amountMinor: 0, cycle: 'monthly' },
    { currency: null, amountMinor: null, cycle: 'monthly' },
  ];
  assert.equal(convert(1, 'USD', 'RWF', exchange), 1500);
  assert.deepEqual(totals(subscriptions, 'RWF', exchange, 'monthly'), { amount: 19650, missing: 1 });
  assert.deepEqual(totals(subscriptions, 'RWF', exchange, 'yearly'), { amount: 235800, missing: 1 });
  assert.deepEqual(totals(subscriptions.slice(0, 2), 'RWF', null, 'monthly'), { amount: null, missing: 2 });
  assert.deepEqual(totals(subscriptions, 'USD', null, 'monthly'), { amount: 12, missing: 3 });
  assert.deepEqual(totals([], 'RWF', null, 'monthly'), { amount: 0, missing: 0 });
  assert.equal(toMinor('12,5', 'EUR'), 1250);
  assert.equal(toMinor('100000', 'RWF'), 100000);
  assert.throws(() => toMinor('2.5', 'RWF'));
});

test('dated feed updates stale data and an outage preserves rates across a database restart', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'buji-rates-'));
  const path = join(directory, 'buji.sqlite');
  let store = openStore(path);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true });
  });

  const feed = (date, usd, rwf) => new Response(JSON.stringify({ date, eur: { usd, rwf } }));
  const attempts = [];
  const getRates = createRateService(store, async url => {
    attempts.push(url);
    if (url.includes('pages.dev')) return feed('2026-11-28', 1.2, 1600);
    return feed(exchange.date, exchange.eur.USD, exchange.eur.RWF);
  }, () => Date.parse('2026-11-29T12:00:00Z'));
  assert.deepEqual(await getRates(), { rates: exchange, status: 'current' });
  assert.equal(attempts.length, 2);
  assert.match(attempts[1], /@2026-11-29\/v1\/currencies\/eur\.json$/);
  store.close();
  store = openStore(path);

  let outageAttempts = 0;
  const offline = createRateService(store, async () => {
    outageAttempts++;
    throw new Error('Network offline');
  }, () => Date.parse('2026-11-30T12:00:00Z'));
  assert.deepEqual(await offline(), { rates: exchange, status: 'cached' });
  assert.deepEqual(await offline(), { rates: exchange, status: 'cached' });
  assert.equal(outageAttempts, 2);
  store.saveRates({ date: '2026-11-28', usd: 1, rwf: 1000 });
  assert.deepEqual(store.getRates(), exchange);
});

test('protected API saves subscriptions, budget and scenario, and exports them', async t => {
  const store = openStore(':memory:');
  const appOrigin = 'https://buji.haguma.com';
  const ingressKey = 'a-private-key-used-in-this-test-only';
  const server = createApp({ store, getRates: async () => ({ rates: exchange, status: 'current' }), appOrigin, ingressKey });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const authorized = { headers: { 'X-Buji-Ingress-Key': ingressKey } };
  const planner = await fetch(`${base}/planner`, authorized);
  assert.equal(planner.status, 200);
  assert.match(planner.headers.get('Content-Type'), /^text\/html/);
  assert.match(await planner.text(), /id="planner"/);
  assert.equal((await fetch(`${base}/planner`)).status, 403);
  assert.equal((await fetch(`${base}/missing`, authorized)).status, 404);

  const api = (path, method = 'GET', body, extra = {}) => fetch(`${base}/api/v1/${path}`, {
    method, headers: { 'X-Buji-Ingress-Key': ingressKey, 'Content-Type': 'application/json', Origin: appOrigin, ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal((await fetch(`${base}/api/v1/export`)).status, 403);
  assert.equal((await api('scenario/reset', 'POST', undefined, { Origin: 'https://other.example' })).status, 403);
  const initial = await (await api('dashboard')).json();
  assert.equal(initial.subscriptions.filter(item => item.cycle === 'monthly').length, 5);
  assert.equal(initial.subscriptions.filter(item => item.cycle === 'yearly').length, 3);
  assert.ok(initial.subscriptions.every(item => item.amountMinor === null));

  const record = { name: 'Example tracker', cycle: 'yearly', currency: 'USD', amountMinor: 2400 };
  assert.equal((await api('subscriptions', 'POST', { ...record, amountMinor: -1 })).status, 400);
  const added = await api('subscriptions', 'POST', record);
  assert.equal(added.status, 201);
  const { id } = (await added.json()).subscriptions.at(-1);
  assert.equal((await api(`subscriptions/${id}`, 'PUT', { ...record, amountMinor: 2500 })).status, 200);
  assert.equal((await api(`subscriptions/${id}/exclusion`, 'PUT', { excluded: true })).status, 200);
  assert.equal((await api('settings/currency', 'PUT', { displayCurrency: 'EUR' })).status, 200);
  assert.equal((await api('settings/budget', 'PUT', { budgetMinor: 100000, budgetCurrency: 'RWF', budgetPeriod: 'monthly' })).status, 200);

  const downloaded = await api('export');
  assert.match(downloaded.headers.get('Content-Disposition'), /buji-subscriptions\.json/);
  const exported = await downloaded.json();
  assert.deepEqual(exported.subscriptions.at(-1), { ...record, amountMinor: 2500, id, excluded: true });
  assert.equal(exported.settings.budgetMinor, 100000);
  assert.equal(exported.settings.displayCurrency, 'EUR');
  assert.equal((await (await api('scenario/reset', 'POST')).json()).subscriptions.at(-1).excluded, false);
  assert.equal((await api(`subscriptions/${id}`, 'DELETE')).status, 200);
  assert.equal((await (await api('dashboard')).json()).subscriptions.length, 8);
});
