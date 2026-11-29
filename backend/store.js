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
    if (version > 4) throw new Error('The database requires a newer Buji release.');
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
      `);
      const seed = db.prepare('INSERT INTO subscriptions (id, name, cycle) VALUES (?, ?, ?)');
      for (const [name, cycle] of starterSubscriptions) seed.run(randomUUID(), name, cycle);
    }
    if (version < 2) {
      db.exec(`
        ALTER TABLE subscriptions ADD COLUMN renewal_date TEXT;
        CREATE TABLE payments (
          id TEXT PRIMARY KEY,
          subscription_id TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
          name TEXT NOT NULL,
          paid_on TEXT NOT NULL,
          currency TEXT NOT NULL CHECK (currency IN ('RWF', 'USD', 'EUR')),
          amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
          rwf_paid INTEGER CHECK (rwf_paid >= 0),
          scheduled_for TEXT,
          import_key TEXT UNIQUE,
          UNIQUE (subscription_id, scheduled_for)
        ) STRICT;
        CREATE INDEX payments_by_date ON payments (paid_on DESC);
        PRAGMA user_version = 2;
      `);
    }
    if (version < 3) {
      db.exec(`
        ALTER TABLE payments ADD COLUMN reference_rate REAL;
        ALTER TABLE payments ADD COLUMN reference_source TEXT;
        PRAGMA user_version = 3;
      `);
    }
    if (version < 4) {
      db.exec(`
        ALTER TABLE subscriptions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1));
        PRAGMA user_version = 4;
      `);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  const getSubscriptions = db.prepare(`
    SELECT id, name, cycle, currency, amount_minor AS amountMinor, excluded, renewal_date AS renewalDate, archived
    FROM subscriptions ORDER BY rowid
  `);
  const getSettings = db.prepare(`
    SELECT display_currency AS displayCurrency, budget_minor AS budgetMinor,
      budget_currency AS budgetCurrency, budget_period AS budgetPeriod FROM settings WHERE id = 1
  `);
  const insert = db.prepare('INSERT INTO subscriptions (id, name, cycle, currency, amount_minor, renewal_date) VALUES (?, ?, ?, ?, ?, ?)');
  const update = db.prepare(`
    UPDATE subscriptions SET name = ?, cycle = ?, currency = ?, amount_minor = ?,
      renewal_date = CASE WHEN ? THEN renewal_date ELSE ? END WHERE id = ?
  `);
  const subscriptionById = db.prepare('SELECT id, name FROM subscriptions WHERE id = ?');
  const exclusion = db.prepare('UPDATE subscriptions SET excluded = ? WHERE id = ?');
  const archive = db.prepare('UPDATE subscriptions SET archived = ? WHERE id = ?');
  const remove = db.prepare('DELETE FROM subscriptions WHERE id = ?');
  const reset = db.prepare('UPDATE subscriptions SET excluded = 0 WHERE excluded = 1 AND archived = 0');
  const saveCurrency = db.prepare('UPDATE settings SET display_currency = ? WHERE id = 1');
  const saveBudget = db.prepare('UPDATE settings SET budget_minor = ?, budget_currency = ?, budget_period = ? WHERE id = 1');
  const getRates = db.prepare('SELECT date, usd, rwf FROM rates WHERE id = 1');
  const upsertRates = db.prepare(`
    INSERT INTO rates (id, date, usd, rwf) VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET date = excluded.date, usd = excluded.usd, rwf = excluded.rwf
    WHERE excluded.date >= rates.date
  `);
  const getPayments = db.prepare(`
    SELECT id, subscription_id AS subscriptionId, name, paid_on AS paidOn, currency, amount_minor AS amountMinor,
      rwf_paid AS rwfPaid, scheduled_for AS scheduledFor, import_key AS importKey,
      reference_rate AS referenceRate, reference_source AS referenceSource
    FROM payments ORDER BY paid_on DESC, rowid DESC
  `);
  const insertPayment = db.prepare(`
    INSERT INTO payments (id, subscription_id, name, paid_on, currency, amount_minor, rwf_paid, scheduled_for,
      import_key, reference_rate, reference_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(import_key) DO NOTHING
  `);
  const updatePayment = db.prepare(`
    UPDATE payments SET paid_on = ?, currency = ?, amount_minor = ?, rwf_paid = ?,
      reference_rate = ?, reference_source = ? WHERE id = ?
  `);
  const scheduledPayment = db.prepare('SELECT 1 FROM payments WHERE subscription_id = ? AND scheduled_for = ?');
  const addPayment = ({ subscriptionId = null, name, paidOn, currency, amountMinor, rwfPaid,
    scheduledFor = null, importKey = null, referenceRate, referenceSource }) =>
    insertPayment.run(randomUUID(), subscriptionId, name, paidOn, currency, amountMinor, rwfPaid,
      scheduledFor, importKey, referenceRate, referenceSource).changes;

  return {
    dashboard: () => ({
      subscriptions: getSubscriptions.all().map(row => ({ ...row, excluded: Boolean(row.excluded), archived: Boolean(row.archived) })),
      settings: getSettings.get(),
    }),
    add: ({ name, cycle, currency, amountMinor, renewalDate }) => insert.run(randomUUID(), name, cycle, currency, amountMinor, renewalDate ?? null),
    edit: (id, { name, cycle, currency, amountMinor, renewalDate }) =>
      update.run(name, cycle, currency, amountMinor, Number(renewalDate === undefined), renewalDate ?? null, id).changes,
    exclude: (id, excluded) => exclusion.run(Number(excluded), id).changes,
    archive: (id, archived) => archive.run(Number(archived), id).changes,
    remove: id => remove.run(id).changes,
    reset: () => reset.run(),
    saveCurrency: currency => saveCurrency.run(currency),
    saveBudget: ({ budgetMinor, budgetCurrency, budgetPeriod }) => saveBudget.run(budgetMinor, budgetCurrency, budgetPeriod),
    getRates: () => {
      const row = getRates.get();
      return row ? { date: row.date, eur: { EUR: 1, USD: row.usd, RWF: row.rwf } } : null;
    },
    saveRates: ({ date, usd, rwf }) => upsertRates.run(date, usd, rwf),
    subscriptionById: id => subscriptionById.get(id),
    payments: () => getPayments.all(),
    hasScheduledPayment: (id, date) => Boolean(scheduledPayment.get(id, date)),
    addPayment,
    editPayment: (id, { paidOn, currency, amountMinor, rwfPaid, referenceRate, referenceSource }) =>
      updatePayment.run(paidOn, currency, amountMinor, rwfPaid, referenceRate, referenceSource, id).changes,
    importPayments: (payments) => {
      const subscriptions = getSubscriptions.all();
      db.exec('BEGIN IMMEDIATE');
      try {
        let added = 0;
        for (const payment of payments) {
          const matches = subscriptions.filter(subscription => subscription.name.toLowerCase() === payment.name.toLowerCase());
          const subscriptionId = matches.length === 1 ? matches[0].id : null;
          added += addPayment({ ...payment, subscriptionId });
        }
        db.exec('COMMIT');
        return added;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => db.close(),
  };
}
