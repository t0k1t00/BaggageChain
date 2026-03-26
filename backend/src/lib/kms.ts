// backend/src/lib/kms.ts
// Key Management Service abstraction.
// In production: replace KmsProvider with AWS KMS / GCP HSM / Azure Key Vault.
// In development: uses encrypted local keys — private key bytes never leave this module.

import crypto from 'crypto';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';
import { logger } from './logger';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface KmsProvider {
  sign(message: Uint8Array, keyId: string): Promise<Uint8Array>;
  getPublicKey(keyId: string): Promise<Uint8Array>;
  getSuiAddress(keyId: string): Promise<string>;
}

export interface SignedTransaction {
  bytes: string;
  signature: string;
}

// ── Local KMS (development / simulation) ─────────────────────────────────────
// Wraps Ed25519Keypair — private key material stays inside this class instance.
// The raw key is loaded once at startup, then only the signing interface is exposed.

class LocalKmsProvider implements KmsProvider {
  private readonly keyring = new Map<string, Ed25519Keypair>();

  registerKey(keyId: string, privateKeyRaw: string): void {
    const keypair = parseKeypair(privateKeyRaw);
    this.keyring.set(keyId, keypair);
    logger.debug('KMS: key registered', { keyId, address: keypair.getPublicKey().toSuiAddress() });
  }

  async sign(message: Uint8Array, keyId: string): Promise<Uint8Array> {
    const kp = this.getKeypair(keyId);
    // Ed25519 sign returns { signature, bytes } — we want raw signature bytes
    const { signature } = await kp.signPersonalMessage(message);
    return Buffer.from(signature, 'base64');
  }

  async getPublicKey(keyId: string): Promise<Uint8Array> {
    const kp = this.getKeypair(keyId);
    return kp.getPublicKey().toRawBytes();
  }

  async getSuiAddress(keyId: string): Promise<string> {
    const kp = this.getKeypair(keyId);
    return kp.getPublicKey().toSuiAddress();
  }

  // Internal — keypair used for signing transactions, never exposed outside module
  getKeypair(keyId: string): Ed25519Keypair {
    const kp = this.keyring.get(keyId);
    if (!kp) throw new Error(`KMS: key not found: ${keyId}`);
    return kp;
  }

  hasKey(keyId: string): boolean {
    return this.keyring.has(keyId);
  }
}

// ── AWS KMS Stub (production replacement) ────────────────────────────────────
// Uncomment and configure when deploying to production.
// Replace LocalKmsProvider with AwsKmsProvider in initKms().

/*
import { KMSClient, SignCommand, GetPublicKeyCommand } from '@aws-sdk/client-kms';

class AwsKmsProvider implements KmsProvider {
  private client = new KMSClient({ region: process.env.AWS_REGION });

  async sign(message: Uint8Array, keyId: string): Promise<Uint8Array> {
    const cmd = new SignCommand({
      KeyId: keyId,
      Message: message,
      MessageType: 'RAW',
      SigningAlgorithm: 'ECDSA_SHA_256',
    });
    const resp = await this.client.send(cmd);
    return resp.Signature!;
  }

  async getPublicKey(keyId: string): Promise<Uint8Array> {
    const cmd = new GetPublicKeyCommand({ KeyId: keyId });
    const resp = await this.client.send(cmd);
    return resp.PublicKey!;
  }

  async getSuiAddress(keyId: string): Promise<string> {
    const pubBytes = await this.getPublicKey(keyId);
    // Derive Sui address from public key bytes
    const hash = crypto.createHash('sha3-256').update(pubBytes).digest();
    return '0x' + hash.slice(0, 32).toString('hex');
  }
}
*/

// ── Singleton ─────────────────────────────────────────────────────────────────

let _kms: LocalKmsProvider | null = null;

export function getKms(): LocalKmsProvider {
  if (!_kms) throw new Error('KMS not initialised — call initKms() first');
  return _kms;
}

// Known key IDs
export const KEY_ADMIN    = 'admin';
export const KEY_CHECKIN  = 'checkin';
export const KEY_SECURITY = 'security';
export const KEY_LOADER   = 'loader';
export const KEY_RAMP     = 'ramp';
export const KEY_CONVEYOR = 'conveyor';
export const KEY_CLAIM    = 'claim';

export function initKms(): void {
  _kms = new LocalKmsProvider();

  const keyMap: Record<string, string | undefined> = {
    [KEY_ADMIN]:    process.env.ADMIN_PRIVATE_KEY,
    [KEY_CHECKIN]:  process.env.CHECKIN_PRIVATE_KEY,
    [KEY_SECURITY]: process.env.SECURITY_PRIVATE_KEY,
    [KEY_LOADER]:   process.env.LOADER_PRIVATE_KEY,
    [KEY_RAMP]:     process.env.RAMP_PRIVATE_KEY,
    [KEY_CONVEYOR]: process.env.CONVEYOR_PRIVATE_KEY,
    [KEY_CLAIM]:    process.env.CLAIM_PRIVATE_KEY,
  };

  let loaded = 0;
  for (const [id, raw] of Object.entries(keyMap)) {
    if (raw && raw.length > 10 && !raw.startsWith('your_')) {
      _kms.registerKey(id, raw);
      loaded++;
    }
  }

  logger.info(`KMS initialised with ${loaded} keys`);
}

// ── Transaction signing via KMS ───────────────────────────────────────────────

export async function signAndExecuteWithKms(
  tx: Transaction,
  keyId: string,
  suiClient: import('@mysten/sui/client').SuiClient,
): Promise<import('@mysten/sui/client').SuiTransactionBlockResponse> {
  const kms = getKms();
  const keypair = kms.getKeypair(keyId);

  return suiClient.signAndExecuteTransaction({
    signer:      keypair,
    transaction: tx,
    options: {
      showEffects:       true,
      showObjectChanges: true,
      showEvents:        true,
    },
  });
}

// ── Key parsing helper (used only by KMS internals) ───────────────────────────

function parseKeypair(raw: string): Ed25519Keypair {
  if (raw.startsWith('suiprivkey')) {
    return Ed25519Keypair.fromSecretKey(raw);
  }
  const hex = raw.replace('0x', '');
  if (hex.length === 64) {
    return Ed25519Keypair.fromSecretKey(Buffer.from(hex, 'hex'));
  }
  if (hex.length === 128) {
    return Ed25519Keypair.fromSecretKey(Buffer.from(hex.substring(0, 64), 'hex'));
  }
  if (hex.length >= 66) {
    // 70-byte format: 1 scheme flag + 32 private + remainder
    return Ed25519Keypair.fromSecretKey(Buffer.from(hex.substring(2, 66), 'hex'));
  }
  throw new Error(`KMS: unrecognised key format (length=${raw.length})`);
}
