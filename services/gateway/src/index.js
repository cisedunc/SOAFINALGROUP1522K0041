/**
 * api-gateway — the only service exposed to the browser.
 * - routes /api/* to the right service (and nothing else: /internal/* is never reachable)
 * - verifies the JWT and forwards the user id and role as X-User-Id / X-User-Role
 *   (any client-sent X-User-Id / X-User-Role is dropped)
 * - authorization by role: EMPLOYEE orders, KITCHEN works the kitchen board, MANAGER runs menu, stock and
 *   reports (403 otherwise); every service checks the role again (defence in depth)
 * - API protection: rate limit per client IP, and a lock-out after repeated failed logins
 * - assigns X-Request-Id for tracing across services
 * - serves the API documentation (Swagger UI) at /api/docs
 */
const fs = require('fs');
const path = require('path');
const cors = require('cors');
const yaml = require('js-yaml');
const swaggerUi = require('swagger-ui-express');
const jwt = require('jsonwebtoken');
const { createProxyMiddleware } = require('http-proxy-middleware');
const { createApp, start } = require('../../../shared/app');
const { AppError, unauthorized, forbidden, notFoundError } = require('../../../shared/errors');
const { log } = require('../../../shared/logger');

const SERVICE = 'api-gateway';
const PORT = Number(process.env.PORT || 8080);
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
if (!process.env.JWT_SECRET || /change-me/.test(JWT_SECRET)) {
  log(SERVICE, 'warn', 'JWT_SECRET is not set or is the example value: set a long random secret in .env before deploying');
}

const ACCOUNT_URL = process.env.ACCOUNT_URL || 'http://localhost:3001';
const MENU_URL = process.env.MENU_URL || 'http://localhost:3002';
const ORDER_URL = process.env.ORDER_URL || 'http://localhost:3003';
const INVENTORY_URL = process.env.INVENTORY_URL || 'http://localhost:3005';
const KITCHEN_URL = process.env.KITCHEN_URL || 'http://localhost:3006';
const REPORT_URL = process.env.REPORT_URL || 'http://localhost:3007';
const RATE_LIMIT_PER_MINUTE = Number(process.env.RATE_LIMIT_PER_MINUTE || 600);
const LOGIN_FAILURES_MAX = Number(process.env.LOGIN_FAILURES_MAX || 10); // per IP per 5 minutes

// First match wins, so the more specific prefixes come first.
const STAFF = ['KITCHEN', 'MANAGER'];
const routes = [
  { prefix: '/api/auth', target: ACCOUNT_URL, public: true },
  { prefix: '/api/users', target: ACCOUNT_URL },
  { prefix: '/api/wallet', target: ACCOUNT_URL, roles: ['EMPLOYEE'] },
  { prefix: '/api/manager/employees', target: ACCOUNT_URL, roles: ['MANAGER'] },
  { prefix: '/api/manager/wallets', target: ACCOUNT_URL, roles: ['MANAGER'] },
  { prefix: '/api/menu', target: MENU_URL },
  { prefix: '/api/manager/dishes', target: MENU_URL, roles: ['MANAGER'] },
  { prefix: '/api/manager/menus', target: MENU_URL, roles: ['MANAGER'] },
  { prefix: '/api/orders', target: ORDER_URL, roles: ['EMPLOYEE'] },
  { prefix: '/api/staff/orders', target: ORDER_URL, roles: STAFF },
  { prefix: '/api/manager/orders', target: ORDER_URL, roles: ['MANAGER'] },
  { prefix: '/api/kitchen', target: KITCHEN_URL, roles: STAFF },
  { prefix: '/api/manager/inventory', target: INVENTORY_URL, roles: ['MANAGER'] },
  { prefix: '/api/manager/reports', target: REPORT_URL, roles: ['MANAGER'] },
];
const matches = (path, prefix) => path === prefix || path.startsWith(prefix + '/');

// Body must stay unparsed so the proxy can stream it to the service.
const app = createApp(SERVICE, { parseJson: false });
app.set('trust proxy', 'loopback, linklocal, uniquelocal'); // behind nginx / ngrok: real client IP from X-Forwarded-For

app.use(
  cors({
    origin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(','),
    exposedHeaders: ['x-request-id'],
  }),
);

// API documentation (public): Swagger UI at /api/docs, raw spec at /api/openapi.json
const spec = yaml.load(fs.readFileSync(path.join(__dirname, '../../../docs/openapi.yaml'), 'utf8'));
app.get('/api/openapi.json', (req, res) => res.json(spec));
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'Canteen API' }));

// ---------- API protection: fixed-window rate limits, in memory (one gateway instance) ----------
const windows = new Map(); // key -> { count, resetAt }
function hit(key, windowMs) {
  const now = Date.now();
  let w = windows.get(key);
  if (!w || w.resetAt <= now) windows.set(key, (w = { count: 0, resetAt: now + windowMs }));
  w.count++;
  return w;
}
const peek = (key) => {
  const w = windows.get(key);
  return w && w.resetAt > Date.now() ? w : null;
};
setInterval(() => {
  const now = Date.now();
  for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
}, 60_000).unref();

function tooMany(res, w, message) {
  const retryAfter = Math.max(Math.ceil((w.resetAt - Date.now()) / 1000), 1);
  res.set('Retry-After', String(retryAfter));
  return new AppError(429, 'TOO_MANY_REQUESTS', message, { retryAfter });
}

app.use('/api', (req, res, next) => {
  req.routeLabel = routes.find((r) => matches(req.originalUrl.split('?')[0], r.prefix))?.prefix || 'unknown'; // metrics label
  const w = hit(`all:${req.ip}`, 60_000);
  if (w.count > RATE_LIMIT_PER_MINUTE) throw tooMany(res, w, 'Too many requests, please slow down');

  if (req.path === '/auth/login') {
    // Brute-force protection: after LOGIN_FAILURES_MAX failed logins from one IP, block logins for 5 minutes
    const failed = peek(`login-fail:${req.ip}`);
    if (failed && failed.count >= LOGIN_FAILURES_MAX) throw tooMany(res, failed, 'Too many failed logins, try again later');
    res.on('finish', () => {
      if (res.statusCode === 401) hit(`login-fail:${req.ip}`, 5 * 60_000);
    });
  }
  next();
});

// ---------- Authentication + authorization ----------
app.use('/api', (req, res, next) => {
  delete req.headers['x-user-id'];
  delete req.headers['x-user-role'];
  const route = routes.find((r) => matches(req.originalUrl.split('?')[0], r.prefix));
  if (!route) throw notFoundError('ROUTE_NOT_FOUND', `No route for ${req.method} ${req.originalUrl}`);
  if (route.public) return next();

  const [scheme, token] = (req.get('authorization') || '').split(' ');
  if (scheme !== 'Bearer' || !token) throw unauthorized('UNAUTHENTICATED', 'Missing bearer token');
  let claims;
  try {
    claims = jwt.verify(token, JWT_SECRET);
  } catch {
    throw unauthorized('INVALID_TOKEN', 'Token is invalid or expired');
  }
  const role = claims.role;
  if (route.roles && !route.roles.includes(role)) throw forbidden('FORBIDDEN', `This action requires the ${route.roles.join(' or ')} role`);
  req.headers['x-user-id'] = String(claims.sub);
  req.headers['x-user-role'] = role;
  next();
});

// Routing: /api/orders/123 -> ORDER_URL/orders/123
for (const r of routes) {
  app.use(
    createProxyMiddleware({
      target: r.target,
      changeOrigin: true,
      pathFilter: r.prefix,
      pathRewrite: { '^/api': '' },
      on: {
        error: (err, req, res) => {
          log(SERVICE, 'error', 'proxy error', { requestId: req.id, target: r.target, error: err.message });
          if (res.headersSent) return res.end();
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 503,
              code: 'SERVICE_UNAVAILABLE',
              message: 'Upstream service is unavailable',
              path: req.originalUrl,
              requestId: req.id,
              timestamp: new Date().toISOString(),
            }),
          );
        },
      },
    }),
  );
}

start(app, SERVICE, PORT);
