#!/usr/bin/env ts-node
// scripts/setup-devices.ts
// Generates fresh Ed25519 keypairs for all 6 device types,
// funds them via testnet HTTP faucet, registers DeviceCaps on-chain,
// and appends all keys + cap IDs to iot-simulators/.env.

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { SuiClient } from '@mysten/sui/client';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';

dotenv.config({ path: path.resolve(__dirname, '../backend/.env') });

const IOT_ENV = path.resolve(__dirname, '../iot-simulators/.env');

const RPC_URL       = process.env.SUI_RPC_URL       ?? 'https://fullnode.testnet.sui.io:443';
const PACKAGE_ID    = process.env.PACKAGE_ID         ?? '';
const ORACLE_REG_ID = process.env.ORACLE_REGISTRY_ID ?? '';
const ADMIN_CAP_ID  = process.env.ADMIN_CAP_ID       ?? '';
const ADMIN_KEY     = process.env.ADMIN_PRIVATE_KEY  ?? '';

const DEVICES = [
  { prefix: 'CHECKIN',  type: 0, airport: 'LHR', id: 'LHR-CHECKIN-01' },
  { prefix: 'SECURITY', type: 1, airport: 'LHR', id: 'LHR-SEC-03'     },
  { prefix: 'LOADER',   type: 2, airport: 'LHR', id: 'LHR-GATE-22'    },
  { prefix: 'RAMP',     type: 3, airport: 'JFK', id: 'JFK-RAMP-04'    },
  { prefix: 'CONVEYOR', type: 4, airport: 'JFK', id: 'JFK-BELT-07'    },
  { prefix: 'CLAIM',    type: 5, airport: 'JFK', id: 'JFK-CLAIM-07'   },
] as const;

function ok(msg: string)   { console.log(`  ✅ ${msg}`); }
function info(msg: string) { console.log(`  ℹ️  ${msg}`); }

function loadAdminKeypair(): Ed25519Keypair {
  if (ADMIN_KEY.startsWith('suiprivkey')) return Ed25519Keypair.fromSecretKey(ADMIN_KEY);
  const hex = ADMIN_KEY.replace('0x', '');
  if (hex.length === 64) return Ed25519Keypair.fromSecretKey(Buffer.from(hex, 'hex'));
  if (hex.length === 128) return Ed25519Keypair.fromSecretKey(Buffer.from(hex.slice(0, 64), 'hex'));
  if (hex.length >= 66) return Ed25519Keypair.fromSecretKey(Buffer.from(hex.slice(2, 66), 'hex'));
  throw new Error('Cannot parse ADMIN_PRIVATE_KEY');
}

async function fundAddress(address: string): Promise<void> {
  try {
    const resp = await fetch('https://faucet.testnet.sui.io/v1/gas', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ FixedAmountRequest: { recipient: address } }),
    });
    if (resp.ok) {
      ok(`Funded ${address}`);
      await new Promise(r => setTimeout(r, 3000));
    } else {
      const text = await resp.text();
      info(`Faucet ${resp.status} for ${address.slice(0, 16)}…: ${text.slice(0, 80)}`);
    }
  } catch (e: unknown) {
    info(`Faucet unreachable — fund manually: https://faucet.sui.io/?address=${address}`);
  }
}

async function main() {
  console.log('\n=== BaggageChain v2 Device Setup ===');

  if (!PACKAGE_ID || !ORACLE_REG_ID || !ADMIN_CAP_ID) {
    console.error('Missing PACKAGE_ID / ORACLE_REGISTRY_ID / ADMIN_CAP_ID — run deploy.ts first');
    process.exit(1);
  }

  const client   = new SuiClient({ url: RPC_URL });
  const adminKp  = loadAdminKeypair();
  info(`Admin: ${adminKp.getPublicKey().toSuiAddress()}`);

  const envLines: string[] = [`\n# Device keys — auto-generated ${new Date().toISOString()}`];

  for (const device of DEVICES) {
    console.log(`\nSetting up device: ${device.id} (type ${device.type})`);

    const kp      = Ed25519Keypair.generate();
    // getSecretKey() returns bech32 suiprivkey1q... on Sui SDK ≥1.0
    const privKey = kp.getSecretKey();
    const address = kp.getPublicKey().toSuiAddress();
    info(`Address: ${address}`);

    await fundAddress(address);

    const tx = new Transaction();
    tx.moveCall({
      target: `${PACKAGE_ID}::access_control::register_device`,
      arguments: [
        tx.object(ADMIN_CAP_ID),
        tx.object(ORACLE_REG_ID),
        tx.pure.address(address),
        tx.pure.u8(device.type),
        tx.pure.vector('u8', Array.from(Buffer.from(device.airport))),
      ],
    });

    const result = await client.signAndExecuteTransaction({
      signer:      adminKp,
      transaction: tx,
      options:     { showObjectChanges: true, showEffects: true },
    });

    if (result.effects?.status?.status !== 'success') {
      console.error(`  ❌ Registration failed: ${result.effects?.status?.error}`);
      continue;
    }

    const capChange = (result.objectChanges ?? []).find(
      (c: Record<string, unknown>) =>
        c.type === 'created' &&
        typeof c.objectType === 'string' &&
        c.objectType.includes('access_control::DeviceCap'),
    ) as { objectId?: string } | undefined;

    const capId = capChange?.objectId ?? 'UNKNOWN';
    ok(`Registered — DeviceCap: ${capId}`);
    ok(`Tx: ${result.digest}`);

    envLines.push(`\n# ${device.id}`);
    envLines.push(`${device.prefix}_PRIVATE_KEY=${privKey}`);
    envLines.push(`${device.prefix}_CAP_ID=${capId}`);
    envLines.push(`${device.prefix}_DEVICE_ID=${device.id}`);
  }

  const existing = fs.existsSync(IOT_ENV) ? fs.readFileSync(IOT_ENV, 'utf8') : '';
  fs.writeFileSync(IOT_ENV, existing + '\n' + envLines.join('\n') + '\n');
  ok(`Device keys written to ${IOT_ENV}`);

  console.log('\n=== Device Setup Complete ===');
  info('All 6 devices registered — fund any wallets showing faucet errors before simulating');
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
