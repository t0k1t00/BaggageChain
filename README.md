# BaggageChain

> Secure, tamper-proof airline baggage tracking powered by blockchain smart contracts.

BaggageChain records every baggage movement immutably on-chain, giving passengers real-time visibility and giving airlines a verifiable, manipulation-resistant audit trail across the full handling lifecycle — from check-in kiosk to baggage claim.

---

## Architecture

```mermaid
graph TB
    IOT["IoT Scanner / Kiosk"] -->|"HMAC-Signed Request"| ORACLE["Oracle Middleware"]

    ORACLE --> VALIDATION["Validation Layer<br/>Zod Schemas"]
    ORACLE --> KMS["Key Management Service"]

    KMS --> SIGN["Transaction Signing"]
    SIGN --> SUI["Sui Blockchain<br/>Move Smart Contracts"]

    VALIDATION --> BAGGAGE["Baggage Service"]

    SUI --> LISTENER["Blockchain Event Listener"]

    BAGGAGE --> NOTIFY["Notification Service<br/>Email / SMS"]

    LISTENER --> INDEXER["Event Indexer"]

    INDEXER --> DASHBOARD["Dashboard API"]

    DASHBOARD --> ADMIN["Admin Frontend"]
    DASHBOARD --> TRACKER["Passenger Tracker<br/>QR Code / Direct Link"]

    style ORACLE fill:#10b981,stroke:#059669,stroke-width:3px,color:#fff
    style SUI fill:#2563eb,stroke:#1d4ed8,stroke-width:3px,color:#fff
    style KMS fill:#f59e0b,stroke:#d97706,stroke-width:2px,color:#fff
    style LISTENER fill:#0ea5e9,stroke:#0284c7,stroke-width:2px,color:#fff
    style DASHBOARD fill:#8b5cf6,stroke:#7c3aed,stroke-width:2px,color:#fff
    style NOTIFY fill:#ef4444,stroke:#dc2626,stroke-width:2px,color:#fff
```
---

## Smart Contracts (Move)

Five on-chain modules handle the full baggage lifecycle:

| Module | Responsibility |
|---|---|
| `access_control` | Device registry, oracle authorization, role enforcement |
| `state_machine` | Validates legal state transitions (DAG-based, abort on violation) |
| `baggage_nft` | Creates on-chain baggage objects; records full state history |
| `baggage_registry` | Shared registry mapping tag hashes to baggage object IDs |
| `flight_manifest` | Expected vs actual bag count per flight; auto-detects mismatches on-chain |

### Baggage lifecycle states

```
CheckedIn → SecurityCleared → Loaded → InTransit → Unloaded → OnConveyor → Delivered
                                                                      ↕
                                                                   Flagged
```

State transitions are enforced on-chain by `state_machine::validate_transition()` — invalid moves abort the transaction. Any state can transition to `Flagged`; recovery re-enters from `Loaded`.

### Privacy by design

- Physical RFID UIDs are SHA-256 hashed before any on-chain storage
- Passenger PNR is hashed before being stored on-chain — no raw PII ever touches the blockchain
- Off-chain contact details (email, phone) are linked via passenger hash in an isolated contact store

---

## Security Model

### HMAC oracle authentication

Every request from an IoT device is authenticated with HMAC-SHA256:

```
payload = METHOD | RELATIVE_PATH | TIMESTAMP | SHA256(BODY)
```

- Timestamp must be within ±30 seconds — prevents replay attacks
- Body is SHA-256 hashed before inclusion — large payloads don't inflate the HMAC input
- Uses `crypto.timingSafeEqual` for constant-time signature comparison

### Key management (KMS abstraction)

Private keys are loaded once at startup into an isolated KMS module. Raw key bytes never appear in API requests, response bodies, or application logs. To migrate to a cloud HSM (AWS KMS, GCP Cloud HSM), swap the `LocalKmsProvider` for the included `AwsKmsProvider` stub — no call-site changes required.

### Additional protections

- Per-device sliding window rate limiting (60 req/min)
- Zod schema validation on all incoming request bodies
- Helmet.js security headers on all routes
- `cors` restricted to the configured frontend origin in production

---

## Backend (Node.js / TypeScript)

### Key services

| Service | Description |
|---|---|
| `baggage.service.ts` | Core check-in, state advance, anomaly flagging, exception resolution |
| `manifest.service.ts` | Flight manifest create/load/unload/finalize operations |
| `anomaly.service.ts` | Background timer — auto-flags bags with missing scans directly on-chain |
| `event-listener.service.ts` | Polls on-chain events; feeds the indexer and notification service |
| `notification.service.ts` | Sends email (SendGrid) and SMS (Twilio) on delivery and anomaly events |

### API routes

```
POST   /api/baggage/checkin          Register bag on-chain (check-in kiosk)
POST   /api/baggage/advance          Advance baggage state (scanner oracle)
POST   /api/baggage/flag             Flag a bag with anomaly type
POST   /api/baggage/resolve          Admin: resolve flagged exception
GET    /api/baggage/:id              Fetch baggage object by on-chain ID
GET    /api/baggage/tag/:rfidUid     Fetch baggage by physical RFID UID
GET    /api/baggage/:id/events       SSE stream — live state updates for a bag

POST   /api/manifest/create          Create flight manifest (loader oracle)
POST   /api/manifest/bag-loaded      Confirm bag loaded onto aircraft
POST   /api/manifest/in-flight       Lock manifest, set flight in progress
POST   /api/manifest/bag-unloaded    Confirm bag unloaded at destination
POST   /api/manifest/finalize        Finalize manifest; auto-detect mismatches
GET    /api/manifest/:flightId       Fetch manifest status

GET    /api/dashboard/stats          Aggregate system statistics
GET    /api/dashboard/events         Recent on-chain events (filterable)
GET    /api/dashboard/events/bag/:id Events for a specific bag
GET    /health                       Service health and configuration check
```

---

## Frontend (Next.js)

- **Passenger tracker** — direct link or QR code scan opens `/track/<bagObjectId>` with live SSE-powered timeline
- **Admin dashboard** — real-time flight manifest status, anomaly watchlist, recent event feed

---

## IoT Simulation

The `iot-simulators` package simulates the full physical device pipeline:

- Check-in kiosk scanner
- Security scanner
- Loader / ramp oracles
- Conveyor and baggage claim scanners

Each simulator signs its requests using the shared HMAC scheme, exercising the full authentication flow end-to-end.

Run a complete simulated journey:

```bash
cd iot-simulators && npm run simulate
```

---

## Getting Started

### Prerequisites

- Node.js 18+
- Sui CLI (`cargo install --locked --git https://github.com/MystenLabs/sui.git sui`)
- A funded Sui testnet wallet

### 1. Deploy contracts

```bash
cd contracts
sui client publish --gas-budget 300000000 --json > deploy-output.json
```

Extract deployed object IDs:

```bash
python3 scripts/extract-ids.py deploy-output.json
```

### 2. Configure environment

```bash
cp backend/.env.example backend/.env
```

Fill in the values from the deploy output:

```dotenv
SUI_NETWORK=testnet
PACKAGE_ID=0x...
BAGGAGE_REGISTRY_ID=0x...
MANIFEST_REGISTRY_ID=0x...
ADMIN_CAP_ID=0x...

API_KEY=<strong-random-secret-min-32-chars>
PORT=3001

# Notifications (optional — mocked in development if not set)
SENDGRID_API_KEY=SG.your_key
TWILIO_ACCOUNT_SID=AC_your_sid
TWILIO_AUTH_TOKEN=your_token
```

### 3. Register IoT devices

```bash
cd scripts && npm run setup-devices
```

This generates keypairs for each device type (kiosk, scanner, loader, ramp, conveyor, claim) and registers them in the on-chain `OracleRegistry`.

### 4. Start services

```bash
# Terminal 1 — backend
cd backend && npm run dev

# Terminal 2 — frontend
cd frontend && npm run dev

# Terminal 3 — IoT simulation
cd iot-simulators && npm run simulate
```

### 5. Verify

```bash
# Service health
curl http://localhost:3001/health

# Dashboard stats (after simulation)
curl http://localhost:3001/api/dashboard/stats

# Manifest status for flight 178
curl http://localhost:3001/api/manifest/178
```

---

## Project Structure

```
baggagechain/
├── contracts/
│   └── sources/
│       ├── access_control.move
│       ├── state_machine.move
│       ├── baggage_nft.move
│       ├── baggage_registry.move
│       └── flight_manifest.move
├── backend/
│   └── src/
│       ├── api/              # Route handlers
│       ├── lib/              # Sui client, KMS, nonce store, event indexer
│       ├── middleware/       # Oracle auth, rate limiting, validation
│       └── services/         # Business logic, anomaly detection, notifications
├── frontend/
│   └── src/
│       └── pages/            # Passenger tracker, admin dashboard
├── iot-simulators/
│   └── src/                  # Device simulators and oracle client
└── scripts/                  # Deploy helpers, device setup
```

---

## Tech Stack

| Layer | Technology |
|---|---|
| Blockchain | Sui (Move smart contracts) |
| Backend | Node.js, TypeScript, Express |
| Frontend | Next.js, React, Tailwind CSS |
| Real-time | Server-Sent Events (SSE) |
| Validation | Zod |
| Security | HMAC-SHA256, Helmet, express-rate-limit |
| Notifications | SendGrid (email), Twilio (SMS) |
| Key management | Local KMS with AWS KMS production stub |

---

