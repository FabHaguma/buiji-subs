import { timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openStore } from './store.js';
import { createRateService } from './rates.js';

const currencies = ['RWF', 'USD', 'EUR'];
const periods = ['monthly', 'yearly'];
const types = new Map([
  ['html', 'text/html; charset=utf-8'], ['css', 'text/css; charset=utf-8'],
  ['js', 'text/javascript; charset=utf-8'], ['svg', 'image/svg+xml'],
]);
const frontend = new URL('../frontend/', import.meta.url);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, body, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, 'Send a JSON request.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) {
      request.resume();
      throw new RequestError(413, 'Request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new RequestError(400, 'Send a valid JSON object.');
  }
}

function validAmount(amount, currency) {
  const maximum = currency === 'RWF' ? 999_999_999 : 99_999_999_900;
  return Number.isSafeInteger(amount) && amount >= 0 && amount <= maximum;
}

function subscriptionFields({ name, cycle, currency, amountMinor }) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed || trimmed.length > 80) throw new RequestError(400, 'Enter a name of up to 80 characters.');
  if (!periods.includes(cycle)) throw new RequestError(400, 'Choose monthly or yearly billing.');
  if ((!currencies.includes(currency) && currency !== null)
    || (amountMinor !== null && (!currency || !validAmount(amountMinor, currency)))) {
    throw new RequestError(400, 'Enter a valid price and currency.');
  }
  return { name: trimmed, cycle, currency, amountMinor };
}

function serveStatic(request, response, path) {
  const file = path === '/' || path === '/planner' ? 'index.html' : path.slice(1);
  const type = types.get(file.split('.').at(-1));
  if ((file !== 'index.html' && !/^assets\/(css|js|images)\/[\w-]+\.[a-z]+$/.test(file)) || !type) {
    throw new RequestError(404, 'Page not found.');
  }
  if (!['GET', 'HEAD'].includes(request.method)) throw new RequestError(405, 'Method not allowed.');
  const stream = createReadStream(new URL(file, frontend));
  stream.once('open', () => {
    response.writeHead(200, { 'Content-Type': type });
    if (request.method === 'HEAD') {
      stream.destroy();
      response.end();
    } else {
      stream.pipe(response);
    }
  });
  stream.on('error', () => {
    if (response.headersSent) response.destroy();
    else json(response, { error: 'Page not found.' }, 404);
  });
}

function matchesSecret(header, expected) {
  const supplied = Buffer.from(header ?? '');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function createApp({ store, getRates, appOrigin, ingressKey = '' }) {
  const secret = Buffer.from(ingressKey);

  async function route(request, response) {
    const { method, headers } = request;
    const path = new URL(request.url, appOrigin).pathname;
    if (path === '/health' && method === 'GET') return json(response, { status: 'ok' });
    if (secret.length && !matchesSecret(headers['x-buji-ingress-key'], secret)) {
      throw new RequestError(403, 'This request must go through the app gateway.');
    }
    if (!path.startsWith('/api/')) return serveStatic(request, response, path);
    if (method !== 'GET' && headers.origin !== appOrigin) throw new RequestError(403, 'Open Buji to make changes.');

    if (method === 'GET' && path === '/api/v1/dashboard') return json(response, store.dashboard());
    if (method === 'GET' && path === '/api/v1/rates') return json(response, await getRates());
    if (method === 'GET' && path === '/api/v1/export') {
      response.setHeader('Content-Disposition', 'attachment; filename="buji-subscriptions.json"');
      return json(response, { version: 1, exportedAt: new Date().toISOString(), ...store.dashboard(), rates: store.getRates() });
    }
    if (method === 'POST' && path === '/api/v1/subscriptions') {
      store.add(subscriptionFields(await readJson(request)));
      return json(response, store.dashboard(), 201);
    }
    if (method === 'POST' && path === '/api/v1/scenario/reset') {
      store.reset();
      return json(response, store.dashboard());
    }
    if (method === 'PUT' && path === '/api/v1/settings/currency') {
      const { displayCurrency } = await readJson(request);
      if (!currencies.includes(displayCurrency)) throw new RequestError(400, 'Choose a supported currency.');
      store.saveCurrency(displayCurrency);
      return json(response, store.dashboard());
    }
    if (method === 'PUT' && path === '/api/v1/settings/budget') {
      const budget = await readJson(request);
      const { budgetMinor, budgetCurrency, budgetPeriod } = budget;
      if (!currencies.includes(budgetCurrency) || !periods.includes(budgetPeriod)
        || (budgetMinor !== null && (!validAmount(budgetMinor, budgetCurrency) || budgetMinor === 0))) {
        throw new RequestError(400, 'Enter a positive budget and choose its currency and period.');
      }
      store.saveBudget(budget);
      return json(response, store.dashboard());
    }

    const match = path.match(/^\/api\/v1\/subscriptions\/([\da-f-]{36})(\/exclusion)?$/);
    if (match) {
      const [, id, exclusion] = match;
      let changed;
      if (exclusion && method === 'PUT') {
        const { excluded } = await readJson(request);
        if (typeof excluded !== 'boolean') throw new RequestError(400, 'Choose whether to exclude this subscription.');
        changed = store.exclude(id, excluded);
      } else if (!exclusion && method === 'PUT') {
        changed = store.edit(id, subscriptionFields(await readJson(request)));
      } else if (!exclusion && method === 'DELETE') {
        changed = store.remove(id);
      } else {
        throw new RequestError(405, 'Method not allowed.');
      }
      if (!changed) throw new RequestError(404, 'This subscription no longer exists.');
      return json(response, store.dashboard());
    }
    throw new RequestError(404, 'Page not found.');
  }

  return createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    route(request, response).catch(error => {
      if (error instanceof RequestError) return json(response, { error: error.message }, error.status);
      console.error(error);
      return json(response, { error: 'Could not complete the request. Please try again.' }, 500);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const production = process.env.NODE_ENV === 'production';
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  const appOrigin = process.env.APP_ORIGIN || `http://${host}:${port}`;
  const ingressKey = process.env.BUJI_INGRESS_KEY || '';
  if ((production || host !== '127.0.0.1') && (ingressKey.length < 32 || !appOrigin.startsWith('https://'))) {
    throw new Error('Set a private BUJI_INGRESS_KEY and HTTPS APP_ORIGIN before running outside localhost.');
  }
  const databasePath = process.env.DATABASE_PATH || fileURLToPath(new URL('../data/buji.sqlite', import.meta.url));
  const store = openStore(databasePath);
  const server = createApp({ store, getRates: createRateService(store), appOrigin, ingressKey });
  server.listen(port, host, () => console.log(`Buji is ready at ${appOrigin}`));
}
