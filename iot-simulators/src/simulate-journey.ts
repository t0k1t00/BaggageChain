// iot-simulators/src/simulate-journey.ts
// Full 7-stage journey with flight manifest tracking.
// HMAC signing is now active — payload format matches oracle.middleware.ts exactly.

import dotenv from 'dotenv';
import chalk from 'chalk';
import axios from 'axios';
import { createOracleClient, type DeviceIdentity } from './lib/oracle-client';

dotenv.config();

const STAGE_DELAY   = Number(process.env.STAGE_DELAY_SECONDS ?? 5) * 1000;
const FLIGHT_ID     = Number(process.env.FLIGHT_ID ?? 178);
const ORIGIN        = process.env.ORIGIN_AIRPORT ?? 'LHR';
const DEST          = process.env.DEST_AIRPORT   ?? 'JFK';
const SIMULATE_ANOMALY = process.argv.includes('--anomaly');

// ── Device identities ─────────────────────────────────────────────────────────

function device(prefix: string, type: string): DeviceIdentity {
  return {
    deviceId: process.env[`${prefix}_DEVICE_ID`]   ?? `${type}-default`,
    kmsKeyId: type.toLowerCase(),
    capId:    process.env[`${prefix}_CAP_ID`]       ?? '',
  };
}

const CHECKIN  = device('CHECKIN',  'checkin');
const SECURITY = device('SECURITY', 'security');
const LOADER   = device('LOADER',   'loader');
const RAMP     = device('RAMP',     'ramp');
const CONVEYOR = device('CONVEYOR', 'conveyor');
const CLAIM    = device('CLAIM',    'claim');

// ── Helpers ───────────────────────────────────────────────────────────────────

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

function printBanner() {
  console.log(chalk.cyan('\n╔════════════════════════════════════════╗'));
  console.log(chalk.cyan('║   BaggageChain v2 — Journey Simulator  ║'));
  console.log(chalk.cyan('╚════════════════════════════════════════╝'));
  console.log(chalk.gray(`  Mode   : ${SIMULATE_ANOMALY ? chalk.red('ANOMALY') : chalk.green('NORMAL')}`));
  console.log(chalk.gray(`  Flight : BA${FLIGHT_ID}  ${ORIGIN} → ${DEST}`));
  console.log(chalk.gray(`  Delay  : ${STAGE_DELAY / 1000}s per stage\n`));
}

function stage(title: string, idx: number, total: number) {
  const bar = '█'.repeat(idx) + '░'.repeat(total - idx);
  console.log(chalk.yellow(`\n━━ Stage ${idx}/${total}: ${title} ━━`));
  console.log(chalk.gray(`  [${bar}]`));
}

async function post(client: ReturnType<typeof createOracleClient>, path: string, body: Record<string, unknown>) {
  const resp = await client.post(path, body);
  return resp.data;
}

// ── Main simulation ───────────────────────────────────────────────────────────

async function simulate() {
  printBanner();

  const rfidUid = `RFID-${Date.now()}`;
  const pnr     = Math.random().toString(36).substring(2, 8).toUpperCase();

  // ── Create flight manifest ────────────────────────────────────────────────
  stage('Create flight manifest', 0, 8);
  const loaderClient = createOracleClient(LOADER);
  try {
    const manifest = await post(loaderClient, '/manifest/create', {
      flightId:      FLIGHT_ID,
      expectedCount: 1,
      originAirport: ORIGIN,
      destAirport:   DEST,
      deviceCapId:   LOADER.capId,
      kmsKeyId:      LOADER.kmsKeyId,
    });
    console.log(chalk.green(`  ✅ Manifest created: ${manifest.manifestId?.substring(0, 20)}…`));
  } catch (err: unknown) {
    const msg = axios.isAxiosError(err) ? err.response?.data?.error : String(err);
    console.log(chalk.yellow(`  ⚠️  Manifest creation skipped: ${msg}`));
    console.log(chalk.gray('     (MANIFEST_REGISTRY_ID may not be set — continuing without manifest)'));
  }
  await sleep(STAGE_DELAY);

  // ── Stage 1: Check-in ─────────────────────────────────────────────────────
  stage('Check-in', 1, 8);
  const checkinClient = createOracleClient(CHECKIN);
  const checkinResp = await post(checkinClient, '/baggage/checkin', {
    rfidUid,
    pnr,
    flightId:      FLIGHT_ID,
    originAirport: ORIGIN,
    destAirport:   DEST,
    checkpointId:  CHECKIN.deviceId,
    deviceCapId:   CHECKIN.capId,
    kmsKeyId:      CHECKIN.kmsKeyId,
    passengerContact: {
      name:  'Test Passenger',
      email: process.env.TEST_PASSENGER_EMAIL ?? '',
    },
  });

  const bagId = checkinResp.bagObjectId;
  console.log(chalk.green(`  ✅ Checked in!`));
  console.log(chalk.cyan(`  Bag ID : ${bagId}`));
  console.log(chalk.gray(`  Tag    : ${checkinResp.tagHash?.substring(0, 20)}…`));
  console.log(chalk.gray(`  Tx     : ${checkinResp.digest}`));
  await sleep(STAGE_DELAY);

  // ── Stage 2: Security ─────────────────────────────────────────────────────
  stage('Security screening', 2, 8);
  const secClient = createOracleClient(SECURITY);
  const secResp = await post(secClient, '/baggage/advance', {
    bagId, newState: 1, checkpointId: SECURITY.deviceId,
    deviceCapId: SECURITY.capId, kmsKeyId: SECURITY.kmsKeyId,
  });
  console.log(chalk.green(`  ✅ SecurityCleared — Tx: ${secResp.digest}`));
  await sleep(STAGE_DELAY);

  // ── Stage 3: Load ─────────────────────────────────────────────────────────
  stage('Aircraft loading', 3, 8);
  const loadResp = await post(loaderClient, '/baggage/advance', {
    bagId, newState: 2, checkpointId: LOADER.deviceId,
    deviceCapId: LOADER.capId, kmsKeyId: LOADER.kmsKeyId,
  });
  console.log(chalk.green(`  ✅ Loaded — Tx: ${loadResp.digest}`));

  // Confirm in manifest
  try {
    await post(loaderClient, '/manifest/bag-loaded', {
      flightId: FLIGHT_ID, bagId,
      deviceCapId: LOADER.capId, kmsKeyId: LOADER.kmsKeyId,
    });
    await post(loaderClient, '/manifest/in-flight', {
      flightId: FLIGHT_ID,
      deviceCapId: LOADER.capId, kmsKeyId: LOADER.kmsKeyId,
    });
    console.log(chalk.gray('  Manifest: bag load confirmed + in-flight set'));
  } catch { console.log(chalk.gray('  Manifest: skipped')); }
  await sleep(STAGE_DELAY);

  // ── Stage 4: In transit ───────────────────────────────────────────────────
  stage('In transit (airborne)', 4, 8);
  const rampClient = createOracleClient(RAMP);
  const transitResp = await post(rampClient, '/baggage/advance', {
    bagId, newState: 3, checkpointId: `${ORIGIN}-ATC-DEPART`,
    deviceCapId: RAMP.capId, kmsKeyId: RAMP.kmsKeyId,
  });
  console.log(chalk.green(`  ✅ InTransit — Tx: ${transitResp.digest}`));
  console.log(chalk.gray('  ✈️  Airborne. GPS suspended.'));

  if (SIMULATE_ANOMALY) {
    console.log(chalk.red('\n  ⚠️  ANOMALY MODE: Skipping unload scan'));
    console.log(chalk.gray('  Anomaly detector will flag this bag after timeout'));
    printSummary(bagId, rfidUid, pnr, 'anomaly_injected');
    return;
  }

  await sleep(STAGE_DELAY * 2);

  // ── Stage 5: Unload ───────────────────────────────────────────────────────
  stage('Aircraft unloading', 5, 8);
  const unloadResp = await post(rampClient, '/baggage/advance', {
    bagId, newState: 4, checkpointId: `${DEST}-RAMP-04`,
    deviceCapId: RAMP.capId, kmsKeyId: RAMP.kmsKeyId,
  });
  console.log(chalk.green(`  ✅ Unloaded — Tx: ${unloadResp.digest}`));

  // Confirm in manifest + finalize
  try {
    await post(rampClient, '/manifest/bag-unloaded', {
      flightId: FLIGHT_ID, bagId,
      deviceCapId: RAMP.capId, kmsKeyId: RAMP.kmsKeyId,
    });
    const fin = await post(rampClient, '/manifest/finalize', {
      flightId: FLIGHT_ID,
      deviceCapId: RAMP.capId, kmsKeyId: RAMP.kmsKeyId,
    });
    if (fin.hasMismatch) {
      console.log(chalk.red('  ⚠️  MANIFEST MISMATCH — ops team notified'));
    } else {
      console.log(chalk.green('  ✅ Manifest finalized — no mismatch'));
    }
  } catch { console.log(chalk.gray('  Manifest finalization skipped')); }
  await sleep(STAGE_DELAY);

  // ── Stage 6: Conveyor ─────────────────────────────────────────────────────
  stage('Baggage reclaim conveyor', 6, 8);
  const conveyorClient = createOracleClient(CONVEYOR);
  const convResp = await post(conveyorClient, '/baggage/advance', {
    bagId, newState: 5, checkpointId: `${DEST}-BELT-07`,
    deviceCapId: CONVEYOR.capId, kmsKeyId: CONVEYOR.kmsKeyId,
  });
  console.log(chalk.green(`  ✅ OnConveyor — Tx: ${convResp.digest}`));
  await sleep(STAGE_DELAY);

  // ── Stage 7: Delivered ────────────────────────────────────────────────────
  stage('Passenger collection', 7, 8);
  const claimClient = createOracleClient(CLAIM);
  const delivResp = await post(claimClient, '/baggage/advance', {
    bagId, newState: 6, checkpointId: `${DEST}-CLAIM-07`,
    deviceCapId: CLAIM.capId, kmsKeyId: CLAIM.kmsKeyId,
  });
  console.log(chalk.green(`  ✅ Delivered — Tx: ${delivResp.digest}`));

  printSummary(bagId, rfidUid, pnr, 'delivered');
}

function printSummary(bagId: string, rfidUid: string, pnr: string, status: string) {
  const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:3001';
  console.log(chalk.green('\n╔════════════════════════════════════════╗'));
  console.log(chalk.green(`║   ${status === 'delivered' ? '✅ Journey complete!' : '⚠️  Journey with anomaly'}              ║`));
  console.log(chalk.green('╚════════════════════════════════════════╝'));
  console.log(`  Bag ID : ${chalk.cyan(bagId)}`);
  console.log(`  RFID   : ${rfidUid}`);
  console.log(`  PNR    : ${pnr}`);
  console.log(`  Flight : BA${FLIGHT_ID}`);
  console.log(`  Track  : ${chalk.underline(`http://localhost:3000/track/${bagId}`)}`);
  console.log(`  Status : ${chalk.underline(`${BACKEND}/api/baggage/${bagId}`)}\n`);
}

simulate().catch(err => {
  const msg = axios.isAxiosError(err) ? err.response?.data ?? err.message : err.message;
  console.error(chalk.red('\n❌ Simulation failed:'), msg);
  process.exit(1);
});
