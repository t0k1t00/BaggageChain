// backend/src/services/baggage.service.ts
import crypto from 'crypto';
import { Transaction } from '@mysten/sui/transactions';
import { getSuiClient, fetchBaggageObject, type BaggageObjectData } from '../lib/sui-client';
import { signAndExecuteWithKms, KEY_ADMIN } from '../lib/kms';
import { getNonceStore } from '../lib/nonce-store';
import { config } from '../lib/config';
import { logger } from '../lib/logger';
import {
  notifyAnomaly,
  notifyDelivered,
  registerPassengerContact,
  type PassengerContact,
} from './notification.service';

const PKG = () => config.PACKAGE_ID;
const tagToBagId = new Map<string, string>();

function toBytes(s: string): number[] { return Array.from(Buffer.from(s)); }

// ── Hashing ───────────────────────────────────────────────────────────────────

export function hashTag(rfidUid: string): string {
  return crypto.createHash('sha256').update(rfidUid).digest('hex');
}

export function hashPassenger(pnr: string, salt = config.PACKAGE_ID): string {
  return crypto.createHash('sha256').update(pnr + salt).digest('hex');
}

// ── Check-in ──────────────────────────────────────────────────────────────────

export interface CheckInParams {
  rfidUid:       string;
  pnr:           string;
  flightId:      number;
  originAirport: string;
  destAirport:   string;
  checkpointId:  string;
  deviceCapId:   string;
  kmsKeyId:      string;
  passengerContact?: PassengerContact;
}

export async function checkInBaggage(
  params: CheckInParams,
): Promise<{ bagObjectId: string; tagHash: string; digest: string }> {
  const tagHash       = hashTag(params.rfidUid);
  const passengerHash = hashPassenger(params.pnr);

  // Store passenger contact keyed by hash (off-chain only)
  if (params.passengerContact) {
    registerPassengerContact(passengerHash, params.passengerContact);
  }

  const tx = new Transaction();
  tx.moveCall({
    target: `${PKG()}::baggage::register_baggage`,
    arguments: [
      tx.object(config.BAGGAGE_REGISTRY_ID),
      tx.pure.vector('u8', Array.from(Buffer.from(tagHash, 'hex'))),
      tx.pure.vector('u8', Array.from(Buffer.from(passengerHash, 'hex'))),
      tx.pure.u64(BigInt(params.flightId)),
      tx.pure.vector('u8', toBytes(params.originAirport)),
      tx.pure.vector('u8', toBytes(params.destAirport)),
      tx.pure.vector('u8', toBytes(params.checkpointId)),
      tx.object(params.deviceCapId),
    ],
  });

  const result = await signAndExecuteWithKms(tx, params.kmsKeyId, getSuiClient());
  if (result.effects?.status?.status !== 'success') {
    throw new Error(`Check-in transaction failed: ${result.effects?.status?.error}`);
  }

  const bagChange = (result.objectChanges ?? []).find(
    (c: Record<string, unknown>) =>
      c.type === 'created' &&
      typeof c.objectType === 'string' &&
      c.objectType.includes('baggage::BaggageObject'),
  ) as { objectId?: string } | undefined;

  const bagObjectId = bagChange?.objectId ?? '';
  if (bagObjectId) {
    tagToBagId.set(tagHash, bagObjectId);
    await getNonceStore().set(bagObjectId, 0n);
  }

  logger.info('Baggage checked in', { bagObjectId, flightId: params.flightId });
  return { bagObjectId, tagHash, digest: result.digest };
}

// ── Advance state ─────────────────────────────────────────────────────────────

export async function advanceBaggageState(params: {
  bagId:        string;
  newState:     number;
  checkpointId: string;
  deviceCapId:  string;
  kmsKeyId:     string;
}): Promise<{ digest: string }> {
  const store         = getNonceStore();
  const currentNonce  = await store.get(params.bagId);
  const expectedNonce = currentNonce + 1n;

  const tx = new Transaction();
  tx.moveCall({
    target: `${PKG()}::baggage::advance_state`,
    arguments: [
      tx.object(config.BAGGAGE_REGISTRY_ID),
      tx.object(params.bagId),
      tx.pure.u8(params.newState),
      tx.pure.vector('u8', toBytes(params.checkpointId)),
      tx.pure.u64(expectedNonce),
      tx.object(params.deviceCapId),
    ],
  });

  const result = await signAndExecuteWithKms(tx, params.kmsKeyId, getSuiClient());
  if (result.effects?.status?.status !== 'success') {
    throw new Error(`advance_state failed: ${result.effects?.status?.error}`);
  }

  await store.set(params.bagId, expectedNonce);

  // Trigger delivery notification
  if (params.newState === 6) {
    const bag = await fetchBaggageObject(params.bagId);
    if (bag) {
      await notifyDelivered(
        params.bagId,
        bag.flightId,
        bag.destAirport,
        bag.passengerHash,
      ).catch(() => {});
    }
  }

  return { digest: result.digest };
}

// ── Flag anomaly ──────────────────────────────────────────────────────────────

export async function flagBagAnomaly(
  bagId: string,
  anomalyType: number,
  description: string,
  checkpointId: string,
  deviceCapId: string,
  kmsKeyId: string,
): Promise<{ digest: string }> {
  const store         = getNonceStore();
  const currentNonce  = await store.get(bagId);
  const expectedNonce = currentNonce + 1n;

  const tx = new Transaction();
  tx.moveCall({
    target: `${PKG()}::baggage::flag_anomaly`,
    arguments: [
      tx.object(bagId),
      tx.pure.u8(anomalyType),
      tx.pure.vector('u8', toBytes(description)),
      tx.pure.vector('u8', toBytes(checkpointId)),
      tx.pure.u64(expectedNonce),
      tx.object(deviceCapId),
    ],
  });

  const result = await signAndExecuteWithKms(tx, kmsKeyId, getSuiClient());
  if (result.effects?.status?.status !== 'success') {
    throw new Error(`flag_anomaly failed: ${result.effects?.status?.error}`);
  }

  await store.set(bagId, expectedNonce);

  const bag = await fetchBaggageObject(bagId);
  if (bag) {
    await notifyAnomaly(
      bagId, bag.flightId, anomalyType, description, bag.passengerHash,
    ).catch(() => {});
  }

  return { digest: result.digest };
}

// ── Resolve exception ─────────────────────────────────────────────────────────

export async function resolveException(
  bagId: string,
  resolutionNote: string,
  checkpointId: string,
): Promise<{ digest: string }> {
  const store         = getNonceStore();
  const currentNonce  = await store.get(bagId);
  const expectedNonce = currentNonce + 1n;

  const tx = new Transaction();
  tx.moveCall({
    target: `${PKG()}::baggage::resolve_exception`,
    arguments: [
      tx.object(bagId),
      tx.pure.vector('u8', toBytes(resolutionNote)),
      tx.pure.vector('u8', toBytes(checkpointId)),
      tx.pure.u64(expectedNonce),
      tx.object(config.ADMIN_CAP_ID),
    ],
  });

  const result = await signAndExecuteWithKms(tx, KEY_ADMIN, getSuiClient());
  if (result.effects?.status?.status !== 'success') {
    throw new Error(`resolve_exception failed: ${result.effects?.status?.error}`);
  }

  await store.set(bagId, expectedNonce);
  return { digest: result.digest };
}

// ── Queries ───────────────────────────────────────────────────────────────────

export async function getBaggageStatus(bagId: string): Promise<BaggageObjectData | null> {
  return fetchBaggageObject(bagId);
}

export async function getBaggageByTag(rfidUid: string): Promise<BaggageObjectData | null> {
  const hash  = hashTag(rfidUid);
  const bagId = tagToBagId.get(hash);
  if (!bagId) return null;
  return fetchBaggageObject(bagId);
}
