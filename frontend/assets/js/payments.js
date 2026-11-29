import { request } from './api.js';
import { cardComparison, convert, formatMoney, minorFactor, summarizeCardComparisons, toMinor } from './money.js';
import { nextRenewal } from './renewals.js';

const element = id => document.getElementById(id);
const form = element('payment-form');
const fields = form.elements;
const importer = element('import-form');
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const decimal = new Intl.NumberFormat('en-RW', { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat('en-RW', { style: 'percent', maximumFractionDigits: 2 });
const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Kigali', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

let subscriptions = [];
let payments = [];
let selectedSubscription;
let exchange = null;
let editing;
let scheduledFor;
let formCurrency;
let referenceSource;
let imported;
let busy = false;

function create(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function action(text, perform, label) {
  const button = create('button', 'text-button', text);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.addEventListener('click', perform);
  return button;
}

function showError(target, message = '') {
  const error = target.querySelector('.form-error');
  error.textContent = message;
  error.hidden = !message;
}

function rateDetails(payment) {
  const comparison = cardComparison(payment);
  if (!comparison) return '';
  const { effectiveRate, difference, markup } = comparison;
  const rate = `${decimal.format(effectiveRate)} RWF per ${payment.currency}`;
  if (difference === null) return rate;
  const reference = payment.referenceSource === 'daily' ? 'daily reference' : 'entered reference';
  if (Math.abs(difference) < 0.5) return `${rate} · Matches ${reference}`;
  const above = difference > 0 ? 'above' : 'below';
  return `${rate} · ${formatMoney(Math.abs(difference), 'RWF')} ${above} ${reference} (${percent.format(Math.abs(markup))})`;
}

function historyName({ name, subscriptionId }) {
  if (!subscriptionId || selectedSubscription) return create('strong', '', name);
  const link = create('a', 'history-link payment-history-link', name);
  link.href = `/payments?subscription=${encodeURIComponent(subscriptionId)}`;
  link.title = `View payment history for ${name}`;
  return link;
}

function paymentRow(payment) {
  const row = create('li', 'payment-row');
  const title = create('div', 'payment-meta');
  title.append(historyName(payment), create('span', '', dateFormat.format(new Date(payment.paidOn))));
  const amounts = create('div', 'payment-amounts');
  amounts.append(create('strong', '', formatMoney(payment.amountMinor / minorFactor(payment.currency), payment.currency)));
  if (payment.rwfPaid !== null) amounts.append(create('span', '', `Bank debit ${formatMoney(payment.rwfPaid, 'RWF')}`));
  row.append(title, amounts, action('Edit', () => openPayment({ payment }), `Edit ${payment.name} payment on ${payment.paidOn}`));
  const details = rateDetails(payment);
  if (details) row.append(create('p', 'payment-fx', details));
  return row;
}

function comparisonValue(value, scale) {
  const isRwf = scale === 'RWF';
  if (Math.abs(value) < (isRwf ? 0.5 : 0.00005)) return 'At reference';
  const formatted = isRwf ? formatMoney(Math.abs(value), 'RWF') : percent.format(Math.abs(value));
  return `${formatted} ${value > 0 ? 'above' : 'below'}`;
}

function renderComparison(shown) {
  element('comparison-summary').hidden = !selectedSubscription;
  if (!selectedSubscription) return;
  const groups = summarizeCardComparisons(shown);
  const compared = groups.reduce((count, group) => count + group.count, 0);
  element('comparison-coverage').textContent = compared
    ? `${compared} of ${shown.length} ${shown.length === 1 ? 'payment' : 'payments'} compared.`
    : 'Add a foreign-currency receipt amount, RWF bank debit, and reference rate to a payment to see the difference.';
  element('comparison-method').hidden = !compared;
  element('comparison-groups').replaceChildren(...groups.map(({ source, count, averageDifference, markup }) => {
    const group = create('div', 'comparison-group');
    const label = source === 'daily' ? 'Daily reference' : 'Entered reference';
    const metrics = create('dl', 'comparison-metrics');
    for (const [name, value] of [
      ['Average per payment', comparisonValue(averageDifference, 'RWF')],
      ['Overall difference', comparisonValue(markup, 'percent')],
    ]) {
      const metric = create('div');
      metric.append(create('dt', '', name), create('dd', '', value));
      metrics.append(metric);
    }
    group.append(create('p', 'comparison-label', groups.length > 1 ? `${label} · ${count} ${count === 1 ? 'payment' : 'payments'}` : label), metrics);
    return group;
  }));
}

function renderHistory() {
  const history = selectedSubscription ? payments.filter(payment => payment.subscriptionId === selectedSubscription.id) : payments;
  const filter = element('period-filter');
  const selected = filter.value;
  const months = [...new Set(history.map(payment => payment.paidOn.slice(0, 7)))];
  filter.replaceChildren(new Option('All months', ''), ...months.map(month =>
    new Option(monthFormat.format(new Date(`${month}-01`)), month)));
  filter.value = months.includes(selected) ? selected : '';
  const shown = filter.value ? history.filter(payment => payment.paidOn.startsWith(filter.value)) : history;
  element('history-status').textContent = `${shown.length} ${shown.length === 1 ? 'payment' : 'payments'}`;
  element('payment-list').replaceChildren(...shown.map(paymentRow));
  element('history-empty').hidden = shown.length > 0;
  element('history-empty').textContent = selectedSubscription
    ? 'No recorded payments for this subscription.'
    : 'Record a payment or import your payment history to get started.';
  renderComparison(shown);
}

function renderUpcoming() {
  if (selectedSubscription?.archived) return;
  const paid = new Map();
  for (const payment of payments) {
    if (!payment.subscriptionId || !payment.scheduledFor) continue;
    if (!paid.has(payment.subscriptionId)) paid.set(payment.subscriptionId, new Set());
    paid.get(payment.subscriptionId).add(payment.scheduledFor);
  }
  const schedule = selectedSubscription ? [selectedSubscription] : subscriptions;
  const dates = schedule.map(subscription => ({
    subscription, date: nextRenewal(subscription.renewalDate, subscription.cycle, today, paid.get(subscription.id)),
  })).filter(item => item.date).sort((first, second) => first.date.localeCompare(second.date));
  element('upcoming-status').textContent = dates.length
    ? (selectedSubscription ? 'Next expected charge' : 'Next expected charge per subscription')
    : 'No renewal dates yet';
  element('schedule-help').hidden = dates.length === schedule.length && dates.length > 0;
  const ratesNote = element('upcoming-rates');
  ratesNote.hidden = !dates.some(({ subscription }) => subscription.amountMinor !== null && subscription.currency !== 'RWF');
  ratesNote.textContent = exchange
    ? `RWF estimates use rates from ${dateFormat.format(new Date(exchange.date))}.`
    : 'Exchange rates unavailable for RWF estimates.';
  element('upcoming-list').replaceChildren(...dates.map(({ subscription, date }) => {
    const row = create('li', 'upcoming-row');
    const meta = create('div', 'payment-meta');
    meta.append(historyName({ name: subscription.name, subscriptionId: subscription.id }), create('span', '', dateFormat.format(new Date(date))));
    const amounts = create('div', 'payment-amounts');
    const amount = subscription.amountMinor === null ? null : subscription.amountMinor / minorFactor(subscription.currency);
    amounts.append(create('strong', '', amount === null ? 'Price pending' : formatMoney(amount, subscription.currency)));
    if (amount !== null && subscription.currency !== 'RWF') {
      const estimate = convert(amount, subscription.currency, 'RWF', exchange);
      if (estimate !== null) amounts.append(create('span', '', `Estimated ${formatMoney(estimate, 'RWF')}`));
    }
    row.append(meta, amounts, action('Record', () => openPayment({ subscription, date }), `Record ${subscription.name} payment for ${date}`));
    return row;
  }));
}

function resetReference() {
  fields.referenceRate.value = '';
  referenceSource = 'entered';
}

function updateFields() {
  const currency = fields.currency.value;
  element('foreign-fields').hidden = currency === 'RWF';
  element('reference-label').textContent = `Reference rate (RWF per ${currency})`;
  element('lookup-rate').disabled = !fields.paidOn.value || !fields.paidOn.validity.valid;
  const preview = element('fee-preview');
  let details = '';
  try {
    if (currency !== 'RWF') details = rateDetails(readPayment());
  } catch {}
  preview.textContent = details;
  preview.hidden = !details;
}

function prefill(subscription) {
  formCurrency = subscription?.currency ?? 'RWF';
  fields.currency.value = formCurrency;
  fields.amount.value = subscription?.amountMinor == null ? '' : subscription.amountMinor / minorFactor(formCurrency);
  fields.rwfPaid.value = '';
  resetReference();
}

function openPayment({ payment, subscription, date } = {}) {
  if (busy) return;
  editing = payment;
  scheduledFor = date ?? null;
  const selected = subscription ?? selectedSubscription ?? subscriptions[0];
  const fixedName = editing?.name ?? (selectedSubscription || scheduledFor ? selected?.name : null);
  element('payment-title').textContent = editing ? 'Edit payment' : 'Record a payment';
  element('payment-name').textContent = fixedName ?? '';
  element('payment-name').hidden = !fixedName;
  element('sms-help').hidden = !editing?.importKey || editing.currency !== 'RWF';
  element('payment-choice').hidden = Boolean(fixedName);
  fields.subscriptionId.disabled = Boolean(fixedName);
  const choices = selected?.archived ? [selected] : subscriptions;
  fields.subscriptionId.replaceChildren(...choices.map(item => new Option(item.name, item.id)));
  fields.subscriptionId.value = selected?.id ?? '';
  fields.paidOn.max = today;
  fields.paidOn.value = payment?.paidOn ?? today;
  prefill(selected);
  fields.amount.placeholder = 'Use the amount on your receipt';
  if (editing) {
    formCurrency = payment.currency;
    fields.currency.value = payment.currency;
    fields.amount.value = payment.amountMinor / minorFactor(payment.currency);
    fields.rwfPaid.value = payment.rwfPaid ?? '';
    fields.referenceRate.value = payment.referenceRate ?? '';
    referenceSource = payment.referenceSource ?? 'entered';
  }
  showError(form);
  updateFields();
  element('payment-dialog').showModal();
}

function readPayment() {
  const currency = fields.currency.value;
  const amountMinor = toMinor(fields.amount.value, currency);
  if (amountMinor === null) throw new Error('Enter the original charge amount.');
  const foreign = currency !== 'RWF';
  const lookup = fields.referenceRate.value.trim();
  const referenceRate = foreign && lookup ? Number(lookup.replace(',', '.')) : null;
  if (referenceRate !== null && (!Number.isFinite(referenceRate) || referenceRate <= 0)) throw new Error('Enter a positive reference rate.');
  return {
    paidOn: fields.paidOn.value, currency, amountMinor,
    rwfPaid: foreign ? toMinor(fields.rwfPaid.value, 'RWF') : null,
    referenceRate, referenceSource: referenceRate === null ? null : referenceSource,
  };
}

async function submit(target, work) {
  if (busy) return;
  busy = true;
  const button = target.querySelector('button[type="submit"]');
  button.disabled = true;
  showError(target);
  try {
    const result = await work();
    payments = result.payments;
    renderHistory();
    renderUpcoming();
    target.closest('dialog').close();
    element('payment-announcement').textContent = result.message;
  } catch (error) {
    showError(target, error.message);
  } finally {
    button.disabled = false;
    busy = false;
  }
}

element('record').addEventListener('click', () => openPayment());
element('period-filter').addEventListener('change', renderHistory);
fields.subscriptionId.addEventListener('change', () => {
  prefill(subscriptions.find(subscription => subscription.id === fields.subscriptionId.value));
  updateFields();
});
fields.currency.addEventListener('change', () => {
  const currency = fields.currency.value;
  if (formCurrency === 'RWF' && currency !== 'RWF') {
    fields.rwfPaid.value = fields.amount.value;
    fields.amount.value = '';
  } else if (currency === 'RWF') {
    fields.amount.value = fields.rwfPaid.value;
    fields.rwfPaid.value = '';
  }
  formCurrency = currency;
  resetReference();
  showError(form);
  updateFields();
});
fields.paidOn.addEventListener('change', () => { resetReference(); updateFields(); });
fields.referenceRate.addEventListener('input', () => { referenceSource = 'entered'; updateFields(); });
for (const field of [fields.amount, fields.rwfPaid]) field.addEventListener('input', updateFields);

element('lookup-rate').addEventListener('click', async event => {
  const button = event.currentTarget;
  const date = fields.paidOn.value;
  const currency = fields.currency.value;
  button.disabled = true;
  showError(form);
  try {
    const rates = await (await request(`rates/${date}`)).json();
    if (!element('payment-dialog').open || fields.paidOn.value !== date || fields.currency.value !== currency) return;
    fields.referenceRate.value = Number(convert(1, currency, 'RWF', rates).toFixed(4));
    referenceSource = 'daily';
  } catch (error) {
    showError(form, error.message);
  } finally {
    updateFields();
  }
});

form.addEventListener('submit', event => {
  event.preventDefault();
  void submit(form, async () => {
    const details = readPayment();
    const path = editing ? `payments/${editing.id}` : 'payments';
    const body = editing ? details : { ...details, subscriptionId: fields.subscriptionId.value, scheduledFor };
    const result = await (await request(path, editing ? 'PUT' : 'POST', body)).json();
    return { ...result, message: 'Payment saved.' };
  });
});

element('import').addEventListener('click', () => {
  imported = null;
  importer.reset();
  importer.querySelector('button[type="submit"]').disabled = true;
  element('import-preview').textContent = '';
  showError(importer);
  element('import-dialog').showModal();
});
element('import-file').addEventListener('change', async event => {
  const input = event.currentTarget;
  const [file] = input.files;
  const confirm = importer.querySelector('button[type="submit"]');
  imported = null;
  confirm.disabled = true;
  showError(importer);
  element('import-preview').textContent = '';
  if (!file) return;
  try {
    if (file.size > 65_536) throw new Error('Choose a payment file smaller than 64 KB.');
    const data = JSON.parse(await file.text());
    if (input.files[0] !== file) return;
    if (data?.type !== 'buji-payment-import' || !Array.isArray(data.payments) || !data.payments.length) {
      throw new Error('Choose a prepared Buji payment import JSON file.');
    }
    imported = data;
    element('import-preview').textContent = `${data.payments.length} entries. Previously imported entries will be skipped.`;
    confirm.disabled = false;
  } catch (error) {
    showError(importer, error instanceof SyntaxError ? 'Choose a valid payment import JSON file.' : error.message);
  }
});
importer.addEventListener('submit', event => {
  event.preventDefault();
  if (!imported) return;
  void submit(importer, async () => {
    const result = await (await request('payments/import', 'POST', imported)).json();
    const message = `Imported ${result.added} payments. Skipped ${result.skipped} previously imported entries.`;
    element('payment-notice').textContent = message;
    element('payment-notice').hidden = false;
    return { ...result, message };
  });
});

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  for (const button of dialog.querySelectorAll('[data-close]')) button.addEventListener('click', () => { if (!busy) dialog.close(); });
}

try {
  const dashboard = await (await request('payments')).json();
  subscriptions = dashboard.subscriptions.filter(subscription => !subscription.archived);
  payments = dashboard.payments;
  const requested = new URLSearchParams(location.search).get('subscription');
  selectedSubscription = dashboard.subscriptions.find(subscription => subscription.id === requested);
  if (selectedSubscription) {
    document.title = `Buji · ${selectedSubscription.name} payments`;
    element('page-title').textContent = selectedSubscription.name;
    element('all-payments').hidden = false;
    element('payment-description').textContent = selectedSubscription.archived
      ? 'Archived subscription · Payment history and exchange costs.'
      : 'Payment history, exchange costs, and the next renewal.';
    element('import').hidden = true;
    element('payments-layout').classList.add('subscription-payments');
    element('payments-layout').classList.toggle('is-archived', selectedSubscription.archived);
    element('payments-upcoming').hidden = selectedSubscription.archived;
  } else if (requested) {
    element('payment-notice').textContent = 'This subscription is unavailable. Showing all payments.';
    element('payment-notice').hidden = false;
  }
  element('record').disabled = !subscriptions.length && !selectedSubscription;
  element('import').disabled = false;
  renderHistory();
  renderUpcoming();
  void request('rates').then(response => response.json()).then(({ rates }) => {
    exchange = rates;
    renderUpcoming();
  }).catch(() => {});
} catch (error) {
  element('payment-notice').textContent = error.message;
  element('payment-notice').hidden = false;
  element('history-status').textContent = 'Payment history unavailable';
  element('upcoming-status').textContent = 'Renewals unavailable';
}
