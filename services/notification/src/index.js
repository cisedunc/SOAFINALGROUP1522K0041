/**
 * notification-service
 * Owns: sending real email through Gmail SMTP (an external service; set SMTP_USER / SMTP_PASS in .env,
 * see README "Email"). No database.
 *
 * Internal (Docker network): POST /internal/notifications/email { to, subject, text, html? }
 *
 * Other modes, never used in the demo:
 *   SMTP_HOST=mailpit (docker compose --profile test)  offline testing inbox
 *   MAIL_MODE=log                                       print emails to the console (local dev without Docker)
 */
const nodemailer = require('nodemailer');
const { z } = require('zod');
const { createApp, start } = require('../../../shared/app');
const { validate, AppError } = require('../../../shared/errors');
const { log } = require('../../../shared/logger');

const SERVICE = 'notification-service';
const PORT = Number(process.env.PORT || 3004);
const MAIL_MODE = process.env.MAIL_MODE || 'smtp';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const SMTP_SECURE = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : SMTP_PORT === 465;
const SMTP_USER = process.env.SMTP_USER || '';
const MAIL_FROM = process.env.MAIL_FROM || (SMTP_USER ? `Bếp Trưa <${SMTP_USER}>` : 'Bếp Trưa <no-reply@localhost>');

const transporter =
  MAIL_MODE === 'log'
    ? nodemailer.createTransport({ jsonTransport: true })
    : nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_SECURE,
        auth: SMTP_USER ? { user: SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      });

// At startup, check that the SMTP server accepts our settings (a wrong or missing Gmail App Password shows up here).
if (MAIL_MODE !== 'log') {
  if (SMTP_HOST === 'smtp.gmail.com' && !SMTP_USER) {
    log(SERVICE, 'error', 'Gmail not configured: set SMTP_USER and SMTP_PASS (App Password) in .env', { host: SMTP_HOST });
  }
  transporter
    .verify()
    .then(() => log(SERVICE, 'info', 'SMTP ready', { host: SMTP_HOST, user: SMTP_USER || null }))
    .catch((err) => log(SERVICE, 'error', 'SMTP check failed', { host: SMTP_HOST, error: err.message }));
}

const app = createApp(SERVICE);

const emailSchema = z.object({
  to: z.email('to must be a valid email'),
  subject: z.string().min(1).max(200),
  text: z.string().min(1),
  html: z.string().optional(),
});

// RFC 2606 reserved domains (the seed placeholders) can never receive mail; skip them instead of making Gmail bounce.
const RESERVED = /@(example\.(com|net|org)|[^@]+\.(example|invalid|test|localhost))$/i;

app.post('/internal/notifications/email', async (req, res) => {
  const mail = validate(emailSchema, req.body);
  if (MAIL_MODE !== 'log' && RESERVED.test(mail.to)) {
    log(SERVICE, 'warn', 'email skipped: placeholder address, run npm run db:reset with SMTP_USER set', { requestId: req.id, to: mail.to, subject: mail.subject });
    return res.status(202).json({ accepted: false, skipped: 'reserved-domain' });
  }
  try {
    const info = await transporter.sendMail({ from: MAIL_FROM, ...mail });
    log(SERVICE, 'info', 'email sent', {
      requestId: req.id,
      to: mail.to,
      subject: mail.subject,
      ...(MAIL_MODE === 'log' ? { text: mail.text } : {}),
    });
    res.status(202).json({ accepted: true, messageId: info.messageId });
  } catch (err) {
    log(SERVICE, 'error', 'email failed', { requestId: req.id, to: mail.to, error: err.message });
    throw new AppError(502, 'EMAIL_SEND_FAILED', 'Could not send email');
  }
});

start(app, SERVICE, PORT);
