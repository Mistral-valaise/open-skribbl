import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import type { RoomRegistry } from './rooms/registry.js';

/**
 * Internal-only rollout control server (spec 012, AC-012-16 & AC-012-17).
 * Bound to `ADMIN_PORT` and isolated from public ingress by NetworkPolicy.
 */
export function createAdminServer(registry: RoomRegistry, token?: string | null): FastifyInstance {
  const admin = Fastify({ bodyLimit: 1024 });

  admin.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  const digest = (value: string) => createHash('sha256').update(value).digest();
  const expected = token ? digest(`Bearer ${token}`) : null;
  admin.addHook('onRequest', async (request, reply) => {
    const authorization = request.headers.authorization;
    if (!expected || !authorization || !timingSafeEqual(expected, digest(authorization))) {
      return reply.header('WWW-Authenticate', 'Bearer').code(401).send({ error: 'unauthorized' });
    }
  });

  admin.get('/internal/drain', async () => registry.drainStatus());

  admin.post('/internal/drain/lock', async (request) => {
    const body = (request.body ?? {}) as { ttlMs?: unknown; reason?: unknown };
    return registry.lockDrain({
      ttlMs: typeof body.ttlMs === 'number' ? body.ttlMs : undefined,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    });
  });

  admin.post('/internal/drain/unlock', async () => registry.unlockDrain());

  return admin;
}
