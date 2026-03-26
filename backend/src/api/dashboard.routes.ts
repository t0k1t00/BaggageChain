// backend/src/api/dashboard.routes.ts
import { Router, Request, Response } from 'express';
import { getIndexer } from '../lib/event-indexer';
import { getWatchlistStats } from '../services/anomaly.service';

export const dashboardRouter = Router();

dashboardRouter.get('/stats', (_req: Request, res: Response) => {
  const indexer  = getIndexer();
  const stats    = indexer.getDashboardStats();
  const watchlist = getWatchlistStats();

  res.json({
    ...stats,
    anomalyWatchlist: watchlist,
    generatedAt: new Date().toISOString(),
  });
});

dashboardRouter.get('/events', (req: Request, res: Response) => {
  const limit  = Math.min(Number(req.query.limit ?? 50), 200);
  const type   = req.query.type as string | undefined;
  const events = getIndexer().getRecentEvents(limit, type);
  res.json({ events, total: events.length });
});

dashboardRouter.get('/events/bag/:bagId', (req: Request, res: Response) => {
  const events = getIndexer().getEventsByBag(req.params.bagId);
  res.json({ events, total: events.length });
});

dashboardRouter.get('/events/flight/:flightId', (req: Request, res: Response) => {
  const events = getIndexer().getEventsByFlight(req.params.flightId);
  res.json({ events, total: events.length });
});
