const client = require('prom-client');

/**
 * Prometheus metrics. Every service exposes GET /metrics (inside the Docker network only;
 * the gateway never routes it). Prometheus scrapes it every 5 s and Grafana draws the dashboard.
 *
 * - Node.js process metrics (CPU, memory, event loop lag)  -> default metrics
 * - http_requests_total{service,method,route,status}        -> traffic and error rate
 * - http_request_duration_seconds{service,method,route}     -> latency (histogram)
 * - business_events_total{service,event,outcome}            -> orders, tickets, stock movements, purchase orders, wallet
 */
const registry = new client.Registry();
let service = 'unknown';

const httpRequests = new client.Counter({
  name: 'http_requests_total',
  help: 'HTTP requests handled, by route and status code',
  labelNames: ['service', 'method', 'route', 'status'],
  registers: [registry],
});

const httpDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['service', 'method', 'route'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

const businessEvents = new client.Counter({
  name: 'business_events_total',
  help: 'Business events, e.g. event="payment" outcome="SUCCESS"',
  labelNames: ['service', 'event', 'outcome'],
  registers: [registry],
});

function init(serviceName) {
  service = serviceName;
  registry.setDefaultLabels({ service });
  client.collectDefaultMetrics({ register: registry });
}

/** Route template (e.g. /payments/:id) instead of the real URL, so IDs do not explode the label count. */
function routeOf(req) {
  if (req.route?.path) return (req.baseUrl || '') + req.route.path;
  return req.routeLabel || 'unmatched';
}

function middleware(req, res, next) {
  if (req.path === '/metrics' || req.path === '/health') return next();
  const end = httpDuration.startTimer();
  res.on('finish', () => {
    const route = routeOf(req);
    httpRequests.inc({ service, method: req.method, route, status: String(res.statusCode) });
    end({ service, method: req.method, route });
  });
  next();
}

async function handler(req, res) {
  res.set('content-type', registry.contentType);
  res.end(await registry.metrics());
}

/** Create the counters at 0 on startup, so Prometheus' increase() also counts their very first event. */
function declare(name, outcomes) {
  for (const outcome of outcomes) businessEvents.inc({ service, event: name, outcome }, 0);
}

/** Count a business event: event('payment', 'SUCCESS'), event('otp_verify', 'INVALID'), ... */
function event(name, outcome, count = 1) {
  businessEvents.inc({ service, event: name, outcome: String(outcome) }, count);
}

module.exports = { init, middleware, handler, event, declare, registry };
