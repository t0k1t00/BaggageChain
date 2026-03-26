// backend/src/services/notification.service.ts
// Sends email and SMS notifications on BaggageAnomaly and BaggageDelivered events.
// Uses SendGrid for email and Twilio for SMS.
// In development (no API keys set), logs mock notifications to console.

import { logger } from '../lib/logger';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface PassengerContact {
  email?: string;
  phone?: string;
  name:   string;
}

export interface NotificationPayload {
  bagId:      string;
  flightId:   string;
  event:      'anomaly' | 'delivered' | 'flagged';
  title:      string;
  message:    string;
  contact:    PassengerContact;
}

// ── Off-chain passenger contact store ────────────────────────────────────────
// Keyed by passengerHash. In production this would be a secure encrypted DB.
// The hash links on-chain events to off-chain contact details without storing PII on-chain.

const contactStore = new Map<string, PassengerContact>();

export function registerPassengerContact(
  passengerHash: string,
  contact: PassengerContact,
): void {
  contactStore.set(passengerHash, contact);
}

export function getPassengerContact(passengerHash: string): PassengerContact | null {
  return contactStore.get(passengerHash) ?? null;
}

// ── Provider: SendGrid email ──────────────────────────────────────────────────

async function sendEmail(
  to: string,
  subject: string,
  text: string,
): Promise<void> {
  const apiKey = process.env.SENDGRID_API_KEY;
  const from   = process.env.SENDGRID_FROM ?? 'noreply@baggagechain.io';

  if (!apiKey || apiKey.startsWith('SG.your')) {
    logger.info('[MOCK EMAIL]', { to, subject, text });
    return;
  }

  // Real SendGrid call
  const resp = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method:  'POST',
    headers: {
      Authorization:  `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: to }] }],
      from: { email: from },
      subject,
      content: [{ type: 'text/plain', value: text }],
    }),
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`SendGrid error ${resp.status}: ${err}`);
  }
}

// ── Provider: Twilio SMS ──────────────────────────────────────────────────────

async function sendSms(to: string, body: string): Promise<void> {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken  = process.env.TWILIO_AUTH_TOKEN;
  const from       = process.env.TWILIO_FROM_NUMBER;

  if (!accountSid || accountSid.startsWith('AC_your') || !authToken || !from) {
    logger.info('[MOCK SMS]', { to, body });
    return;
  }

  const url  = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  const creds = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const params = new URLSearchParams({ To: to, From: from, Body: body });

  const resp = await fetch(url, {
    method:  'POST',
    headers: {
      Authorization:  `Basic ${creds}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Twilio error ${resp.status}: ${err}`);
  }
}

// ── Notification dispatcher ───────────────────────────────────────────────────

export async function sendNotification(payload: NotificationPayload): Promise<void> {
  const { contact, title, message, bagId } = payload;

  const promises: Promise<void>[] = [];

  if (contact.email && process.env.ENABLE_EMAIL_NOTIFICATIONS !== 'false') {
    promises.push(
      sendEmail(contact.email, title, message).catch(err =>
        logger.error('Email notification failed', { bagId, err: err.message }),
      ),
    );
  }

  if (contact.phone && process.env.ENABLE_SMS_NOTIFICATIONS !== 'false') {
    const smsBody = `${title}: ${message}`;
    promises.push(
      sendSms(contact.phone, smsBody).catch(err =>
        logger.error('SMS notification failed', { bagId, err: err.message }),
      ),
    );
  }

  await Promise.allSettled(promises);
  logger.info('Notification dispatched', { bagId, event: payload.event });
}

// ── Event handlers (called from event listener) ───────────────────────────────

export async function notifyAnomaly(
  bagId: string,
  flightId: string,
  anomalyType: number,
  description: string,
  passengerHash: string,
): Promise<void> {
  const contact = getPassengerContact(passengerHash);
  if (!contact) return; // No contact registered for this passenger hash

  const typeNames: Record<number, string> = {
    0: 'Missing scan',
    1: 'Unexpected routing',
    2: 'Manifest mismatch',
    3: 'Duplicate scan detected',
    4: 'Unexpected arrival',
  };

  await sendNotification({
    bagId,
    flightId,
    event:   'anomaly',
    title:   `Baggage alert — Flight ${flightId}`,
    message: `${typeNames[anomalyType] ?? 'Anomaly detected'}: ${description}. Our team has been notified.`,
    contact,
  });
}

export async function notifyDelivered(
  bagId: string,
  flightId: string,
  destAirport: string,
  passengerHash: string,
): Promise<void> {
  const contact = getPassengerContact(passengerHash);
  if (!contact) return;

  await sendNotification({
    bagId,
    flightId,
    event:   'delivered',
    title:   `Your bag has arrived — ${destAirport}`,
    message: `Your baggage for flight ${flightId} is now on the reclaim belt at ${destAirport}. Track at: https://baggagechain.io/track/${bagId}`,
    contact,
  });
}

export async function notifyManifestMismatch(
  flightId: string,
  expectedCount: number,
  actualCount: number,
  missingCount: number,
): Promise<void> {
  // Manifest mismatch notifications go to ops team, not passengers
  const opsEmail = process.env.OPS_EMAIL;
  if (!opsEmail) {
    logger.warn('[MOCK OPS ALERT] Manifest mismatch', { flightId, expectedCount, actualCount, missingCount });
    return;
  }

  await sendEmail(
    opsEmail,
    `ALERT: Baggage manifest mismatch — Flight ${flightId}`,
    `Flight ${flightId} manifest mismatch detected.\nExpected: ${expectedCount}\nActual unloaded: ${actualCount}\nMissing: ${missingCount}\n\nImmediate investigation required.`,
  ).catch(err => logger.error('Ops email failed', { err: err.message }));
}
