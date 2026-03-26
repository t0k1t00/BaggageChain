// backend/src/middleware/oracle.middleware.ts
// Re-enabled HMAC-SHA256 signature verification.
// Payload: METHOD + RELATIVE_PATH + TIMESTAMP + SHA256(BODY)
// Both sides must compute the same string — this version is consistent.

import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { logger } from '../lib/logger';
import { config } from '../lib/config';

const SIGNATURE_WINDOW_MS = 30_000;

// ── Payload builder (shared by client and server) ─────────────────────────────
// IMPORTANT: IoT oracle-client.ts must use this exact same function.

export function buildSignaturePayload(
  method: string,
  path: string,
  timestamp: string,
  body: string,
): string {
  // Hash the body so large payloads don't inflate the HMAC input
  const bodyHash = crypto.createHash('sha256').update(body).digest('hex');
  return `${method.toUpperCase()}|${path}|${timestamp}|${bodyHash}`;
}

// ── Middleware ────────────────────────────────────────────────────────────────

export function requireOracleSignature(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const signature = req.headers['x-oracle-signature'] as string;
  const timestamp = req.headers['x-oracle-timestamp'] as string;
  const deviceId  = req.headers['x-device-id']        as string;

  if (!signature || !timestamp || !deviceId) {
    res.status(401).json({ error: 'Missing oracle authentication headers' });
    return;
  }

  // Timestamp freshness — prevents replay attacks
  const tsMs = parseInt(timestamp, 10);
  if (isNaN(tsMs) || Math.abs(Date.now() - tsMs) > SIGNATURE_WINDOW_MS) {
    res.status(401).json({ error: 'Request timestamp expired or invalid' });
    return;
  }

  // Strip /api prefix so the path matches what the client sends
  const relativePath = req.originalUrl.startsWith('/api')
    ? req.originalUrl.slice(4)
    : req.originalUrl;

  const bodyStr  = JSON.stringify(req.body ?? {});
  const payload  = buildSignaturePayload(req.method, relativePath, timestamp, bodyStr);
  const expected = crypto
    .createHmac('sha256', config.API_KEY)
    .update(payload)
    .digest('hex');

  // Pad both to same length before timing-safe compare
  const sigBuf = Buffer.from(signature.padEnd(expected.length, '0'));
  const expBuf = Buffer.from(expected);

  if (sigBuf.length !== expBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expBuf)) {
    logger.warn('Oracle signature mismatch', { deviceId, relativePath });
    res.status(401).json({ error: 'Invalid oracle signature' });
    return;
  }

  (req as OracleRequest).deviceId = deviceId;
  logger.debug('Oracle request authenticated', { deviceId, path: relativePath });
  next();
}

export interface OracleRequest extends Request {
  deviceId?: string;
}

// ── Per-device rate limiting ──────────────────────────────────────────────────
// Simple sliding window counter per deviceId.

const deviceRequestCounts = new Map<string, { count: number; windowStart: number }>();
const DEVICE_RATE_WINDOW_MS = 60_000;
const DEVICE_RATE_MAX       = 60; // 60 requests per minute per device

export function deviceRateLimit(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const deviceId = req.headers['x-device-id'] as string;
  if (!deviceId) { next(); return; }

  const now     = Date.now();
  const current = deviceRequestCounts.get(deviceId);

  if (!current || now - current.windowStart > DEVICE_RATE_WINDOW_MS) {
    deviceRequestCounts.set(deviceId, { count: 1, windowStart: now });
    next();
    return;
  }

  if (current.count >= DEVICE_RATE_MAX) {
    logger.warn('Device rate limit exceeded', { deviceId });
    res.status(429).json({ error: 'Rate limit exceeded for this device' });
    return;
  }

  current.count++;
  next();
}

// ── Request schema validation ─────────────────────────────────────────────────

export const CheckInSchema = z.object({
  rfidUid:       z.string().min(8).max(64),
  pnr:           z.string().min(6).max(20),
  flightId:      z.number().int().positive(),
  originAirport: z.string().length(3),
  destAirport:   z.string().length(3),
  checkpointId:  z.string().min(4).max(32),
  deviceCapId:   z.string().min(10),
  kmsKeyId:      z.string().default('checkin'),
});

export const AdvanceStateSchema = z.object({
  bagId:        z.string().min(10),
  newState:     z.number().int().min(0).max(8),
  checkpointId: z.string().min(4).max(32),
  deviceCapId:  z.string().min(10),
  kmsKeyId:     z.string(),
});

export const FlagAnomalySchema = z.object({
  bagId:        z.string().min(10),
  anomalyType:  z.number().int().min(0).max(4),
  description:  z.string().max(256),
  checkpointId: z.string().min(4).max(32),
  deviceCapId:  z.string().min(10),
  kmsKeyId:     z.string(),
});

export const ManifestCreateSchema = z.object({
  flightId:      z.number().int().positive(),
  expectedCount: z.number().int().positive(),
  originAirport: z.string().length(3),
  destAirport:   z.string().length(3),
  deviceCapId:   z.string().min(10),
  kmsKeyId:      z.string().default('loader'),
});

export const ManifestBagSchema = z.object({
  flightId:  z.number().int().positive(),
  bagId:     z.string().min(10),
  deviceCapId: z.string().min(10),
  kmsKeyId:  z.string(),
});

export function validate<T>(schema: z.ZodSchema<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: 'Validation failed', issues: result.error.issues });
      return;
    }
    req.body = result.data;
    next();
  };
}
