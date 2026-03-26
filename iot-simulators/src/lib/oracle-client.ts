// iot-simulators/src/lib/oracle-client.ts
// HMAC signing must match buildSignaturePayload() in oracle.middleware.ts exactly.
// Payload: METHOD|RELATIVE_PATH|TIMESTAMP|SHA256(BODY)

import axios, { AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import crypto from 'crypto';
import dotenv from 'dotenv';

dotenv.config();

const BACKEND_URL = process.env.BACKEND_URL   ?? 'http://localhost:3001';
const HMAC_SECRET = process.env.DEVICE_HMAC_SECRET ?? 'dev-api-key-change-me';

export interface DeviceIdentity {
  deviceId:  string;
  kmsKeyId:  string;
  capId:     string;
}

function buildSignaturePayload(
  method: string,
  path: string,
  timestamp: string,
  body: string,
): string {
  const bodyHash = crypto.createHash('sha256').update(body).digest('hex');
  return `${method.toUpperCase()}|${path}|${timestamp}|${bodyHash}`;
}

export function createOracleClient(identity: DeviceIdentity): AxiosInstance {
  const client = axios.create({
    baseURL: `${BACKEND_URL}/api`,
    timeout: 30_000,
    headers: { 'Content-Type': 'application/json' },
  });

  client.interceptors.request.use((config: InternalAxiosRequestConfig) => {
    const timestamp = Date.now().toString();
    const method    = (config.method ?? 'GET').toUpperCase();
    // Use the relative path only (no /api prefix — matches req.originalUrl.slice(4))
    const path      = config.url ?? '/';
    const body      = JSON.stringify(config.data ?? {});
    const payload   = buildSignaturePayload(method, path, timestamp, body);
    const signature = crypto
      .createHmac('sha256', HMAC_SECRET)
      .update(payload)
      .digest('hex');

    config.headers['x-oracle-signature'] = signature;
    config.headers['x-oracle-timestamp'] = timestamp;
    config.headers['x-device-id']        = identity.deviceId;

    return config;
  });

  return client;
}

export const STATE_NAMES: Record<number, string> = {
  0: 'CheckedIn',
  1: 'SecurityCleared',
  2: 'Loaded',
  3: 'InTransit',
  4: 'Unloaded',
  5: 'OnConveyor',
  6: 'Delivered',
  7: 'Flagged',
  8: 'ExceptionResolved',
};
