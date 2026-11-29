const primary = 'https://latest.currency-api.pages.dev/v1/currencies/eur.json';
const dated = date => `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/eur.json`;
const day = 86_400_000;
const dateKey = time => new Date(time).toISOString().slice(0, 10);

async function readFeed(url, today, fetchRates) {
  try {
    const response = await fetchRates(url, { signal: AbortSignal.timeout(3500) });
    if (!response.ok) return null;
    const { date, eur } = await response.json();
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today
      || !Number.isFinite(Date.parse(date)) || dateKey(Date.parse(date)) !== date) return null;
    if (![eur?.usd, eur?.rwf].every(rate => Number.isFinite(rate) && rate > 0)) return null;
    return { date, usd: eur.usd, rwf: eur.rwf };
  } catch {
    return null;
  }
}

export async function readDailyRates(date, fetchRates = fetch) {
  const urls = [dated(date), `https://${date}.currency-api.pages.dev/v1/currencies/eur.json`];
  for (const url of urls) {
    const rates = await readFeed(url, date, fetchRates);
    if (rates?.date === date) return { date, eur: { EUR: 1, USD: rates.usd, RWF: rates.rwf } };
  }
  return null;
}

export function createRateService(store, fetchRates = fetch, now = Date.now) {
  let inFlight;
  let nextAttempt = 0;

  async function refresh(today) {
    const newest = await readFeed(primary, today, fetchRates);
    if (newest) store.saveRates(newest);
    if (store.getRates()?.date === today) return;

    const todayBackup = await readFeed(dated(today), today, fetchRates);
    if (todayBackup) store.saveRates(todayBackup);
    const yesterday = dateKey(Date.parse(today) - day);
    if ((store.getRates()?.date ?? '') < yesterday) {
      const previous = await readFeed(dated(yesterday), today, fetchRates);
      if (previous) store.saveRates(previous);
    }
  }

  return async function getRates() {
    const timestamp = now();
    const today = dateKey(timestamp);
    let rates = store.getRates();
    if (rates?.date !== today && timestamp >= nextAttempt) {
      inFlight ??= refresh(today).finally(() => {
        const current = store.getRates()?.date === today;
        nextAttempt = current ? Date.parse(today) + day : now() + 15 * 60_000;
        inFlight = undefined;
      });
      await inFlight;
      rates = store.getRates();
    }
    return { rates, status: !rates ? 'unavailable' : rates.date === today ? 'current' : 'cached' };
  };
}
