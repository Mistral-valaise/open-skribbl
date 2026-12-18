import { SpanKind, SpanStatusCode, type Span } from '@opentelemetry/api';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  boundedSpanAttributes,
  spanNameForHttp,
  type Labels,
  type SpanAttributes,
} from './contract.js';
import type { Telemetry } from './telemetry.js';
import { remoteParent } from './traceparent.js';

interface Pending {
  span?: Span;
  startedAt: number;
}

export interface HttpCapacityReader {
  activeRooms(): number;
  wsConnections(): number;
}

/** The route template of a request; never the path a client sent (spec 015, "Privacy"). */
function routeOf(request: FastifyRequest): string {
  // The not-found handler and the static file wildcard have no template worth a label.
  if (request.is404) return 'unmatched';
  return request.routeOptions.url ?? 'unmatched';
}

/**
 * Measures every HTTP request and gives non-probe requests a server span (spec 015).
 * `/healthz` is still recorded in HTTP duration metrics (AC-015-13), but suppressed
 * from trace spans so liveness/readiness probes never drown out real gameplay traces.
 */
export function instrumentHttp(
  server: FastifyInstance,
  telemetry: Telemetry,
  capacity?: HttpCapacityReader,
): HttpTelemetry {
  const pending = new WeakMap<FastifyRequest, Pending>();

  server.addHook('onRequest', async (request) => {
    // The upgrade never gets a response; WebSocket traffic is measured per message.
    if (request.routeOptions.url === '/ws') return;
    const isHealthProbe = request.routeOptions.url === '/healthz';
    const parent = isHealthProbe ? undefined : remoteParent(request.headers.traceparent);
    pending.set(request, {
      startedAt: telemetry.now(),
      ...(isHealthProbe
        ? {}
        : {
            // Named and labelled once the route is known.
            span: telemetry.startSpan('HTTP', { kind: SpanKind.SERVER, parent }),
          }),
    });
  });

  server.addHook('onResponse', async (request, reply) => {
    const entry = pending.get(request);
    if (!entry) return;
    pending.delete(request);
    const route = routeOf(request);
    const labels: Labels = {
      'http.request.method': request.method,
      'http.route': route,
      'http.response.status_code': reply.statusCode,
    };
    telemetry.record('httpDuration', (telemetry.now() - entry.startedAt) / 1000, labels);
    if (!entry.span) return;

    const rawLength = reply.getHeader('content-length');
    const bodySize =
      typeof rawLength === 'number'
        ? rawLength
        : typeof rawLength === 'string' && /^\d+$/.test(rawLength)
          ? Number(rawLength)
          : undefined;
    const attrs: SpanAttributes = {
      ...labels,
      'url.scheme': request.protocol === 'https' ? 'https' : 'http',
      'network.protocol.name': 'http',
      ...(bodySize === undefined ? {} : { 'http.response.body.size': bodySize }),
      ...(capacity
        ? {
            'kritzel.rooms.active': capacity.activeRooms(),
            'kritzel.ws.connections.active': capacity.wsConnections(),
          }
        : {}),
    };
    entry.span.updateName(spanNameForHttp(request.method, route));
    entry.span.setAttributes(boundedSpanAttributes(attrs));
    if (reply.statusCode >= 500) entry.span.setStatus({ code: SpanStatusCode.ERROR });
    entry.span.end();
  });

  return {
    within: (request, fn) => telemetry.within(pending.get(request)?.span, fn),
  };
}

export interface HttpTelemetry {
  /** Runs a handler's work with the request's span active, so child spans and log lines join its trace. */
  within<T>(request: FastifyRequest, fn: () => T): T;
}
