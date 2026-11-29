const currencies = ['RWF', 'USD', 'EUR'];
const formatters = new Map(currencies.map(currency => [currency, new Intl.NumberFormat('en-RW', {
  style: 'currency', currency, currencyDisplay: 'code',
})]));

export const minorFactor = currency => currency === 'RWF' ? 1 : 100;

export function toMinor(value, currency) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(trimmed);
  if (!match || Number(match[1]) > 999_999_999 || (currency === 'RWF' && match[2])) {
    throw new Error(currency === 'RWF' ? 'Enter a whole number of Rwandan francs.' : 'Enter a price with up to two decimal places.');
  }
  const [, major, decimal = ''] = match;
  const minor = Number(major) * minorFactor(currency) + Number(decimal.padEnd(2, '0'));
  if (minor > 999_999_999 * minorFactor(currency)) throw new Error('Enter an amount of 999,999,999 or less.');
  return minor;
}

export function convert(amount, source, target, rates) {
  if (source === target) return amount;
  if (!rates) return null;
  return (amount / rates.eur[source]) * rates.eur[target];
}

export function cardComparison({ amountMinor, currency, rwfPaid, referenceRate }) {
  if (currency === 'RWF' || amountMinor <= 0 || rwfPaid === null) return null;
  const amount = amountMinor / minorFactor(currency);
  const effectiveRate = rwfPaid / amount;
  if (!referenceRate) return { effectiveRate, expected: null, difference: null, markup: null };
  const expected = amount * referenceRate;
  const difference = rwfPaid - expected;
  const markup = difference / expected;
  if (!Number.isFinite(markup)) return { effectiveRate, expected: null, difference: null, markup: null };
  return { effectiveRate, expected, difference, markup };
}

export function summarizeCardComparisons(payments) {
  const groups = new Map();
  for (const payment of payments) {
    const comparison = cardComparison(payment);
    if (!comparison || comparison.expected === null) continue;
    const source = payment.referenceSource;
    const group = groups.get(source) ?? { count: 0, expected: 0, difference: 0 };
    group.count++;
    group.expected += comparison.expected;
    group.difference += comparison.difference;
    groups.set(source, group);
  }
  return Array.from(groups, ([source, group]) => ({
    source, count: group.count, averageDifference: group.difference / group.count,
    markup: group.difference / group.expected,
  }));
}

export function totals(subscriptions, currency, rates, period) {
  let amount = 0;
  let missing = 0;
  let known = 0;
  for (const subscription of subscriptions) {
    const { amountMinor, currency: source, cycle } = subscription;
    const converted = amountMinor === null ? null : convert(amountMinor / minorFactor(source), source, currency, rates);
    if (converted === null) {
      missing++;
      continue;
    }
    known++;
    const multiplier = cycle === period ? 1 : period === 'yearly' ? 12 : 1 / 12;
    amount += converted * multiplier;
  }
  return { amount: known || !missing ? amount : null, missing };
}

export function dashboardEstimates(subscriptions, currency, rates) {
  const active = subscriptions.filter(subscription => !subscription.archived);
  const monthlyBills = active.filter(subscription => subscription.cycle === 'monthly');
  const yearlyBills = active.filter(subscription => subscription.cycle === 'yearly');
  return {
    monthly: totals(monthlyBills, currency, rates, 'monthly'),
    monthlyForYear: totals(monthlyBills, currency, rates, 'yearly'),
    yearlyBills: totals(yearlyBills, currency, rates, 'yearly'),
    yearly: totals(active, currency, rates, 'yearly'),
  };
}

export function formatMoney(amount, currency) {
  return amount === null ? '—' : formatters.get(currency).format(amount);
}
