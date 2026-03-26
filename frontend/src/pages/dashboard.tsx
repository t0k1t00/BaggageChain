// frontend/src/pages/dashboard.tsx
'use client';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface DashboardStats {
  totalBagsToday:    number;
  deliveredToday:    number;
  flaggedActive:     number;
  inTransitNow:      number;
  manifestMismatches: number;
  avgJourneyEpochs:  number;
  recentEvents:      RecentEvent[];
  scannerActivity:   ScannerActivity[];
  anomalyWatchlist:  { watched: number };
}

interface RecentEvent {
  id:        string;
  type:      string;
  bagId:     string;
  flightId:  string;
  timestamp: number;
  epochTime: string;
  data:      Record<string, unknown>;
}

interface ScannerActivity {
  checkpointId: string;
  eventCount:   number;
  lastSeen:     number;
}

const STATE_COLORS: Record<string, string> = {
  BaggageStateChanged: 'bg-blue-100 text-blue-800',
  BaggageAnomaly:      'bg-red-100 text-red-800',
  BaggageDelivered:    'bg-green-100 text-green-800',
  ManifestMismatch:    'bg-orange-100 text-orange-800',
};

function timeAgo(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  return `${Math.floor(diff / 3_600_000)}h ago`;
}

export default function DashboardPage() {
  const [stats,   setStats]   = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState<string | null>(null);

  async function fetchStats() {
    try {
      const res = await api.get<DashboardStats>('/dashboard/stats');
      setStats(res.data);
      setError(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchStats();
    const interval = setInterval(fetchStats, 15_000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b border-gray-200 px-6 py-4">
        <div className="max-w-6xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="text-2xl">🧳</span>
            <div>
              <h1 className="text-lg font-semibold text-gray-900">BaggageChain</h1>
              <p className="text-xs text-gray-500">Operations dashboard</p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <a href="/" className="text-sm text-indigo-600 hover:text-indigo-800">
              Passenger tracker
            </a>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-green-100 text-green-800 text-xs font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse"></span>
              Live
            </span>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-8 space-y-8">
        {loading && (
          <div className="flex items-center gap-3 text-gray-500 text-sm">
            <div className="w-4 h-4 border-2 border-indigo-400 border-t-transparent rounded-full animate-spin" />
            Loading dashboard...
          </div>
        )}

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-4 text-sm">
            {error}
          </div>
        )}

        {stats && (
          <>
            {/* Metric cards */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
              <MetricCard label="Total bags today"    value={stats.totalBagsToday}    color="indigo" />
              <MetricCard label="Delivered"           value={stats.deliveredToday}    color="green" />
              <MetricCard label="In transit"          value={stats.inTransitNow}      color="blue" />
              <MetricCard label="Flagged"             value={stats.flaggedActive}     color="red" />
              <MetricCard label="Manifest mismatches" value={stats.manifestMismatches} color="orange" />
              <MetricCard label="Watching anomalies"  value={stats.anomalyWatchlist.watched} color="purple" />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Recent events */}
              <div className="bg-white rounded-2xl border border-gray-200 p-6">
                <h2 className="font-semibold text-gray-900 mb-4">Recent events</h2>
                {stats.recentEvents.length === 0 ? (
                  <p className="text-gray-400 text-sm">No events yet</p>
                ) : (
                  <div className="space-y-2">
                    {stats.recentEvents.slice(0, 12).map(ev => (
                      <div key={ev.id} className="flex items-start gap-3 py-2 border-b border-gray-50 last:border-0">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded-full shrink-0 ${STATE_COLORS[ev.type] ?? 'bg-gray-100 text-gray-700'}`}>
                          {ev.type.replace('Baggage', '').replace('Manifest', 'Manifest ')}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs text-gray-700 font-mono truncate">
                            {ev.bagId ? ev.bagId.substring(0, 24) + '…' : `Flight ${ev.flightId}`}
                          </p>
                          <p className="text-xs text-gray-400">{timeAgo(ev.timestamp)}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Scanner activity */}
              <div className="bg-white rounded-2xl border border-gray-200 p-6">
                <h2 className="font-semibold text-gray-900 mb-4">Scanner activity</h2>
                {stats.scannerActivity.length === 0 ? (
                  <p className="text-gray-400 text-sm">No scanner data yet</p>
                ) : (
                  <div className="space-y-3">
                    {stats.scannerActivity.slice(0, 10).map(s => (
                      <div key={s.checkpointId} className="flex items-center gap-3">
                        <span className="text-xs font-mono text-gray-700 w-32 shrink-0 truncate">
                          {s.checkpointId}
                        </span>
                        <div className="flex-1 bg-gray-100 rounded-full h-2 overflow-hidden">
                          <div
                            className="bg-indigo-500 h-2 rounded-full"
                            style={{ width: `${Math.min(100, (s.eventCount / 20) * 100)}%` }}
                          />
                        </div>
                        <span className="text-xs text-gray-500 w-12 text-right">
                          {s.eventCount} scans
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function MetricCard({ label, value, color }: { label: string; value: number; color: string }) {
  const colorMap: Record<string, string> = {
    indigo: 'bg-indigo-50 text-indigo-700',
    green:  'bg-green-50 text-green-700',
    blue:   'bg-blue-50 text-blue-700',
    red:    'bg-red-50 text-red-700',
    orange: 'bg-orange-50 text-orange-700',
    purple: 'bg-purple-50 text-purple-700',
  };

  return (
    <div className={`rounded-xl p-4 ${colorMap[color] ?? 'bg-gray-50 text-gray-700'}`}>
      <p className="text-xs font-medium opacity-70 mb-1">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
    </div>
  );
}
