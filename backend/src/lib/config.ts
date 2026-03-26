// backend/src/lib/config.ts
import dotenv from 'dotenv';
import { z } from 'zod';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const ConfigSchema = z.object({
  SUI_NETWORK:          z.string().default('testnet'),
  SUI_RPC_URL:          z.string().url().default('https://fullnode.testnet.sui.io:443'),
  SUI_WS_URL:           z.string().default('wss://fullnode.testnet.sui.io:443'),

  PACKAGE_ID:           z.string().min(10),
  BAGGAGE_REGISTRY_ID:  z.string().min(10),
  ORACLE_REGISTRY_ID:   z.string().min(10),
  ADMIN_CAP_ID:         z.string().min(10),
  MANIFEST_REGISTRY_ID: z.string().min(5).optional(),

  ADMIN_PRIVATE_KEY:    z.string().min(10),

  // Device keys (optional — loaded into KMS at startup)
  CHECKIN_PRIVATE_KEY:  z.string().optional(),
  SECURITY_PRIVATE_KEY: z.string().optional(),
  LOADER_PRIVATE_KEY:   z.string().optional(),
  RAMP_PRIVATE_KEY:     z.string().optional(),
  CONVEYOR_PRIVATE_KEY: z.string().optional(),
  CLAIM_PRIVATE_KEY:    z.string().optional(),

  PORT:         z.coerce.number().default(3001),
  NODE_ENV:     z.enum(['development', 'production', 'test']).default('development'),

  API_KEY:              z.string().min(8).default('dev-api-key-change-me'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60_000),
  RATE_LIMIT_MAX:       z.coerce.number().default(200),

  ANOMALY_SCAN_TIMEOUT_MINUTES: z.coerce.number().default(30),
  ENABLE_ANOMALY_DETECTION:     z.string().transform(v => v !== 'false').default('true'),

  // Notifications
  SENDGRID_API_KEY:          z.string().optional(),
  SENDGRID_FROM:             z.string().optional(),
  TWILIO_ACCOUNT_SID:        z.string().optional(),
  TWILIO_AUTH_TOKEN:         z.string().optional(),
  TWILIO_FROM_NUMBER:        z.string().optional(),
  ENABLE_EMAIL_NOTIFICATIONS: z.string().default('true'),
  ENABLE_SMS_NOTIFICATIONS:   z.string().default('true'),
  OPS_EMAIL:                  z.string().optional(),
});

function loadConfig() {
  const result = ConfigSchema.safeParse(process.env);
  if (!result.success) {
    console.error('❌ Invalid environment configuration:');
    result.error.issues.forEach(i => console.error(`  ${i.path.join('.')}: ${i.message}`));
    process.exit(1);
  }
  return result.data;
}

export const config = loadConfig();
export type Config = typeof config;
