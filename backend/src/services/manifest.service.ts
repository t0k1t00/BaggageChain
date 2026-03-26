// backend/src/services/manifest.service.ts
// Business logic for flight manifest operations.
// Wraps the flight_manifest.move contract calls.

import { Transaction } from '@mysten/sui/transactions';
import { getSuiClient } from '../lib/sui-client';
import { signAndExecuteWithKms } from '../lib/kms';
import { config } from '../lib/config';
import { logger } from '../lib/logger';
import { notifyManifestMismatch } from './notification.service';

const PKG = () => config.PACKAGE_ID;
const MANIFEST_MODULE = () => `${PKG()}::flight_manifest`;

// In-memory index: flightId → manifest object ID
// In production replace with the event indexer DB
const flightToManifest = new Map<number, string>();

function toBytes(s: string): number[] {
  return Array.from(Buffer.from(s));
}

// ── Create manifest ───────────────────────────────────────────────────────────

export async function createFlightManifest(
  flightId: number,
  expectedCount: number,
  originAirport: string,
  destAirport: string,
  deviceCapId: string,
  kmsKeyId: string,
): Promise<{ manifestId: string; digest: string }> {
  const registryId = config.MANIFEST_REGISTRY_ID;
  if (!registryId) throw new Error('MANIFEST_REGISTRY_ID not configured');

  const tx = new Transaction();
  tx.moveCall({
    target: `${MANIFEST_MODULE()}::create_manifest`,
    arguments: [
      tx.object(registryId),
      tx.pure.u64(BigInt(flightId)),
      tx.pure.u64(BigInt(expectedCount)),
      tx.pure.vector('u8', toBytes(originAirport)),
      tx.pure.vector('u8', toBytes(destAirport)),
      tx.object(deviceCapId),
    ],
  });

  const result = await signAndExecuteWithKms(tx, kmsKeyId, getSuiClient());
  if (result.effects?.status?.status !== 'success') {
    throw new Error(`create_manifest failed: ${result.effects?.status?.error}`);
  }

  const created = (result.objectChanges ?? []).find(
    (c: Record<string, unknown>) =>
      c.type === 'created' &&
      typeof c.objectType === 'string' &&
      c.objectType.includes('FlightManifest'),
  ) as { objectId?: string } | undefined;

  const manifestId = created?.objectId ?? '';
  if (manifestId) flightToManifest.set(flightId, manifestId);

  logger.info('Flight manifest created', { flightId, expectedCount, manifestId });
  return { manifestId, digest: result.digest };
}

// ── Confirm bag loaded ────────────────────────────────────────────────────────

export async function confirmBagLoaded(
  flightId: number,
  bagId: string,
  deviceCapId: string,
  kmsKeyId: string,
): Promise<{ digest: string }> {
  const manifestId = await resolveManifestId(flightId);

  const tx = new Transaction();
  tx.moveCall({
    target: `${MANIFEST_MODULE()}::confirm_bag_loaded`,
    arguments: [
      tx.object(manifestId),
      tx.pure.address(bagId),
      tx.object(deviceCapId),
    ],
  });

  const result = await signAndExecuteWithKms(tx, kmsKeyId, getSuiClient());
  if (result.effects?.status?.status !== 'success') {
    throw new Error(`confirm_bag_loaded failed: ${result.effects?.status?.error}`);
  }

  return { digest: result.digest };
}

// ── Set in-flight ─────────────────────────────────────────────────────────────

export async function setManifestInFlight(
  flightId: number,
  deviceCapId: string,
  kmsKeyId: string,
): Promise<{ digest: string }> {
  const manifestId = await resolveManifestId(flightId);

  const tx = new Transaction();
  tx.moveCall({
    target: `${MANIFEST_MODULE()}::set_in_flight`,
    arguments: [tx.object(manifestId), tx.object(deviceCapId)],
  });

  const result = await signAndExecuteWithKms(tx, kmsKeyId, getSuiClient());
  if (result.effects?.status?.status !== 'success') {
    throw new Error(`set_in_flight failed: ${result.effects?.status?.error}`);
  }

  return { digest: result.digest };
}

// ── Confirm bag unloaded ──────────────────────────────────────────────────────

export async function confirmBagUnloaded(
  flightId: number,
  bagId: string,
  deviceCapId: string,
  kmsKeyId: string,
): Promise<{ digest: string }> {
  const manifestId = await resolveManifestId(flightId);

  const tx = new Transaction();
  tx.moveCall({
    target: `${MANIFEST_MODULE()}::confirm_bag_unloaded`,
    arguments: [
      tx.object(manifestId),
      tx.pure.address(bagId),
      tx.object(deviceCapId),
    ],
  });

  const result = await signAndExecuteWithKms(tx, kmsKeyId, getSuiClient());
  if (result.effects?.status?.status !== 'success') {
    throw new Error(`confirm_bag_unloaded failed: ${result.effects?.status?.error}`);
  }

  return { digest: result.digest };
}

// ── Finalize manifest ─────────────────────────────────────────────────────────

export async function finalizeManifest(
  flightId: number,
  deviceCapId: string,
  kmsKeyId: string,
): Promise<{ hasMismatch: boolean; digest: string }> {
  const registryId = config.MANIFEST_REGISTRY_ID!;
  const manifestId = await resolveManifestId(flightId);

  const tx = new Transaction();
  tx.moveCall({
    target: `${MANIFEST_MODULE()}::finalize_manifest`,
    arguments: [
      tx.object(registryId),
      tx.object(manifestId),
      tx.object(deviceCapId),
    ],
  });

  const result = await signAndExecuteWithKms(tx, kmsKeyId, getSuiClient());
  if (result.effects?.status?.status !== 'success') {
    throw new Error(`finalize_manifest failed: ${result.effects?.status?.error}`);
  }

  // Check for mismatch event in result
  const events = (result as Record<string, unknown>).events as Array<Record<string, unknown>> ?? [];
  const mismatchEvent = events.find(e =>
    typeof e.type === 'string' && e.type.includes('ManifestMismatchDetected'),
  );

  if (mismatchEvent) {
    const data = mismatchEvent.parsedJson as Record<string, unknown>;
    await notifyManifestMismatch(
      flightId.toString(),
      Number(data.expected_count ?? 0),
      Number(data.actual_count ?? 0),
      Number(data.missing_count ?? 0),
    );
  }

  return { hasMismatch: !!mismatchEvent, digest: result.digest };
}

// ── Get manifest status ───────────────────────────────────────────────────────

export async function getManifestStatus(flightId: number) {
  const manifestId = flightToManifest.get(flightId);
  if (!manifestId) return null;

  const client = getSuiClient();
  const obj = await client.getObject({ id: manifestId, options: { showContent: true } });
  if (!obj.data?.content || obj.data.content.dataType !== 'moveObject') return null;

  const f = obj.data.content.fields as Record<string, unknown>;
  return {
    manifestId,
    flightId,
    expectedCount:  Number(f.expected_count),
    loadedCount:    Number(f.loaded_count),
    unloadedCount:  Number(f.unloaded_count),
    status:         Number(f.status),
    hasMismatch:    Number(f.status) === 5,
    createdAt:      String(f.created_at),
    finalizedAt:    String(f.finalized_at),
  };
}

// ── Helper ────────────────────────────────────────────────────────────────────

async function resolveManifestId(flightId: number): Promise<string> {
  const cached = flightToManifest.get(flightId);
  if (cached) return cached;

  // Try to find via registry query if not cached
  const registryId = config.MANIFEST_REGISTRY_ID;
  if (!registryId) throw new Error(`No manifest found for flight ${flightId}`);

  throw new Error(`Manifest not found for flight ${flightId}. Create it first.`);
}

export function cacheManifestId(flightId: number, manifestId: string): void {
  flightToManifest.set(flightId, manifestId);
}
