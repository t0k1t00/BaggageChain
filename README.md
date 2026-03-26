# BaggageChain v2 — Upgrade Guide

This package contains **only the new and changed files** for upgrading your working v1 system to production-grade v2. Do not replace your entire project — copy the files as described below.

---

## What's new in v2

| Feature | Status |
|---|---|
| `flight_manifest.move` — 5th Move module | New |
| HMAC request signing — re-enabled and fixed | Fixed |
| KMS abstraction — keys never exposed | New |
| Redis-abstracted nonce store | New |
| Notification service (email + SMS) | New |
| Event indexer (in-memory, DB-ready) | New |
| Admin dashboard `/dashboard` | New |
| QR code on tracking page | New |
| Human-readable timestamps | New |
| Per-device rate limiting | New |
| Manifest API routes | New |
| Dashboard API routes | New |

---

## How to apply the upgrade

### Step 1 — Copy new contract

```bash
cp contracts/sources/flight_manifest.move  <your-project>/contracts/sources/
```

No changes needed to the 4 existing Move files.

### Step 2 — Update Move.toml version

Change `version = "1.0.0"` to `version = "2.0.0"` in your `contracts/Move.toml`.

### Step 3 — Redeploy contracts

```bash
cd <your-project>/contracts
sui client publish --gas-budget 300000000 --json > deploy-output.json
```

Extract the new `ManifestRegistry` object ID:

```bash
python3 -c "
import json, sys
data = json.load(open('deploy-output.json'))
for c in data['objectChanges']:
    if c.get('type') == 'created' and 'ManifestRegistry' in str(c.get('objectType','')):
        print('MANIFEST_REGISTRY_ID=' + c['objectId'])
"
```

Add this to `backend/.env`.

### Step 4 — Copy backend files

Replace these files in your `backend/src/`:

```
lib/kms.ts                          ← new
lib/nonce-store.ts                  ← new
lib/event-indexer.ts                ← new
lib/config.ts                       ← updated (adds MANIFEST_REGISTRY_ID + notification vars)
middleware/oracle.middleware.ts     ← updated (HMAC re-enabled, per-device rate limit)
services/baggage.service.ts         ← updated (uses KMS + nonce store)
services/manifest.service.ts        ← new
services/notification.service.ts    ← new
services/event-listener.service.ts  ← updated (feeds indexer + notifications)
api/manifest.routes.ts              ← new
api/dashboard.routes.ts             ← new
index.ts                            ← updated (wires new routes + KMS init)
```

### Step 5 — Copy IoT simulator files

```
iot-simulators/src/lib/oracle-client.ts   ← updated (HMAC fixed)
iot-simulators/src/simulate-journey.ts    ← updated (manifest integration)
```

### Step 6 — Copy frontend files

```
frontend/src/pages/dashboard.tsx         ← new
frontend/src/pages/track/[id].tsx        ← updated (QR + timestamps)
```

### Step 7 — Update backend/.env

Add to your existing `.env`:

```dotenv
MANIFEST_REGISTRY_ID=0x...       # from redeploy

# Notifications (optional — mocked if keys not set)
SENDGRID_API_KEY=SG.your_key
SENDGRID_FROM=noreply@baggagechain.io
TWILIO_ACCOUNT_SID=AC_your_sid
TWILIO_AUTH_TOKEN=your_token
TWILIO_FROM_NUMBER=+1234567890
ENABLE_EMAIL_NOTIFICATIONS=true
ENABLE_SMS_NOTIFICATIONS=true
OPS_EMAIL=ops@airport.example.com

# Device keys (now loaded into KMS, keep existing values)
CHECKIN_PRIVATE_KEY=suiprivkey1q...
SECURITY_PRIVATE_KEY=suiprivkey1q...
LOADER_PRIVATE_KEY=suiprivkey1q...
RAMP_PRIVATE_KEY=suiprivkey1q...
CONVEYOR_PRIVATE_KEY=suiprivkey1q...
CLAIM_PRIVATE_KEY=suiprivkey1q...
```

### Step 8 — Update iot-simulators/.env

Change `devicePrivKey` references — v2 uses `kmsKeyId` instead:

```dotenv
# Existing device keys remain — they're now loaded via KMS
# Only DEVICE_HMAC_SECRET must match API_KEY in backend/.env
DEVICE_HMAC_SECRET=change-this-to-a-strong-secret-min-32-chars
```

### Step 9 — Re-run device setup (optional)

If you want fresh device keypairs with correct bech32 format:

```bash
cd scripts && npm run setup-devices
```

### Step 10 — Start everything

```bash
# Terminal 1
cd backend && npm run dev

# Terminal 2
cd frontend && npm run dev

# Terminal 3
cd iot-simulators && npm run simulate
```

---

## Verifying the upgrade

```bash
# Health check — should show manifest registry ID
curl http://localhost:3001/health

# Dashboard stats
curl http://localhost:3001/api/dashboard/stats

# After simulation — check manifest status
curl http://localhost:3001/api/manifest/178
```

Expected manifest response:
```json
{
  "flightId": 178,
  "expectedCount": 1,
  "loadedCount": 1,
  "unloadedCount": 1,
  "hasMismatch": false,
  "status": 4
}
```

---

## HMAC signing — what changed

v1 had signing disabled. v2 uses this payload format on both client and server:

```
payload = METHOD|RELATIVE_PATH|TIMESTAMP|SHA256(BODY)
```

The key change from v1: the path is the relative path only (e.g. `/baggage/checkin`), and the body is hashed with SHA-256 before being included. Both sides call the same `buildSignaturePayload()` function — the server in `oracle.middleware.ts`, the client in `oracle-client.ts`.

---

## KMS — what changed

v1 called `loadKeypair(params.devicePrivKey)` and passed raw private keys through the API. v2 loads all keys into the KMS at startup and references them by `kmsKeyId` string (`"checkin"`, `"loader"`, etc.). Raw key bytes never travel through the request pipeline.

To swap in AWS KMS for production: uncomment the `AwsKmsProvider` class in `kms.ts` and replace the `LocalKmsProvider` instantiation in `initKms()`.

---

## Architecture changes

```
v1: IoT sim → HTTP (unsigned) → backend → loadKeypair(raw key) → Sui
v2: IoT sim → HTTP (HMAC signed) → oracle middleware → KMS.sign(keyId) → Sui
                                        ↓
                                   event-indexer ← event-listener
                                        ↓
                                   dashboard API → /dashboard frontend
                                        ↓
                              notification.service → SendGrid / Twilio
```
