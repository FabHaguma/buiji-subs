import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRateService, readDailyRates } from '../backend/rates.js';
import { createApp } from '../backend/server.js';
import { openStore } from '../backend/store.js';
import { cardComparison, convert, dashboardEstimates, summarizeCardComparisons, toMinor, totals } from '../frontend/assets/js/money.js';
import { nextRenewal } from '../frontend/assets/js/renewals.js';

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

test('banner totals split annualized monthly and yearly bills, excluding archived subscriptions', () => {
  const subscriptions = [
    { currency: 'EUR', amountMinor: 1000, cycle: 'monthly', archived: false },
    { currency: 'EUR', amountMinor: 2000, cycle: 'yearly', archived: false },
    { currency: 'RWF', amountMinor: 30000, cycle: 'monthly', archived: true },
  ];
  assert.deepEqual(dashboardEstimates(subscriptions, 'RWF', exchange), {
    monthly: { amount: 16500, missing: 0 },
    monthlyForYear: { amount: 198000, missing: 0 },
    yearlyBills: { amount: 33000, missing: 0 },
    yearly: { amount: 231000, missing: 0 },
  });
});

test('payment comparisons use the actual debit and annual renewals keep their anchor', () => {
  assert.deepEqual(cardComparison({ amountMinor: 1000, currency: 'USD', rwfPaid: 15600, referenceRate: 1500 }), {
    effectiveRate: 1560, expected: 15000, difference: 600, markup: 0.04,
  });
  assert.equal(cardComparison({ amountMinor: 15600, currency: 'RWF', rwfPaid: null, referenceRate: null }), null);
  assert.equal(nextRenewal('2025-01-31', 'monthly', '2026-02-01'), '2026-02-28');
  assert.equal(nextRenewal('2025-01-31', 'monthly', '2026-02-01', new Set(['2026-02-28'])), '2026-03-31');
  assert.equal(nextRenewal('2024-02-29', 'yearly', '2027-03-01'), '2028-02-29');
});

test('subscription comparisons weight percentages by reference cost and group separate benchmarks', () => {
  const compared = [
    { amountMinor: 1000, currency: 'USD', rwfPaid: 15600, referenceRate: 1500, referenceSource: 'daily' },
    { amountMinor: 2000, currency: 'EUR', rwfPaid: 31000, referenceRate: 1600, referenceSource: 'daily' },
    { amountMinor: 1000, currency: 'USD', rwfPaid: 15600, referenceRate: 1550, referenceSource: 'entered' },
    { amountMinor: 15000, currency: 'RWF', rwfPaid: null, referenceRate: null },
    { amountMinor: 1000, currency: 'USD', rwfPaid: 15600, referenceRate: null },
  ];
  assert.deepEqual(summarizeCardComparisons(compared), [
    { source: 'daily', count: 2, averageDifference: -200, markup: -400 / 47000 },
    { source: 'entered', count: 1, averageDifference: 100, markup: 100 / 15500 },
  ]);
});

test('historical reference lookups reject a response dated for another day', async () => {
  const called = [];
  const rates = await readDailyRates('2026-09-18', async url => {
    called.push(url);
    return Response.json({ date: called.length === 1 ? '2026-09-17' : '2026-09-18', eur: { usd: 1.1, rwf: 1650 } });
  });
  assert.equal(called.length, 2);
  assert.equal(convert(1, 'USD', 'RWF', rates), 1500);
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
  assert.equal((await api(`subscriptions/${id}`, 'PUT', { ...record, amountMinor: 2500, renewalDate: '2026-12-18' })).status, 200);
  assert.equal((await api(`subscriptions/${id}`, 'PUT', { ...record, amountMinor: 2500 })).status, 200);
  assert.equal((await api(`subscriptions/${id}/exclusion`, 'PUT', { excluded: true })).status, 200);
  assert.equal((await api('settings/currency', 'PUT', { displayCurrency: 'EUR' })).status, 200);
  assert.equal((await api('settings/budget', 'PUT', { budgetMinor: 100000, budgetCurrency: 'RWF', budgetPeriod: 'monthly' })).status, 200);
  const imported = { type: 'buji-payment-import', payments: [
    { importKey: 'test:B6', name: record.name, paidOn: '2025-12-18', currency: 'RWF', amountMinor: 15000 },
    { importKey: 'test:E8', name: 'A legacy payment', paidOn: '2026-02-01', currency: 'RWF', amountMinor: 200 },
  ] };
  const importedResponse = await (await api('payments/import', 'POST', imported)).json();
  assert.equal(importedResponse.added, 2);
  const bankDebit = importedResponse.payments.find(payment => payment.name === record.name);
  assert.equal(bankDebit.subscriptionId, id);
  const converted = await api(`payments/${bankDebit.id}`, 'PUT', {
    paidOn: bankDebit.paidOn, currency: 'USD', amountMinor: 1000, rwfPaid: bankDebit.amountMinor, referenceRate: 1450, referenceSource: 'daily',
  });
  assert.equal(converted.status, 200);
  assert.equal((await (await api('payments/import', 'POST', imported)).json()).skipped, 2);
  const card = { subscriptionId: id, paidOn: '2026-01-18', currency: 'EUR', amountMinor: 1000, rwfPaid: 16000, referenceRate: 1500, referenceSource: 'entered', scheduledFor: '2026-02-18' };
  assert.equal((await api('payments', 'POST', card)).status, 201);
  assert.equal((await api('payments', 'POST', card)).status, 409);

  const downloaded = await api('export');
  assert.match(downloaded.headers.get('Content-Disposition'), /buji-subscriptions\.json/);
  const exported = await downloaded.json();
  assert.deepEqual(exported.subscriptions.at(-1), { ...record, amountMinor: 2500, id, excluded: true, renewalDate: '2026-12-18', archived: false });
  assert.equal(exported.payments.length, 3);
  assert.equal(exported.payments.find(payment => payment.id === bankDebit.id).rwfPaid, 15000);
  assert.equal(exported.settings.budgetMinor, 100000);
  assert.equal(exported.settings.displayCurrency, 'EUR');
  const archived = await (await api(`subscriptions/${id}/archive`, 'PUT', { archived: true })).json();
  assert.equal(archived.subscriptions.at(-1).archived, true);
  assert.equal((await (await api('payments')).json()).payments.find(payment => payment.id === bankDebit.id).subscriptionId, id);
  assert.equal((await (await api('scenario/reset', 'POST')).json()).subscriptions.at(-1).excluded, true);
  const restored = await (await api(`subscriptions/${id}/archive`, 'PUT', { archived: false })).json();
  assert.equal(restored.subscriptions.at(-1).archived, false);
  assert.equal(restored.subscriptions.at(-1).renewalDate, '2026-12-18');
  assert.equal((await (await api('scenario/reset', 'POST')).json()).subscriptions.at(-1).excluded, false);
  assert.equal((await api(`subscriptions/${id}`, 'DELETE')).status, 200);
  assert.equal((await (await api('dashboard')).json()).subscriptions.length, 8);
  assert.ok((await (await api('payments')).json()).payments.every(payment => payment.subscriptionId === null));
});
