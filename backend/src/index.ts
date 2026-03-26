// backend/src/index.ts
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { config } from './lib/config';
import { logger } from './lib/logger';
import { initKms } from './lib/kms';
import { baggageRouter } from './api/baggage.routes';
import { manifestRouter } from './api/manifest.routes';
import { dashboardRouter } from './api/dashboard.routes';
import { startAnomalyDetection, stopAnomalyDetection } from './services/anomaly.service';
import { startEventListener, stopEventListener } from './services/event-listener.service';

const app = express();

app.use(helmet());
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '1mb' }));
app.use(rateLimit({
  windowMs: config.RATE_LIMIT_WINDOW_MS,
  max:      config.RATE_LIMIT_MAX,
  message:  { error: 'Too many requests' },
}));

app.use('/api/baggage',   baggageRouter);
app.use('/api/manifest',  manifestRouter);
app.use('/api/dashboard', dashboardRouter);

app.get('/health', (_req, res) => {
  res.json({
    status:   'ok',
    network:  config.SUI_NETWORK,
    package:  config.PACKAGE_ID,
    manifest: config.MANIFEST_REGISTRY_ID ?? 'not configured',
    time:     new Date().toISOString(),
  });
});

app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Unhandled error', { err: err.message });
  res.status(500).json({ error: 'Internal server error' });
});

async function start() {
  // Init KMS — loads all device keys from env
  initKms();

  startEventListener();
  startAnomalyDetection();

  const server = app.listen(config.PORT, () => {
    logger.info(`BaggageChain v2 backend running on port ${config.PORT}`);
    logger.info(`Network: ${config.SUI_NETWORK} | Package: ${config.PACKAGE_ID}`);
  });

  const shutdown = (signal: string) => {
    logger.info(`${signal} — shutting down`);
    stopAnomalyDetection();
    stopEventListener();
    server.close(() => process.exit(0));
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));
}

start().catch(err => { logger.error('Startup failed', { err }); process.exit(1); });
export default app;
