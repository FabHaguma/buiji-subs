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

export function formatMoney(amount, currency) {
  return amount === null ? '—' : formatters.get(currency).format(amount);
}
