import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import type { Deps } from '../services/runs';
import { HttpError } from '../services/runs';
import { createRunsRouter } from './routes/runs';
import { createAdminQueueRouter } from './routes/adminQueue';
import { idempotency } from './idempotency';
import { translateTexts } from '../services/translate';
import { EmptyQuery, TranslateBody, validate } from './validation';

export function createApp(deps: Deps) {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  if (deps.config.corsOrigins.length) app.use(cors({ origin: deps.config.corsOrigins, exposedHeaders: ['Content-Disposition', 'X-Cache', 'Retry-After'] }));

  app.get('/healthz', async (_req, res) => {
    try {
      await deps.pool.query('SELECT 1');
      res.json({ ok: true });
    } catch (err) {
      res.status(503).json({ ok: false, error: (err as Error).message });
    }
  });

  // Every mutating request with an Idempotency-Key runs at most once (replayed after).
  app.use(idempotency(deps.pool));

  // No authentication: run on a trusted/internal network only.
  app.use('/runs', createRunsRouter(deps));
  app.use('/admin/queue', createAdminQueueRouter(deps.queues));

  // Translate test-case text to English: { texts: string[] } -> { translations: string[] }.
  app.post('/translate', async (req, res, next) => {
    try {
      validate(EmptyQuery, req.query, 'query');
      const { texts } = validate(TranslateBody, req.body);
      res.json({ translations: await translateTexts(deps.cache, texts) });
    } catch (err) {
      next(err instanceof HttpError ? err : new HttpError(502, (err as Error).message));
    }
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: (err as Error)?.message ?? 'internal error' });
  });

  return app;
}
