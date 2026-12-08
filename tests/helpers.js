const fs = require('fs');
const { randomUUID } = require('crypto');
const { execFileSync } = require('child_process');

const API = process.env.API_URL || 'http://localhost:8080/api';
const MAILPIT = process.env.MAILPIT_URL || 'http://localhost:8025';
const MAIL_LOG = process.env.MAIL_LOG; // local runs with MAIL_MODE=log: path of the notification-service log

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, { token, body, headers = {}, raw } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}

async function login(username, password = '123456') {
  const r = await api('POST', '/auth/login', { body: { username, password } });
  if (r.status !== 200) throw new Error(`login ${username}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.accessToken;
}

/** Place an order as an employee (a new Idempotency-Key unless one is given). */
function placeOrder(token, items, { note, key = randomUUID() } = {}) {
  return api('POST', '/orders', { token, body: { items, ...(note !== undefined ? { note } : {}) }, headers: { 'idempotency-key': key } });
}

/** Emails whose subject contains `subject`, sent to an address containing `to` (notification-service log; Mailpit API when testing offline). */
async function emails(to, subject, { wait = true } = {}) {
  for (let i = 0; i < (wait ? 30 : 1); i++) {
    let found = [];
    if (MAIL_LOG) {
      found = fs
        .readFileSync(MAIL_LOG, 'utf8')
        .split('\n')
        .filter((l) => l.includes('"email sent"'))
        .map((l) => JSON.parse(l))
        .filter((m) => m.to.includes(to) && m.subject.includes(subject))
        .map((m) => ({ subject: m.subject, text: m.text }));
    } else {
      const s = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`).then((r) => r.json()).catch(() => null);
      if (s === null) found = fromDockerLog(to, subject); // Gmail stack: no Mailpit, read what notification-service sent
      for (const m of (s?.messages || []).filter((x) => x.Subject.includes(subject))) {
        found.push({ subject: m.Subject, text: (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`).then((r) => r.json())).Text });
      }
    }
    if (found.length || !wait) return found;
    await sleep(150);
  }
  return [];
}

/** notification-service logs every email it sends (recipient + subject), whatever the SMTP server. */
function fromDockerLog(to, subject) {
  try {
    const out = execFileSync('docker', ['compose', 'logs', '--no-log-prefix', 'notification-service'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out
      .split('\n')
      .filter((l) => l.includes('"email sent"'))
      .map((l) => JSON.parse(l.slice(l.indexOf('{'))))
      .filter((m) => m.to.includes(to) && m.subject.includes(subject))
      .map((m) => ({ subject: m.subject, text: m.text }));
  } catch {
    return [];
  }
}

module.exports = { api, login, placeOrder, emails, sleep, randomUUID };
