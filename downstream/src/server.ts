// Simulated downstream systems: the product catalogue, Portfolio, the SNS/OSS provider, logistics,
// field engineering, a partner (Netflix) and billing. They stand in for real services so
// fulfilment makes real HTTP calls, and each can be switched to slow or failing from the console's
// Downstream systems drawer. State is in memory and resets on restart.
//
// Each browser has a sandbox of its own, named by the x-fulfilment-sandbox header on every call
// (the fulfilment API and Activities set it). A sandbox has its own systems: its own health switches,
// route catalogue and records, so one browser's outage or route change never reaches another's.
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { SEED_ROUTES } from './routes.js';

type RowStatus = 'BEGIN' | 'RQ' | 'AP' | 'PAX' | 'CN' | 'AC' | 'CE';
type Mode = 'healthy' | 'slow' | 'failing';
const SYSTEMS = ['catalogue', 'portfolio', 'provider', 'logistics', 'engineering', 'partner', 'billing'] as const;
type System = (typeof SYSTEMS)[number];

interface HistoryEntry {
  at: string;
  text: string;
}

interface Route {
  product: string;
  version: number;
  description: string;
  stages: unknown[];
  publishedAt: string;
}

interface PortfolioRow {
  lineId: string;
  accountId: string;
  orderId: string;
  product: string;
  replaces?: string;
  status: RowStatus;
  history: HistoryEntry[];
}

interface ProviderOrder {
  providerOrderRef: string;
  lineId: string;
  accountId: string;
  type: 'PROVIDE_VOICE_AND_DATA' | 'MIGRATE_DATA_MIGRATE_VOICE';
  migrateFrom?: string;
  state: 'OPEN' | 'CEASE_REQUESTED' | 'MIGRATED';
}

interface Job {
  ref: string;
  key: string;
  lineId: string;
  what: string;
  state: string;
}

interface Subscription {
  lineId: string;
  accountId: string;
  product: string;
  since: string;
  until?: string;
}

// The Portfolio row state model from the scenario, with CE for a line ceased after activation.
// Anything else is refused with 409, so a fulfilment bug that skips a state shows up as a rejected
// call rather than a quietly wrong row.
const ALLOWED: Record<RowStatus, RowStatus[]> = {
  BEGIN: ['RQ', 'CN'],
  RQ: ['AP', 'CN'],
  AP: ['AC', 'PAX'],
  PAX: ['CN'],
  CN: [],
  AC: ['CE'],
  CE: [],
};

const SLOW_MS = 3_000;
const now = () => new Date().toISOString();

// --- Sandboxes -----------------------------------------------------------------------------------

const SANDBOX_HEADER = 'x-fulfilment-sandbox';
const SANDBOX_KEY = /^[0-9a-f]{16}$/;
// A sandbox's Workflows close 24 hours after it starts, so one idle this long has nothing left that
// calls it, and it is dropped. The cap bounds memory if many browsers come and go within that time:
// at the cap a new sandbox is refused rather than an active one dropped, so a flood of new browsers
// can't wipe the systems out from under another browser's running lines.
const SANDBOX_IDLE_MS = 25 * 60 * 60 * 1000;
const SANDBOX_LIMIT = 2_000;
// Published versions per product in one sandbox.
const ROUTE_VERSION_LIMIT = 50;

interface Sandbox {
  lastUsed: number;
  modes: Record<System, Mode>;
  routes: Route[];
  rows: Map<string, PortfolioRow>;
  providerOrders: Map<string, ProviderOrder>;
  consignments: Map<string, Job>;
  visits: Map<string, Job>;
  partnerAccounts: Map<string, Job>;
  subscriptions: Map<string, Subscription>;
  nextRef: number;
}

function freshSandbox(): Sandbox {
  return {
    lastUsed: Date.now(),
    modes: Object.fromEntries(SYSTEMS.map((s) => [s, 'healthy'])) as Record<System, Mode>,
    routes: SEED_ROUTES.map((route) => ({ ...route, publishedAt: now() })),
    rows: new Map(),
    providerOrders: new Map(),
    consignments: new Map(),
    visits: new Map(),
    partnerAccounts: new Map(),
    subscriptions: new Map(),
    nextRef: 1000,
  };
}

// Least recently used first: a Map keeps insertion order, and every use re-inserts the sandbox.
const sandboxes = new Map<string, Sandbox>();

// The caller's sandbox. A read of a sandbox that doesn't exist yet sees a fresh one without keeping
// it, so only a change (an order's first Activity, a switch, a route, a reset) takes up room.
// Undefined when a new sandbox is needed and the cap is reached.
function sandboxFor(key: string, create: boolean): Sandbox | undefined {
  for (const [oldest, { lastUsed }] of sandboxes) {
    if (Date.now() - lastUsed < SANDBOX_IDLE_MS) break;
    sandboxes.delete(oldest);
  }
  let sandbox = sandboxes.get(key);
  if (!sandbox) {
    if (!create) return freshSandbox();
    if (sandboxes.size >= SANDBOX_LIMIT) return undefined;
    sandbox = freshSandbox();
  }
  sandbox.lastUsed = Date.now();
  sandboxes.delete(key);
  sandboxes.set(key, sandbox);
  return sandbox;
}

declare module 'fastify' {
  interface FastifyRequest {
    sandbox: Sandbox;
  }
}

const app = Fastify({ logger: { level: 'warn' } });
app.decorateRequest('sandbox', null as unknown as Sandbox);

// The smoke check's probe: no sandbox, no state.
app.get('/health', async () => ({ ok: true }));

app.addHook('onRequest', async (request, reply) => {
  if (request.url === '/health') return;
  const key = request.headers[SANDBOX_HEADER];
  if (typeof key !== 'string' || !SANDBOX_KEY.test(key)) {
    return reply.code(400).send({ error: `every call needs a ${SANDBOX_HEADER} header naming its sandbox` });
  }
  const sandbox = sandboxFor(key, request.method !== 'GET');
  if (!sandbox) return reply.code(503).send({ error: 'the simulated systems are full; try again later' });
  request.sandbox = sandbox;
});

// Applies the system's simulated health in the caller's sandbox before its handler runs.
function simulated(system: System) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const mode = request.sandbox.modes[system];
    if (mode === 'failing') {
      return reply.code(503).send({ error: `${system} is unavailable (simulated outage)` });
    }
    if (mode === 'slow') {
      await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
    }
  };
}

// A job keyed by line and step, so a retried request gets the reference already issued.
function createJob(sandbox: Sandbox, jobs: Map<string, Job>, prefix: string, key: string, lineId: string, what: string, state: string): Job {
  const existing = [...jobs.values()].find((job) => job.key === key);
  if (existing) return existing;
  const job = { ref: `${prefix}-${sandbox.nextRef++}`, key, lineId, what, state };
  jobs.set(job.ref, job);
  return job;
}

function updateJob(jobs: Map<string, Job>, ref: string, state: string, reply: FastifyReply) {
  const job = jobs.get(ref);
  if (!job) return reply.code(404).send({ error: `no ${ref}` });
  job.state = state;
  return { state };
}

// --- Product catalogue ------------------------------------------------------------------------------

app.register(async (catalogue) => {
  catalogue.addHook('onRequest', simulated('catalogue'));

  catalogue.get('/catalogue/routes', async (request) => ({ routes: request.sandbox.routes }));

  catalogue.get<{ Params: { product: string; version: string } }>('/catalogue/routes/:product/:version', async (request, reply) => {
    const { product, version } = request.params;
    const versions = request.sandbox.routes.filter((r) => r.product === product);
    const route = version === 'current' ? versions.at(-1) : versions.find((r) => r.version === Number(version));
    if (!route) return reply.code(404).send({ error: `no route for ${product} version ${version}` });
    return route;
  });

  // Publishes the next version. The fulfilment API checks the route before it gets here.
  catalogue.post<{ Params: { product: string }; Body: { description: string; stages: unknown[] } }>(
    '/catalogue/routes/:product',
    async (request, reply) => {
      const { product } = request.params;
      const { routes } = request.sandbox;
      const versions = routes.filter((r) => r.product === product);
      if (versions.length === 0) return reply.code(404).send({ error: `unknown product ${product}` });
      if (versions.length >= ROUTE_VERSION_LIMIT) {
        return reply.code(409).send({ error: `${product} already has ${ROUTE_VERSION_LIMIT} versions; reset the sandbox to start again` });
      }
      const route = { product, version: versions.at(-1)!.version + 1, description: request.body.description, stages: request.body.stages, publishedAt: now() };
      routes.push(route);
      return route;
    },
  );
});

// --- Portfolio ---------------------------------------------------------------------------------------

app.register(async (portfolio) => {
  portfolio.addHook('onRequest', simulated('portfolio'));

  portfolio.post<{ Body: { accountId: string; orderId: string; lines: { lineId: string; product: string; replaces?: string }[] } }>(
    '/portfolio/registerPortfolioChanges',
    async (request) => {
      const { accountId, orderId, lines } = request.body;
      const { rows } = request.sandbox;
      // Idempotent: a retried registration keeps the existing rows.
      for (const line of lines) {
        if (!rows.has(line.lineId)) {
          rows.set(line.lineId, { ...line, accountId, orderId, status: 'BEGIN', history: [{ at: now(), text: 'Registered (BEGIN)' }] });
        }
      }
      return { registered: lines.length };
    },
  );

  portfolio.post<{ Params: { lineId: string }; Body: { status: RowStatus; reason: string } }>(
    '/portfolio/rows/:lineId/status',
    async (request, reply) => {
      const row = request.sandbox.rows.get(request.params.lineId);
      if (!row) return reply.code(404).send({ error: `no portfolio row for ${request.params.lineId}` });
      const { status, reason } = request.body;
      if (row.status === status) return { status }; // a retry of a move that already happened
      if (!ALLOWED[row.status].includes(status)) {
        return reply.code(409).send({ error: `row ${row.lineId} can't move ${row.status} -> ${status}` });
      }
      row.history.push({ at: now(), text: `${row.status} -> ${status} (${reason})` });
      row.status = status;
      return { status };
    },
  );

  portfolio.post<{ Params: { lineId: string }; Body: { note: string } }>('/portfolio/rows/:lineId/events', async (request, reply) => {
    const row = request.sandbox.rows.get(request.params.lineId);
    if (!row) return reply.code(404).send({ error: `no portfolio row for ${request.params.lineId}` });
    if (row.history.at(-1)?.text !== request.body.note) row.history.push({ at: now(), text: request.body.note });
    return { status: row.status };
  });
});

// --- SNS/OSS provider --------------------------------------------------------------------------------

app.register(async (provider) => {
  provider.addHook('onRequest', simulated('provider'));

  provider.post<{ Body: { lineId: string; accountId: string; type: ProviderOrder['type']; migrateFrom?: string } }>(
    '/provider/orders',
    async (request, reply) => {
      const { lineId, accountId, type, migrateFrom } = request.body;
      const sandbox = request.sandbox;
      const existing = [...sandbox.providerOrders.values()].find((o) => o.lineId === lineId);
      if (existing) return { providerOrderRef: existing.providerOrderRef };
      if (migrateFrom) {
        const from = sandbox.providerOrders.get(migrateFrom);
        if (!from) return reply.code(404).send({ error: `no provider order ${migrateFrom} to migrate from` });
        from.state = 'MIGRATED';
      }
      const providerOrderRef = `SNS-${sandbox.nextRef++}`;
      sandbox.providerOrders.set(providerOrderRef, { providerOrderRef, lineId, accountId, type, migrateFrom, state: 'OPEN' });
      return { providerOrderRef };
    },
  );

  provider.post<{ Params: { ref: string } }>('/provider/orders/:ref/cease', async (request, reply) => {
    const order = request.sandbox.providerOrders.get(request.params.ref);
    if (!order) return reply.code(404).send({ error: `no provider order ${request.params.ref}` });
    order.state = 'CEASE_REQUESTED';
    return { state: order.state };
  });
});

// --- Logistics, field engineering, partner ----------------------------------------------------------

app.register(async (logistics) => {
  logistics.addHook('onRequest', simulated('logistics'));
  logistics.post<{ Body: { lineId: string; stepId: string; item: string } }>('/logistics/consignments', async (request) => {
    const { lineId, stepId, item } = request.body;
    const sandbox = request.sandbox;
    return { consignmentRef: createJob(sandbox, sandbox.consignments, 'CON', `${lineId}/${stepId}`, lineId, item, 'DISPATCHED').ref };
  });
  logistics.post<{ Params: { ref: string } }>('/logistics/consignments/:ref/recall', async (request, reply) =>
    updateJob(request.sandbox.consignments, request.params.ref, 'RECALL_BOOKED', reply),
  );
});

app.register(async (engineering) => {
  engineering.addHook('onRequest', simulated('engineering'));
  engineering.post<{ Body: { lineId: string; stepId: string; job: string } }>('/engineering/visits', async (request) => {
    const { lineId, stepId, job } = request.body;
    const sandbox = request.sandbox;
    return { visitRef: createJob(sandbox, sandbox.visits, 'VIS', `${lineId}/${stepId}`, lineId, job, 'BOOKED').ref };
  });
  engineering.post<{ Params: { ref: string } }>('/engineering/visits/:ref/cancel', async (request, reply) =>
    updateJob(request.sandbox.visits, request.params.ref, 'CANCELLED', reply),
  );
});

app.register(async (partner) => {
  partner.addHook('onRequest', simulated('partner'));
  partner.post<{ Body: { lineId: string; partner: string } }>('/partner/accounts', async (request) => {
    const { lineId, partner: name } = request.body;
    const sandbox = request.sandbox;
    return { partnerRef: createJob(sandbox, sandbox.partnerAccounts, 'NFX', lineId, lineId, name, 'REQUESTED').ref };
  });
  partner.post<{ Params: { ref: string } }>('/partner/accounts/:ref/deactivate', async (request, reply) =>
    updateJob(request.sandbox.partnerAccounts, request.params.ref, 'DEACTIVATED', reply),
  );
});

// --- Billing -----------------------------------------------------------------------------------------

app.register(async (billing) => {
  billing.addHook('onRequest', simulated('billing'));
  billing.post<{ Body: { lineId: string; accountId: string; product: string } }>('/billing/subscriptions', async (request) => {
    const { lineId, accountId, product } = request.body;
    const { subscriptions } = request.sandbox;
    if (!subscriptions.has(lineId)) subscriptions.set(lineId, { lineId, accountId, product, since: now() });
    return subscriptions.get(lineId);
  });
  billing.post<{ Params: { lineId: string } }>('/billing/subscriptions/:lineId/stop', async (request, reply) => {
    const subscription = request.sandbox.subscriptions.get(request.params.lineId);
    if (!subscription) return reply.code(404).send({ error: `no subscription for ${request.params.lineId}` });
    subscription.until ??= now();
    return subscription;
  });
});

// --- Admin, used by the console's drawer through the fulfilment API ---------------------------------

app.get('/admin/state', async (request) => {
  const sandbox = request.sandbox;
  return {
    modes: sandbox.modes,
    portfolioRows: [...sandbox.rows.values()].reverse(),
    providerOrders: [...sandbox.providerOrders.values()].reverse(),
    consignments: [...sandbox.consignments.values()].reverse(),
    visits: [...sandbox.visits.values()].reverse(),
    partnerAccounts: [...sandbox.partnerAccounts.values()].reverse(),
    subscriptions: [...sandbox.subscriptions.values()].reverse(),
  };
});

// The catalogue's routes without its simulated health, so the console's Routes page always loads.
app.get('/admin/routes', async (request) => ({ routes: request.sandbox.routes }));

app.put<{ Params: { system: string }; Body: { mode: Mode } }>('/admin/systems/:system', async (request, reply) => {
  const system = request.params.system as System;
  const { mode } = request.body;
  if (!SYSTEMS.includes(system) || !['healthy', 'slow', 'failing'].includes(mode)) {
    return reply.code(400).send({ error: `expected system ${SYSTEMS.join('|')} and mode healthy|slow|failing` });
  }
  request.sandbox.modes[system] = mode;
  return { modes: request.sandbox.modes };
});

// Resets the caller's sandbox only.
app.post('/admin/reset', async (request) => {
  const key = request.headers[SANDBOX_HEADER] as string;
  const sandbox = freshSandbox();
  sandboxes.set(key, sandbox);
  return { modes: sandbox.modes };
});

const port = Number(process.env.PORT ?? 8090);
await app.listen({ host: '0.0.0.0', port });
console.log(`level=INFO msg="downstream systems listening" port=${port}`);
