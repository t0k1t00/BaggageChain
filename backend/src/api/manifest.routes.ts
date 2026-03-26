// backend/src/api/manifest.routes.ts
import { Router, Request, Response } from 'express';
import {
  createFlightManifest,
  confirmBagLoaded,
  setManifestInFlight,
  confirmBagUnloaded,
  finalizeManifest,
  getManifestStatus,
} from '../services/manifest.service';
import {
  requireOracleSignature,
  deviceRateLimit,
  validate,
  ManifestCreateSchema,
  ManifestBagSchema,
} from '../middleware/oracle.middleware';
import { logger } from '../lib/logger';

export const manifestRouter = Router();

manifestRouter.post(
  '/create',
  requireOracleSignature,
  deviceRateLimit,
  validate(ManifestCreateSchema),
  async (req: Request, res: Response) => {
    try {
      const { flightId, expectedCount, originAirport, destAirport, deviceCapId, kmsKeyId } = req.body;
      const result = await createFlightManifest(
        flightId, expectedCount, originAirport, destAirport, deviceCapId, kmsKeyId,
      );
      res.status(201).json({ success: true, ...result });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('Create manifest failed', { err: msg });
      res.status(500).json({ error: msg });
    }
  },
);

manifestRouter.post(
  '/bag-loaded',
  requireOracleSignature,
  deviceRateLimit,
  validate(ManifestBagSchema),
  async (req: Request, res: Response) => {
    try {
      const { flightId, bagId, deviceCapId, kmsKeyId } = req.body;
      const result = await confirmBagLoaded(flightId, bagId, deviceCapId, kmsKeyId);
      res.json({ success: true, ...result });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  },
);

manifestRouter.post(
  '/in-flight',
  requireOracleSignature,
  deviceRateLimit,
  async (req: Request, res: Response) => {
    try {
      const { flightId, deviceCapId, kmsKeyId } = req.body;
      const result = await setManifestInFlight(flightId, deviceCapId, kmsKeyId);
      res.json({ success: true, ...result });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  },
);

manifestRouter.post(
  '/bag-unloaded',
  requireOracleSignature,
  deviceRateLimit,
  validate(ManifestBagSchema),
  async (req: Request, res: Response) => {
    try {
      const { flightId, bagId, deviceCapId, kmsKeyId } = req.body;
      const result = await confirmBagUnloaded(flightId, bagId, deviceCapId, kmsKeyId);
      res.json({ success: true, ...result });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  },
);

manifestRouter.post(
  '/finalize',
  requireOracleSignature,
  deviceRateLimit,
  async (req: Request, res: Response) => {
    try {
      const { flightId, deviceCapId, kmsKeyId } = req.body;
      const result = await finalizeManifest(flightId, deviceCapId, kmsKeyId);
      res.json({ success: true, ...result });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  },
);

manifestRouter.get('/:flightId', async (req: Request, res: Response) => {
  const flightId = parseInt(req.params.flightId, 10);
  const manifest = await getManifestStatus(flightId);
  if (!manifest) {
    res.status(404).json({ error: 'Manifest not found for this flight' });
    return;
  }
  res.json(manifest);
});
