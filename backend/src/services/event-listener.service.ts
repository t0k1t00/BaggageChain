// backend/src/services/event-listener.service.ts
import WebSocket from 'ws';
import { config } from '../lib/config';
import { logger } from '../lib/logger';
import { handleStateChangeEvent } from './anomaly.service';
import { getIndexer } from '../lib/event-indexer';
import { notifyAnomaly, notifyDelivered } from './notification.service';
import type { Response } from 'express';

const sseClients = new Map<string, Response>();

export function addSseClient(bagId: string, res: Response) {
  sseClients.set(bagId, res);
}
export function removeSseClient(bagId: string) {
  sseClients.delete(bagId);
}
function broadcastToBag(bagId: string, data: unknown) {
  const client = sseClients.get(bagId);
  if (client) client.write(`data: ${JSON.stringify(data)}\n\n`);
}

let ws: WebSocket | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;

export function startEventListener() {
  if (config.SUI_NETWORK !== 'localnet') {
    logger.info('WebSocket subscription disabled for non-local network — using REST polling');
    return;
  }
  connectWebSocket();
}

function connectWebSocket() {
  logger.info('Connecting to Sui WebSocket', { url: config.SUI_WS_URL });
  ws = new WebSocket(config.SUI_WS_URL);

  ws.on('open', () => {
    logger.info('WebSocket connected');
    ws!.send(JSON.stringify({
      jsonrpc: '2.0', id: 1,
      method: 'suix_subscribeEvent',
      params: [{ Package: config.PACKAGE_ID }],
    }));
  });

  ws.on('message', (data: Buffer) => {
    try {
      handleIncomingEvent(JSON.parse(data.toString()));
    } catch (err) {
      logger.error('WS parse error', { err });
    }
  });

  ws.on('error', (err) => logger.error('WebSocket error', { err: err.message }));
  ws.on('close', () => {
    logger.warn('WebSocket disconnected — reconnecting in 5s');
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connectWebSocket(); }, 5000);
  });
}

function handleIncomingEvent(msg: Record<string, unknown>) {
  const result = (msg.params as { result?: { type?: string; parsedJson?: unknown; id?: { txDigest?: string; eventSeq?: number } } } | undefined)?.result;
  if (!result) return;

  const type    = result.type as string ?? '';
  const parsed  = result.parsedJson as Record<string, unknown> ?? {};
  const digest  = result.id?.txDigest ?? '';
  const seq     = result.id?.eventSeq ?? 0;
  const shortType = type.split('::').pop() ?? type;

  // Feed indexer
  getIndexer().ingest(digest, seq, shortType, parsed);

  if (shortType === 'BaggageStateChanged') {
    const bagId      = String(parsed.bag_id ?? '');
    const toState    = Number(parsed.to_state ?? -1);
    const flightId   = String(parsed.flight_id ?? '');
    const checkpoint = String(parsed.checkpoint_id ?? '');

    handleStateChangeEvent({ bagId, toState, flightId, checkpointId: checkpoint });
    broadcastToBag(bagId, { event: 'StateChanged', toState, flightId, checkpoint });

    if (toState === 6) {
      const passengerHash = String(parsed.passenger_hash ?? '');
      const destAirport   = String(parsed.dest_airport ?? '');
      notifyDelivered(bagId, flightId, destAirport, passengerHash).catch(() => {});
    }
  }

  if (shortType === 'BaggageAnomaly') {
    const bagId         = String(parsed.bag_id ?? '');
    const flightId      = String(parsed.flight_id ?? '');
    const anomalyType   = Number(parsed.anomaly_type ?? 0);
    const description   = String(parsed.description ?? '');
    const passengerHash = String(parsed.passenger_hash ?? '');

    broadcastToBag(bagId, { event: 'Anomaly', anomalyType, description });
    notifyAnomaly(bagId, flightId, anomalyType, description, passengerHash).catch(() => {});
  }

  if (shortType === 'ManifestMismatchDetected') {
    logger.warn('Manifest mismatch on-chain', { parsed });
  }
}

export function stopEventListener() {
  ws?.close(); ws = null;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
}
