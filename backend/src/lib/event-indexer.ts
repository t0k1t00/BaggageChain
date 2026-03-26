// backend/src/lib/event-indexer.ts
// Lightweight in-memory event index.
// Consumes on-chain events via the event listener and stores them
// for fast querying without hitting the RPC on every request.
// In production: replace store with PostgreSQL or TimescaleDB.

import { logger } from './logger';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface IndexedEvent {
  id:          string;   // txDigest + eventSeq
  type:        string;   // e.g. "BaggageStateChanged"
  bagId:       string;
  flightId:    string;
  timestamp:   number;   // Unix ms
  epochTime:   string;
  data:        Record<string, unknown>;
}

export interface DashboardStats {
  totalBagsToday:    number;
  deliveredToday:    number;
  flaggedActive:     number;
  inTransitNow:      number;
  manifestMismatches: number;
  avgJourneyEpochs:  number;
  recentEvents:      IndexedEvent[];
  scannerActivity:   ScannerActivity[];
}

export interface ScannerActivity {
  checkpointId: string;
  eventCount:   number;
  lastSeen:     number;
}

// ── Store ─────────────────────────────────────────────────────────────────────

class EventIndexer {
  private events: IndexedEvent[] = [];
  private readonly MAX_EVENTS = 10_000;

  // Summary counters (reset daily in production)
  private stats = {
    deliveredToday:     0,
    manifestMismatches: 0,
    journeyDurations:   [] as number[],
  };

  private activeBags    = new Map<string, string>(); // bagId → currentState name
  private scannerCounts = new Map<string, { count: number; lastSeen: number }>();

  // ── Ingest ──────────────────────────────────────────────────────────────────

  ingest(
    txDigest: string,
    eventSeq: number,
    eventType: string,
    parsed: Record<string, unknown>,
  ): void {
    const bagId    = String(parsed.bag_id   ?? parsed.bagId   ?? '');
    const flightId = String(parsed.flight_id ?? parsed.flightId ?? '');
    const epoch    = String(parsed.timestamp ?? '');
    const tsMs     = Date.now();

    const ev: IndexedEvent = {
      id:        `${txDigest}:${eventSeq}`,
      type:      eventType,
      bagId,
      flightId,
      timestamp: tsMs,
      epochTime: epoch,
      data:      parsed,
    };

    // Prepend (newest first) and trim
    this.events.unshift(ev);
    if (this.events.length > this.MAX_EVENTS) {
      this.events.length = this.MAX_EVENTS;
    }

    this.updateStats(ev);
    logger.debug('Event indexed', { type: eventType, bagId });
  }

  private updateStats(ev: IndexedEvent): void {
    const type = ev.type;

    if (type.includes('StateChanged')) {
      const toState  = Number(ev.data.to_state ?? ev.data.toState ?? -1);
      const stateName = String(ev.data.state_name ?? '');
      if (bagId(ev)) this.activeBags.set(bagId(ev), stateName);

      if (toState === 6) { // Delivered
        this.stats.deliveredToday++;
        const duration = Number(ev.data.journey_duration ?? 0);
        if (duration > 0) this.stats.journeyDurations.push(duration);
        this.activeBags.delete(bagId(ev));
      }

      // Update scanner activity
      const ckpt = String(ev.data.checkpoint_id ?? ev.data.checkpointId ?? '');
      if (ckpt) {
        const existing = this.scannerCounts.get(ckpt) ?? { count: 0, lastSeen: 0 };
        this.scannerCounts.set(ckpt, {
          count:    existing.count + 1,
          lastSeen: ev.timestamp,
        });
      }
    }

    if (type.includes('ManifestMismatch')) {
      this.stats.manifestMismatches++;
    }
  }

  // ── Query ───────────────────────────────────────────────────────────────────

  getRecentEvents(limit = 50, type?: string): IndexedEvent[] {
    const filtered = type
      ? this.events.filter(e => e.type.includes(type))
      : this.events;
    return filtered.slice(0, limit);
  }

  getEventsByBag(bagId: string): IndexedEvent[] {
    return this.events.filter(e => e.bagId === bagId);
  }

  getEventsByFlight(flightId: string): IndexedEvent[] {
    return this.events.filter(e => e.flightId === flightId);
  }

  getDashboardStats(): DashboardStats {
    const durations  = this.stats.journeyDurations;
    const avgJourney = durations.length
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : 0;

    const inTransit  = [...this.activeBags.values()].filter(s => s === 'InTransit').length;
    const flagged    = [...this.activeBags.values()].filter(s => s === 'Flagged').length;

    const scannerActivity: ScannerActivity[] = [...this.scannerCounts.entries()]
      .map(([checkpointId, v]) => ({ checkpointId, ...v }))
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .slice(0, 20);

    return {
      totalBagsToday:     this.stats.deliveredToday + this.activeBags.size,
      deliveredToday:     this.stats.deliveredToday,
      flaggedActive:      flagged,
      inTransitNow:       inTransit,
      manifestMismatches: this.stats.manifestMismatches,
      avgJourneyEpochs:   avgJourney,
      recentEvents:       this.getRecentEvents(20),
      scannerActivity,
    };
  }
}

function bagId(ev: IndexedEvent): string { return ev.bagId; }

// ── Singleton ─────────────────────────────────────────────────────────────────

let _indexer: EventIndexer | null = null;
export function getIndexer(): EventIndexer {
  if (!_indexer) _indexer = new EventIndexer();
  return _indexer;
}
