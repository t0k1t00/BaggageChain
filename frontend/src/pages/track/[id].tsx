// frontend/src/pages/track/[id].tsx
'use client';
import { useRouter } from 'next/router';
import { useEffect, useState, useRef } from 'react';
import { useBaggage } from '../../hooks/useBaggage';
import { StatusBadge } from '../../components/StatusBadge';
import { Timeline } from '../../components/Timeline';

// ── QR Code generator (lightweight, no dependency) ────────────────────────────
// Uses the free Google Charts QR API (no key needed, privacy: URL only)
function QrCode({ url }: { url: string }) {
  const encoded = encodeURIComponent(url);
  const src     = `https://api.qrserver.com/v1/create-qr-code/?size=120x120&data=${encoded}`;
  return (
    <div className="flex flex-col items-center gap-2">
      <img src={src} alt="QR code" width={96} height={96} className="rounded-lg border border-gray-200" />
      <p className="text-xs text-gray-400">Scan to track</p>
    </div>
  );
}

// ── Human timestamp ────────────────────────────────────────────────────────────
// Sui epochs are ~24 hours. Genesis of testnet epoch 0 ≈ 2023-01-01T00:00:00Z.
// For a real deployment, read the epoch start time from the network.
const TESTNET_EPOCH_0_MS = 1672531200_000; // 2023-01-01 UTC
const EPOCH_DURATION_MS  = 24 * 60 * 60 * 1000;

export function epochToHuman(epochStr: string): string {
  const epoch = Number(epochStr);
  if (isNaN(epoch) || epoch === 0) return '—';
  const ms = TESTNET_EPOCH_0_MS + epoch * EPOCH_DURATION_MS;
  return new Date(ms).toLocaleString(undefined, {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

// ── Page ───────────────────────────────────────────────────────────────────────

export default function TrackByIdPage() {
  const router = useRouter();
  const bagId  = typeof router.query.id === 'string' ? router.query.id : null;
  const { data, loading, error } = useBaggage(bagId);
  const [alertVisible, setAlertVisible] = useState(false);
  const prevState = useRef<number | null>(null);

  // Show alert banner when state changes to Flagged
  useEffect(() => {
    if (data && prevState.current !== null && data.currentState === 7) {
      setAlertVisible(true);
    }
    if (data) prevState.current = data.currentState;
  }, [data?.currentState]);

  const trackUrl = typeof window !== 'undefined'
    ? `${window.location.origin}/track/${bagId}`
    : '';

  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-50 to-white">
      <header className="bg-white border-b border-gray-200 px-6 py-4">
        <div className="max-w-2xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button onClick={() => router.push('/')} className="text-gray-400 hover:text-gray-600 mr-1">←</button>
            <span className="text-xl">🧳</span>
            <h1 className="text-base font-semibold text-gray-900">BaggageChain</h1>
          </div>
          <a href="/dashboard" className="text-xs text-gray-500 hover:text-indigo-600">
            Ops dashboard →
          </a>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-6 py-8">
        {loading && (
          <div className="flex items-center gap-3 text-gray-500 text-sm">
            <div className="w-4 h-4 border-2 border-indigo-400 border-t-transparent rounded-full animate-spin" />
            Loading from blockchain…
          </div>
        )}

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-4 text-sm">{error}</div>
        )}

        {/* Anomaly alert banner */}
        {alertVisible && (
          <div className="mb-4 bg-red-50 border border-red-200 rounded-xl p-4 flex items-start justify-between">
            <div>
              <p className="font-medium text-red-800 text-sm">Baggage anomaly detected</p>
              <p className="text-red-600 text-xs mt-0.5">
                Your bag has been flagged. Airport staff have been notified and are investigating.
              </p>
            </div>
            <button onClick={() => setAlertVisible(false)} className="text-red-400 hover:text-red-600 text-lg leading-none ml-4">×</button>
          </div>
        )}

        {data && (
          <div className="space-y-6">
            {/* Summary + QR */}
            <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  <p className="text-sm text-gray-500">Flight BA{data.flightId}</p>
                  <h2 className="text-xl font-bold mt-0.5 mb-3">
                    {data.originAirport} → {data.destAirport}
                  </h2>
                  <StatusBadge state={data.currentState} large />

                  <div className="grid grid-cols-3 gap-4 mt-4 pt-4 border-t border-gray-100">
                    <div>
                      <p className="text-xs text-gray-400">Transitions</p>
                      <p className="text-sm font-semibold font-mono">{data.transitionCount}</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-400">Chain nonce</p>
                      <p className="text-sm font-semibold font-mono">{data.nonce}</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-400">Registered</p>
                      <p className="text-sm font-semibold">{epochToHuman(data.registeredAt)}</p>
                    </div>
                  </div>
                </div>
                {trackUrl && <QrCode url={trackUrl} />}
              </div>
            </div>

            {/* Timeline */}
            <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
              <h3 className="font-semibold mb-6">Journey timeline</h3>
              <Timeline history={data.history} currentState={data.currentState} />
            </div>

            {/* Blockchain proof */}
            <div className="bg-gray-50 rounded-xl border border-gray-200 p-4">
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-2">Blockchain proof</p>
              <p className="text-xs text-gray-600 font-mono break-all">{data.id}</p>
              <p className="text-xs text-gray-400 mt-1">
                {data.transitionCount} immutable state transitions on Sui blockchain. Tamper-proof and auditable.
              </p>
              <a
                href={`https://suiexplorer.com/object/${data.id}?network=testnet`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-indigo-600 hover:text-indigo-800 mt-1 inline-block"
              >
                View on Sui Explorer →
              </a>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
