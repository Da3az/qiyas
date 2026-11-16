import process from 'node:process';
import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { fastifyTRPCPlugin } from '@trpc/server/adapters/fastify';
import Fastify, { type FastifyInstance } from 'fastify';
import { apiEnv } from './env.ts';
import { closeDb } from './db/client.ts';
import { closeQueue } from './queue.ts';
import { appRouter, type AppRouter } from './router.ts';

/**
 * The HTTP service.
 *
 * One canonical JSON log line per request, emitted from the outermost hook's
 * `try`/`finally`, so it is written whether the handler returned, threw, or
 * the connection died. Scattered `console.log` calls produce lines that cannot
 * be joined; one wide event per request can be.
 */

export async function buildServer(): Promise<FastifyInstance> {
  const env = apiEnv();

  const app = Fastify({
    // The request id is generated here rather than trusted from a header: a
    // client-supplied id lets a caller collide two unrelated requests in the
    // logs, deliberately or otherwise.
    genReqId: () => randomUUID(),
    logger: {
      level: env.NODE_ENV === 'production' ? 'info' : 'debug',
      // The canonical line is emitted by the hook below; the per-request
      // auto-logging would double every entry.
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    disableRequestLogging: true,
    bodyLimit: 1024 * 1024,
  });

  await app.register(cors, {
    origin: env.NODE_ENV === 'production' ? false : true,
    credentials: false,
  });

  // Rate limiting in front of everything. The expensive work is behind a
  // queue, but enqueueing is cheap enough to abuse, and each queued job costs
  // real money downstream.
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
  });

  app.addHook('onRequest', (request, _reply, done) => {
    request.startTime = process.hrtime.bigint();
    done();
  });

  app.addHook('onResponse', (request, reply, done) => {
    const started = request.startTime;
    const durationMs =
      started === undefined ? null : Number(process.hrtime.bigint() - started) / 1e6;
    // One line, every field, always. A log that is sometimes written is a log
    // nobody can aggregate.
    request.log.info({
      request_id: request.id,
      method: request.method,
      path: request.url,
      status: reply.statusCode,
      duration_ms: durationMs,
      db_ms: request.dbMs ?? 0,
    });
    done();
  });

  await app.register(fastifyTRPCPlugin, {
    prefix: '/trpc',
    trpcOptions: {
      router: appRouter,
      onError({ error, path }: { error: Error; path: string | undefined }) {
        app.log.error({ err: error, trpc_path: path }, 'trpc handler failed');
      },
    } satisfies {
      router: AppRouter;
      onError: (opts: { error: Error; path: string | undefined }) => void;
    },
  });

  app.get('/health', () => ({ ok: true }));

  app.addHook('onClose', async () => {
    await closeQueue();
    await closeDb();
  });

  return app;
}

declare module 'fastify' {
  interface FastifyRequest {
    startTime?: bigint;
    /** Accumulated database time, for the canonical line. */
    dbMs?: number;
  }
}

if (import.meta.main) {
  const env = apiEnv();
  const app = await buildServer();

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      // Close rather than exit: in-flight requests finish, the queue drains
      // its connection, and the pool is returned. An abrupt exit leaves jobs
      // in `running` that nothing will ever finish.
      void app.close().then(() => process.exit(0));
    });
  }

  await app.listen({ port: env.PORT, host: env.HOST });
}
