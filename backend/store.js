import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const starterSubscriptions = [
  ['MTN Internet', 'monthly'],
  ['GoogleOne', 'monthly'],
  ['DeluxHost - VPS', 'monthly'],
  ['GitHub Copilot', 'monthly'],
  ['ChatGPT', 'monthly'],
  ['haguma.com', 'yearly'],
  ['webyacu.com', 'yearly'],
  ['myweb.rw', 'yearly'],
];

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  db.exec('BEGIN IMMEDIATE');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version > 1) throw new Error('The database requires a newer Buji release.');
    if (version === 0) {
      db.exec(`
        CREATE TABLE subscriptions (
          id TEXT PRIMARY KEY, name TEXT NOT NULL,
          cycle TEXT NOT NULL CHECK (cycle IN ('monthly', 'yearly')),
          currency TEXT CHECK (currency IN ('RWF', 'USD', 'EUR')),
          amount_minor INTEGER CHECK (amount_minor >= 0),
          excluded INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0, 1)),
          CHECK (amount_minor IS NULL OR currency IS NOT NULL)
        ) STRICT;
        CREATE TABLE settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          display_currency TEXT NOT NULL DEFAULT 'RWF',
          budget_minor INTEGER,
          budget_currency TEXT NOT NULL DEFAULT 'RWF',
          budget_period TEXT NOT NULL DEFAULT 'monthly'
        ) STRICT;
        CREATE TABLE rates (
          id INTEGER PRIMARY KEY CHECK (id = 1), date TEXT NOT NULL,
          usd REAL NOT NULL, rwf REAL NOT NULL
        ) STRICT;
        INSERT INTO settings (id) VALUES (1);
        PRAGMA user_version = 1;
      `);
      const seed = db.prepare('INSERT INTO subscriptions (id, name, cycle) VALUES (?, ?, ?)');
      for (const [name, cycle] of starterSubscriptions) seed.run(randomUUID(), name, cycle);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  const getSubscriptions = db.prepare(`
    SELECT id, name, cycle, currency, amount_minor AS amountMinor, excluded
    FROM subscriptions ORDER BY rowid
  `);
  const getSettings = db.prepare(`
    SELECT display_currency AS displayCurrency, budget_minor AS budgetMinor,
      budget_currency AS budgetCurrency, budget_period AS budgetPeriod FROM settings WHERE id = 1
  `);
  const insert = db.prepare('INSERT INTO subscriptions (id, name, cycle, currency, amount_minor) VALUES (?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE subscriptions SET name = ?, cycle = ?, currency = ?, amount_minor = ? WHERE id = ?');
  const exclusion = db.prepare('UPDATE subscriptions SET excluded = ? WHERE id = ?');
  const remove = db.prepare('DELETE FROM subscriptions WHERE id = ?');
  const reset = db.prepare('UPDATE subscriptions SET excluded = 0 WHERE excluded = 1');
  const saveCurrency = db.prepare('UPDATE settings SET display_currency = ? WHERE id = 1');
  const saveBudget = db.prepare('UPDATE settings SET budget_minor = ?, budget_currency = ?, budget_period = ? WHERE id = 1');
  const getRates = db.prepare('SELECT date, usd, rwf FROM rates WHERE id = 1');
  const upsertRates = db.prepare(`
    INSERT INTO rates (id, date, usd, rwf) VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET date = excluded.date, usd = excluded.usd, rwf = excluded.rwf
    WHERE excluded.date >= rates.date
  `);

  return {
    dashboard: () => ({
      subscriptions: getSubscriptions.all().map(row => ({ ...row, excluded: Boolean(row.excluded) })),
      settings: getSettings.get(),
    }),
    add: ({ name, cycle, currency, amountMinor }) => insert.run(randomUUID(), name, cycle, currency, amountMinor),
    edit: (id, { name, cycle, currency, amountMinor }) => update.run(name, cycle, currency, amountMinor, id).changes,
    exclude: (id, excluded) => exclusion.run(Number(excluded), id).changes,
    remove: id => remove.run(id).changes,
    reset: () => reset.run(),
    saveCurrency: currency => saveCurrency.run(currency),
    saveBudget: ({ budgetMinor, budgetCurrency, budgetPeriod }) => saveBudget.run(budgetMinor, budgetCurrency, budgetPeriod),
    getRates: () => {
      const row = getRates.get();
      return row ? { date: row.date, eur: { EUR: 1, USD: row.usd, RWF: row.rwf } } : null;
    },
    saveRates: ({ date, usd, rwf }) => upsertRates.run(date, usd, rwf),
    close: () => db.close(),
  };
}
