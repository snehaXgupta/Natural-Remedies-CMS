import fs from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';
import env from '../config/env.js';

/**
 * Every mail driver implements send({ to, subject, text, html }) and returns
 * { messageId }. It throws on failure; the notification service decides
 * whether to retry.
 */

/** Development: write each message as a standard .eml file. */
function fileDriver(dir) {
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  return {
    name: 'file',
    async send(msg) {
      const info = await stream.sendMail({ from: env.MAIL_FROM, ...msg });
      await fs.mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const safeTo = String(msg.to).replace(/[^a-z0-9@._-]/gi, '_');
      await fs.writeFile(path.join(dir, `${stamp}_${safeTo}.eml`), info.message);
      return { messageId: info.messageId };
    },
  };
}

/** Production: the company's SMTP relay with automatic port 587 / 465 fallback. */
function smtpDriver() {
  const isExplicit465 = Number(env.SMTP_PORT) === 465 || env.SMTP_SECURE === 'true' || env.SMTP_SECURE === true;
  // Gmail on cloud platforms (e.g. Render) blocks/times out on port 587 STARTTLS,
  // whereas port 465 SSL is direct, fast, and works reliably.
  const isGmail = (env.SMTP_HOST || '').toLowerCase().includes('gmail');
  const prefer465 = isExplicit465 || isGmail;

  const createTransport = (port, secure) =>
    nodemailer.createTransport({
      host: env.SMTP_HOST || 'smtp.gmail.com',
      port,
      secure,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
      connectionTimeout: 8_000,
      socketTimeout: 20_000,
    });

  const primaryPort = prefer465 ? 465 : (Number(env.SMTP_PORT) || 587);
  const primarySecure = prefer465 ? true : isExplicit465;
  const fallbackPort = prefer465 ? 587 : 465;
  const fallbackSecure = !primarySecure;

  const primary = createTransport(primaryPort, primarySecure);
  const fallback = createTransport(fallbackPort, fallbackSecure);

  return {
    name: 'smtp',
    async send(msg) {
      try {
        const info = await primary.sendMail({ from: env.MAIL_FROM, ...msg });
        if (info.rejected?.length) throw new Error(`Rejected by mail server: ${info.rejected.join(', ')}`);
        return { messageId: info.messageId };
      } catch (err) {
        // If connection timeout or refused on primary port, automatically fallback to alternative port
        const isConnErr = err.message && (
          err.message.includes('timeout') ||
          err.message.includes('ECONNREFUSED') ||
          err.message.includes('ETIMEDOUT') ||
          err.message.includes('ESOCKET') ||
          err.code === 'ETIMEDOUT' ||
          err.code === 'ECONNREFUSED'
        );
        if (isConnErr) {
          console.warn(`[Mailer] Primary SMTP transport (port ${primaryPort}) failed (${err.message}), trying fallback port ${fallbackPort}...`);
          const fallbackInfo = await fallback.sendMail({ from: env.MAIL_FROM, ...msg });
          if (fallbackInfo.rejected?.length) throw new Error(`Rejected by fallback mail server: ${fallbackInfo.rejected.join(', ')}`);
          return { messageId: fallbackInfo.messageId };
        }
        throw err;
      }
    },
  };
}

/** HTTPS API Driver for Resend (bypasses cloud SMTP port blocks) */
function resendDriver(apiKey) {
  return {
    name: 'resend',
    async send(msg) {
      const sendWithFrom = async (fromAddress) => {
        return fetch('https://api.resend.com/emails', {
          method: 'POST',
          signal: AbortSignal.timeout(15_000),
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromAddress,
            to: Array.isArray(msg.to) ? msg.to : [msg.to],
            ...(msg.cc?.length ? { cc: Array.isArray(msg.cc) ? msg.cc : [msg.cc] } : {}),
            ...(msg.bcc?.length ? { bcc: Array.isArray(msg.bcc) ? msg.bcc : [msg.bcc] } : {}),
            subject: msg.subject,
            html: msg.html,
            text: msg.text,
            ...(msg.attachments?.length
              ? {
                  attachments: msg.attachments
                    .filter((a) => a.content)
                    .map((a) => ({
                      filename: a.filename,
                      content: Buffer.isBuffer(a.content) ? a.content.toString('base64') : String(a.content),
                    })),
                }
              : {}),
          }),
        });
      };

      const preferredFrom = env.RESEND_FROM || (env.MAIL_FROM.includes('<') ? env.MAIL_FROM : `VetAura Quality Assurance <${env.MAIL_FROM}>`);
      let res = await sendWithFrom(preferredFrom);
      let data = await res.json();

      // If custom domain is not yet verified on Resend, automatically fallback to Resend's test sender
      const isDomainError = !res.ok && (
        res.status === 403 ||
        data.message?.toLowerCase().includes('domain') ||
        data.error?.message?.toLowerCase().includes('domain')
      );

      if (isDomainError) {
        console.warn(`[Resend] Custom sender '${preferredFrom}' unverified on Resend. Falling back to test sender 'VetAura Quality Assurance <onboarding@resend.dev>'...`);
        const fallbackFrom = 'VetAura Quality Assurance <onboarding@resend.dev>';
        res = await sendWithFrom(fallbackFrom);
        data = await res.json();
      }

      if (!res.ok) throw new Error(data.message || data.error?.message || 'Resend delivery failed');
      return { messageId: data.id };
    },
  };
}

/** HTTPS API Driver for Brevo (Sendinblue) */
function brevoDriver(apiKey) {
  const mapRecipients = (list) =>
    (Array.isArray(list) ? list : [list]).filter(Boolean).map((e) => ({ email: String(e).trim() }));
  const isPlaceholder = (email) => /@(example\.(test|com)|test\.com|dummy\.com|localhost)$/i.test(String(email || '').trim());
  const extractSender = (raw) => {
    const str = String(raw || '').trim().replace(/^['"]|['"]$/g, '');
    const m = str.match(/^\s*"?([^"<]+?)"?\s*<([^>]+)>\s*$/);
    if (m) return { name: m[1].trim(), email: m[2].trim() };
    if (str.includes('@')) return { name: 'VetAura Quality Assurance', email: str };
    return { name: 'VetAura Quality Assurance', email: '' };
  };

  return {
    name: 'brevo',
    async send(msg) {
      if (!apiKey) throw new Error('BREVO_API_KEY is not configured');
      const fromCandidates = [env.BREVO_FROM, env.MAIL_FROM, env.SMTP_USER]
        .map(extractSender)
        .filter((s) => s.email && !isPlaceholder(s.email));
      const chosen = fromCandidates[0];
      if (!chosen) {
        throw new Error('Valid sender email is not configured (set MAIL_FROM or BREVO_FROM to a verified Brevo sender)');
      }
      const senderEmail = chosen.email;
      const senderName = chosen.name || 'VetAura Quality Assurance';

      const payload = {
        sender: { name: senderName, email: senderEmail },
        replyTo: { name: senderName, email: senderEmail },
        to: mapRecipients(msg.to),
        subject: msg.subject,
        htmlContent: msg.html,
        textContent: msg.text,
      };
      if (msg.cc?.length) payload.cc = mapRecipients(msg.cc);
      if (msg.bcc?.length) payload.bcc = mapRecipients(msg.bcc);
      if (msg.attachments?.length) {
        const encoded = msg.attachments
          .filter((a) => a.content)
          .map((a) => ({
            name: a.filename,
            content: Buffer.isBuffer(a.content) ? a.content.toString('base64') : String(a.content),
          }));
        if (encoded.length) payload.attachment = encoded;
      }

      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        headers: {
          'api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const rawText = await res.text();
      let data = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }
      if (!res.ok) {
        throw new Error(data.message || `Brevo delivery failed (HTTP ${res.status})${rawText && !data.message ? `: ${rawText.slice(0, 200)}` : ''}`);
      }
      return { messageId: data.messageId };
    },
  };
}

let driver;

export function mailer() {
  if (!driver) {
    if (env.MAIL_DRIVER === 'brevo') {
      driver = brevoDriver(env.BREVO_API_KEY);
    } else if (env.MAIL_DRIVER === 'smtp') {
      driver = smtpDriver();
    } else if (env.MAIL_DRIVER === 'resend') {
      driver = resendDriver(env.RESEND_API_KEY);
    } else if (env.RESEND_API_KEY) {
      driver = resendDriver(env.RESEND_API_KEY);
    } else if (env.BREVO_API_KEY) {
      driver = brevoDriver(env.BREVO_API_KEY);
    } else {
      driver = fileDriver(env.MAIL_OUTBOX_DIR);
    }
  }
  return driver;
}

/** Tests and scripts can swap the driver. */
export function setMailer(next) {
  driver = next;
}

/**
 * In-memory driver for tests. `failNext(n, message)` makes the next n sends
 * throw, to exercise the retry logic.
 */
export function memoryMailer() {
  const sent = [];
  let failures = 0;
  let failMessage = 'Simulated SMTP failure';
  return {
    name: 'memory',
    sent,
    failNext(n = 1, message = failMessage) {
      failures = n;
      failMessage = message;
    },
    async send(msg) {
      if (failures > 0) {
        failures -= 1;
        throw new Error(failMessage);
      }
      const messageId = `<test-${sent.length + 1}@sfa-cms.test>`;
      sent.push({ ...msg, messageId });
      return { messageId };
    },
  };
}
