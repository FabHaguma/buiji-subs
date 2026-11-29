import { convert, dashboardEstimates, formatMoney, minorFactor, toMinor, totals } from './money.js';
import { request } from './api.js';

const element = id => document.getElementById(id);
const create = (tag, className, content) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
};
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const label = { monthly: 'Monthly', yearly: 'Yearly' };
const planning = location.pathname === '/planner';
const defaultFocus = planning ? '#page-link' : '#add';
const starterIcons = new Map([
  ['MTN Internet', ['wifi', 'gold']], ['GoogleOne', ['cloud', 'green']],
  ['DeluxHost - VPS', ['server', 'coral']], ['GitHub Copilot', ['code', 'lime']],
  ['ChatGPT', ['spark', 'apricot']],
]);

let dashboard;
let exchangeRates = null;
let filter = 'all';
let saving = false;
let editing;
let deleting;
let noticeTimer;

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `/assets/images/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

if (planning) {
  document.title = 'Buji · Budget planner';
  element('page-title').textContent = 'Budget planner';
  element('page-description').textContent = 'Set a limit and compare it with your planned spending.';
  const link = element('page-link');
  link.href = '/';
  link.replaceChildren(icon('layers'), create('span', '', 'Subscriptions'));
  element('add').hidden = true;
  element('archive-filter').hidden = true;
  element('workspace').classList.add('is-planning');
  element('plan-column').hidden = false;
  element('planner').hidden = false;
}

function showNotice(message, retry = false) {
  clearTimeout(noticeTimer);
  element('page-error').querySelector('span').textContent = message;
  element('retry').hidden = !retry;
  element('page-error').hidden = false;
  if (!retry) noticeTimer = setTimeout(() => { element('page-error').hidden = true; }, 12_000);
}

function setFormError(form, message = '') {
  const error = form.querySelector('.form-error');
  error.textContent = message;
  error.hidden = !message;
}

async function save(path, method, body, { form, focus, message } = {}) {
  if (saving) return;
  saving = true;
  const buttons = form ? [...form.querySelectorAll('button')] : [];
  for (const button of buttons) button.disabled = true;
  element('page-error').hidden = true;
  if (form) setFormError(form);
  try {
    dashboard = await (await request(path, method, body)).json();
    if (form) form.closest('dialog').close();
    render();
    if (focus) (document.querySelector(focus) || document.querySelector(defaultFocus)).focus();
    if (message) element('announcement').textContent = message;
  } catch (error) {
    if (form) setFormError(form, error.message);
    else {
      render();
      if (focus) document.querySelector(focus)?.focus();
      showNotice(error.message);
    }
  } finally {
    for (const button of buttons) button.disabled = false;
    saving = false;
  }
}

function describeTotal(result, currency) {
  const formatted = formatMoney(result.amount, currency);
  return result.amount !== null && result.missing ? `${formatted}*` : formatted;
}

function planToggle({ id, name, excluded }) {
  const toggle = create('label', 'switch');
  const checkbox = create('input');
  checkbox.type = 'checkbox';
  checkbox.checked = !excluded;
  checkbox.setAttribute('role', 'switch');
  checkbox.setAttribute('aria-label', `Include ${name} in plan`);
  checkbox.addEventListener('change', () => {
    if (saving) {
      checkbox.checked = !excluded;
      return;
    }
    const include = checkbox.checked;
    checkbox.disabled = true;
    void save(`subscriptions/${id}/exclusion`, 'PUT', { excluded: !include }, {
      focus: `[data-id="${id}"] input`, message: `${name} ${include ? 'included in' : 'left out of'} the plan.`,
    });
  });
  toggle.append(checkbox, create('span'));
  return toggle;
}

function subscriptionRow(subscription) {
  const { id, name, cycle, amountMinor, currency, excluded, archived } = subscription;
  const row = create('li', 'subscription-row');
  row.dataset.id = id;
  const [symbol, tone] = starterIcons.get(name) || (name.includes('.') ? ['globe', 'lime'] : ['layers', 'apricot']);
  const identity = create('div', 'subscription-identity');
  const tile = create('span', 'subscription-icon');
  tile.dataset.tone = tone;
  tile.append(icon(symbol));
  const identityText = create('div');
  const history = create('a', 'subscription-name history-link', name);
  history.href = `/payments?subscription=${encodeURIComponent(id)}`;
  history.title = `View payment history for ${name}`;
  identityText.append(history, create('span', 'subscription-cycle', label[cycle]));
  identity.append(tile, identityText);

  const canSetPrice = amountMinor === null && !archived;
  const price = canSetPrice
    ? create('button', 'missing-price', 'Set price')
    : create('span', 'price', formatMoney(amountMinor === null ? null : amountMinor / minorFactor(currency), currency));
  if (canSetPrice) {
    price.type = 'button';
    price.setAttribute('aria-label', `Set price for ${name}`);
    price.addEventListener('click', () => openSubscription(subscription, true));
  }

  row.append(identity, price);
  if (archived) {
    const restore = create('button', 'text-button restore-button', 'Restore');
    restore.type = 'button';
    restore.setAttribute('aria-label', `Restore ${name}`);
    restore.addEventListener('click', () => {
      void save(`subscriptions/${id}/archive`, 'PUT', { archived: false }, {
        focus: '#archive-filter', message: `${name} restored to active subscriptions.`,
      });
    });
    row.append(restore);
    return row;
  }
  const edit = create('button', 'icon-button');
  edit.type = 'button';
  edit.setAttribute('aria-label', `Edit ${name}`);
  edit.title = 'Edit subscription';
  edit.append(icon('edit'));
  edit.addEventListener('click', () => openSubscription(subscription));
  if (planning) {
    row.dataset.excluded = excluded;
    row.append(planToggle(subscription));
  }
  row.append(edit);
  return row;
}

function renderSubscriptions() {
  const { subscriptions } = dashboard;
  const active = subscriptions.filter(subscription => !subscription.archived);
  const monthly = active.filter(subscription => subscription.cycle === 'monthly').length;
  const archivedView = filter === 'archived';
  const archived = subscriptions.length - active.length;
  const totalsLabel = `${monthly} monthly · ${active.length - monthly} yearly`;
  element('subscription-count').textContent = archivedView ? `${archived} archived` : totalsLabel;
  element('subscriptions-panel').classList.toggle('is-archive', archivedView);
  const visible = archivedView ? subscriptions.filter(subscription => subscription.archived)
    : filter === 'all' ? active : active.filter(subscription => subscription.cycle === filter);
  element('subscription-list').replaceChildren(...visible.map(subscriptionRow));
  element('empty').hidden = Boolean(visible.length);
  if (archivedView) element('empty').textContent = 'Archived subscriptions will appear here.';
  else if (filter === 'all') element('empty').textContent = archived
    ? 'Add a subscription or restore one from Archived.'
    : 'Add a subscription to start tracking your costs.';
  else element('empty').textContent = `No active ${filter} subscriptions.`;
}

function renderPlanner(kept, excluded) {
  const { displayCurrency, budgetMinor, budgetCurrency, budgetPeriod } = dashboard.settings;
  const hasGoal = budgetMinor !== null;
  const period = hasGoal ? budgetPeriod : 'monthly';
  element('monthly-plan-note').hidden = period !== 'monthly';
  const planned = totals(kept, displayCurrency, exchangeRates, period);
  const savings = totals(excluded, displayCurrency, exchangeRates, period);
  element('planned-label').textContent = `Planned ${period} cost`;
  element('savings-label').textContent = `${label[period]} savings`;
  element('planned-cost').textContent = describeTotal(planned, displayCurrency);
  element('savings').textContent = describeTotal(savings, displayCurrency);
  element('excluded-count').textContent = excluded.length;
  element('reset').disabled = !excluded.length;
  element('set-goal').textContent = hasGoal ? 'Edit goal' : 'Set goal';
  element('goal-label').textContent = hasGoal ? `${label[period]} spending goal` : 'Spending goal';
  element('goal-progress').hidden = !hasGoal;
  if (!hasGoal) {
    element('goal-value').textContent = 'No goal set';
    return;
  }

  const budget = budgetMinor / minorFactor(budgetCurrency);
  const compared = totals(kept, budgetCurrency, exchangeRates, period);
  const displayGoal = convert(budget, budgetCurrency, displayCurrency, exchangeRates);
  const difference = budget - (compared.amount ?? 0);
  const roundedDifference = Math.round(Math.abs(difference) * minorFactor(budgetCurrency));
  const over = difference < 0 && roundedDifference > 0;
  element('goal-value').textContent = formatMoney(budget, budgetCurrency);
  element('progress').value = Math.min(100, ((compared.amount ?? 0) / budget) * 100);
  element('progress').hidden = compared.amount === null;
  element('goal-progress').parentElement.dataset.over = over;
  const goalStatus = element('goal-status');
  if (compared.missing && !over) {
    goalStatus.textContent = 'Budget check is incomplete. Add missing prices or wait for rates.';
  } else if (roundedDifference === 0) {
    goalStatus.textContent = 'On budget';
  } else {
    const amount = formatMoney(roundedDifference / minorFactor(budgetCurrency), budgetCurrency);
    goalStatus.textContent = `${compared.missing ? 'At least ' : ''}${amount} ${over ? 'over budget' : 'under budget'}`;
  }
  if (displayCurrency !== budgetCurrency && displayGoal !== null) {
    goalStatus.textContent += ` · Goal ≈ ${formatMoney(displayGoal, displayCurrency)}`;
  }
}

function renderAmounts() {
  if (!dashboard) return;
  const { subscriptions, settings: { displayCurrency } } = dashboard;
  const active = subscriptions.filter(subscription => !subscription.archived);
  const { monthly, monthlyForYear, yearlyBills, yearly } = dashboardEstimates(subscriptions, displayCurrency, exchangeRates);
  const note = [];
  if (yearly.missing) {
    const prices = active.filter(subscription => subscription.amountMinor === null).length;
    if (prices) note.push(`${prices} ${prices === 1 ? 'price' : 'prices'} missing`);
    if (yearly.missing > prices) note.push(`${yearly.missing - prices} awaiting conversion`);
  }
  element('monthly-total').textContent = describeTotal(monthly, displayCurrency);
  element('yearly-total').textContent = describeTotal(yearly, displayCurrency);
  element('monthly-year-total').textContent = describeTotal(monthlyForYear, displayCurrency);
  element('yearly-bills-total').textContent = describeTotal(yearlyBills, displayCurrency);
  element('total-note').textContent = note.length
    ? `${yearly.amount === null ? '' : '* '}${note.join(' · ')}`
    : `${active.length} active ${active.length === 1 ? 'subscription' : 'subscriptions'}`;
  if (planning) {
    const kept = active.filter(subscription => !subscription.excluded);
    const excluded = active.filter(subscription => subscription.excluded);
    renderPlanner(kept, excluded);
  }
}

function render() {
  element('display-currency').value = dashboard.settings.displayCurrency;
  renderSubscriptions();
  renderAmounts();
}

function openSubscription(subscription, priceOnly = false) {
  if (saving) return;
  editing = subscription;
  const form = element('subscription-form');
  setFormError(form);
  element('subscription-dialog-title').textContent = editing ? 'Edit subscription' : 'Add subscription';
  form.elements.name.value = editing?.name ?? '';
  form.elements.cycle.value = editing?.cycle ?? (filter === 'yearly' ? 'yearly' : 'monthly');
  form.elements.currency.value = editing?.currency ?? dashboard.settings.displayCurrency;
  form.elements.amount.value = editing?.amountMinor == null ? '' : editing.amountMinor / minorFactor(editing.currency);
  form.elements.renewalDate.value = editing?.renewalDate ?? '';
  element('archive-subscription').hidden = !editing;
  element('ask-remove').hidden = !editing;
  element('subscription-dialog').showModal();
  if (priceOnly) form.elements.amount.focus();
}

element('add').addEventListener('click', () => openSubscription());
element('archive-subscription').addEventListener('click', () => {
  if (!editing) return;
  void save(`subscriptions/${editing.id}/archive`, 'PUT', { archived: true }, {
    form: element('subscription-form'), focus: planning ? defaultFocus : '#archive-filter',
    message: `${editing.name} archived. Its payment history is available under Archived.`,
  });
});
element('subscription-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const { name, cycle, currency, amount, renewalDate } = form.elements;
  const path = editing ? `subscriptions/${editing.id}` : 'subscriptions';
  try {
    const amountMinor = toMinor(amount.value, currency.value);
    const focus = editing ? `[data-id="${editing.id}"] .icon-button` : '#add';
    void save(path, editing ? 'PUT' : 'POST', {
      name: name.value, cycle: cycle.value, currency: currency.value, amountMinor, renewalDate: renewalDate.value || null,
    }, {
      form, focus, message: editing ? 'Subscription updated.' : 'Subscription added.',
    });
  } catch (error) {
    setFormError(form, error.message);
    amount.focus();
  }
});

element('ask-remove').addEventListener('click', () => {
  deleting = editing;
  element('subscription-dialog').close();
  setFormError(element('delete-form'));
  element('delete-description').textContent = `Remove ${deleting.name} from your subscription list?`;
  element('delete-dialog').showModal();
});
element('delete-form').addEventListener('submit', event => {
  event.preventDefault();
  void save(`subscriptions/${deleting.id}`, 'DELETE', undefined, { form: event.currentTarget, focus: defaultFocus, message: 'Subscription deleted.' });
});

element('set-goal').addEventListener('click', () => {
  if (saving) return;
  const form = element('budget-form');
  const { budgetMinor, budgetCurrency, budgetPeriod, displayCurrency } = dashboard.settings;
  setFormError(form);
  element('budget-dialog-title').textContent = budgetMinor === null ? 'Set a spending goal' : 'Edit your spending goal';
  form.elements.amount.value = budgetMinor === null ? '' : budgetMinor / minorFactor(budgetCurrency);
  form.elements.currency.value = budgetMinor === null ? displayCurrency : budgetCurrency;
  form.elements.period.value = budgetPeriod;
  element('clear-goal').hidden = budgetMinor === null;
  element('budget-dialog').showModal();
});
element('budget-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const { amount, currency, period } = form.elements;
  try {
    const budgetMinor = toMinor(amount.value, currency.value);
    if (!budgetMinor) throw new Error('Enter a spending goal greater than zero.');
    void save('settings/budget', 'PUT', { budgetMinor, budgetCurrency: currency.value, budgetPeriod: period.value }, {
      form, focus: '#set-goal', message: 'Spending goal saved.',
    });
  } catch (error) {
    setFormError(form, error.message);
    amount.focus();
  }
});
element('clear-goal').addEventListener('click', () => {
  void save('settings/budget', 'PUT', { budgetMinor: null, budgetCurrency: dashboard.settings.displayCurrency, budgetPeriod: 'monthly' }, {
    form: element('budget-form'), focus: '#set-goal', message: 'Spending goal removed.',
  });
});

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  for (const button of dialog.querySelectorAll('[data-close]')) button.addEventListener('click', () => dialog.close());
}

element('reset').addEventListener('click', () => {
  void save('scenario/reset', 'POST', undefined, { focus: '#set-goal', message: 'All subscriptions are back in the plan.' });
});
element('display-currency').addEventListener('change', event => {
  const select = event.currentTarget;
  if (saving) {
    select.value = dashboard.settings.displayCurrency;
    return;
  }
  void save('settings/currency', 'PUT', { displayCurrency: select.value });
});
for (const button of element('filters').querySelectorAll('button')) {
  button.addEventListener('click', () => {
    filter = button.dataset.filter;
    for (const filterButton of element('filters').querySelectorAll('button')) filterButton.setAttribute('aria-pressed', String(filterButton === button));
    if (dashboard) renderSubscriptions();
  });
}

element('export').addEventListener('click', async () => {
  const button = element('export');
  button.disabled = true;
  try {
    const exported = await (await request('export')).blob();
    const url = URL.createObjectURL(exported);
    const link = create('a');
    link.href = url;
    link.download = 'buji-subscriptions.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    element('announcement').textContent = 'Subscription export downloaded.';
  } catch (error) {
    showNotice(error.message);
  } finally {
    button.disabled = false;
  }
});

async function refreshRates() {
  const statusText = element('rates');
  try {
    const { rates, status } = await (await request('rates')).json();
    exchangeRates = rates;
    statusText.dataset.state = status;
  } catch {
    statusText.dataset.state = exchangeRates ? 'cached' : 'unavailable';
  }
  if (!exchangeRates) statusText.textContent = 'Exchange rates unavailable';
  else {
    const date = dateFormat.format(new Date(exchangeRates.date));
    statusText.textContent = statusText.dataset.state === 'cached' ? `Using saved rates from ${date}` : `Exchange rates updated ${date}`;
  }
  renderAmounts();
}

async function load() {
  element('page-error').hidden = true;
  try {
    dashboard = await (await request('dashboard')).json();
    for (const id of ['add', 'export', 'display-currency', 'set-goal']) element(id).disabled = false;
    render();
    void refreshRates();
  } catch (error) {
    element('subscription-count').textContent = 'Subscriptions unavailable';
    element('rates').textContent = 'Exchange rates unavailable';
    showNotice(error.message, true);
  }
}

element('retry').addEventListener('click', load);
setInterval(() => { if (dashboard && document.visibilityState === 'visible') void refreshRates(); }, 15 * 60_000);
void load();
