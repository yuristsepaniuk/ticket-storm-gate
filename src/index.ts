/**
 * The gate.
 *
 * Every request for the ticket pages passes through this code, in the data
 * centre nearest to the user. Almost none of them go any further.
 *
 * Rule for this file: it decides WHO MAY PASS, and nothing else. No business
 * logic, no dependencies, no data access beyond one integer.
 */

import {
  parseKeyRing,
  issueTicket,
  verifyTicket,
  issuePass,
  verifyPass,
  readCookie,
  setCookie,
  type KeyRing,
} from './token';
import { queuePage, shopPage } from './pages';

export interface Env {
  EVENT_ID: string;
  /** "k2:newsecret,k1:oldsecret" - the first one signs, all of them verify. */
  QUEUE_KEYS: string;
  QUEUE_STATE: KVNamespace;
}

const THRESHOLD_KEY = 'threshold';
const PASS_TTL_SECONDS = 900;
const TICKET_TTL_SECONDS = 7200;

/** How long one data centre reuses the threshold it read from KV. */
const THRESHOLD_CACHE_SECONDS = 2;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await handle(request, env, ctx);
    } catch (error) {
      // Fail towards FEWER people in the shop, never more. Letting everyone
      // in on an error would break the system the gate exists to protect.
      console.error('gate error', error);
      return html(queuePage(null, 0));
    }
  },
};

async function handle(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const ring = parseKeyRing(env.QUEUE_KEYS);

  if (url.pathname === '/api/queue-status') {
    return queueStatus(request, env, ctx, ring);
  }

  if (url.pathname === '/' || url.pathname.startsWith('/event/')) {
    return gate(request, env, ctx, ring);
  }

  // Anything else is a normal request. Send it on unchanged.
  return fetch(request);
}

/**
 * Four cases, written in the order of how often they happen.
 * Case 4 is where 99% of the traffic stops.
 */
async function gate(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  ring: KeyRing,
): Promise<Response> {
  // 1. Already admitted. The only case that reaches the real shop.
  const pass = await verifyPass(readCookie(request, 'entry_pass'), ring);
  if (pass) {
    return html(shopPage(colo(request)));
  }

  const threshold = await currentThreshold(env, ctx);
  const ticket = await verifyTicket(readCookie(request, 'queue_ticket'), ring);

  // 2. First visit: hand out a lottery number and show the queue.
  if (!ticket) {
    const issued = await issueTicket(env.EVENT_ID, ring);
    const response = html(queuePage(issued.ticket, threshold));
    response.headers.append(
      'set-cookie',
      setCookie('queue_ticket', issued.cookie, TICKET_TTL_SECONDS),
    );
    return response;
  }

  // 3. Their turn has come: exchange the ticket for an entry pass.
  if (ticket.number <= threshold) {
    // In a real system the identity comes from the login session. Here the
    // ticket number stands in for it, so that a pass is at least tied to
    // one queue place and cannot be shared without also sharing that.
    const userId = `q_${ticket.number}`;

    const newPass = await issuePass(env.EVENT_ID, userId, ring, PASS_TTL_SECONDS);
    const response = html(shopPage(colo(request)));
    response.headers.append(
      'set-cookie',
      setCookie('entry_pass', newPass, PASS_TTL_SECONDS),
    );
    return response;
  }

  // 4. Still waiting.
  return html(queuePage(ticket, threshold));
}

/** A tiny JSON endpoint the queue page polls every few seconds. */
async function queueStatus(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  ring: KeyRing,
): Promise<Response> {
  const threshold = await currentThreshold(env, ctx);
  const ticket = await verifyTicket(readCookie(request, 'queue_ticket'), ring);

  return Response.json(
    {
      threshold,
      number: ticket?.number ?? null,
      ahead: ticket ? Math.max(0, ticket.number - threshold) : null,
      admitted: ticket ? ticket.number <= threshold : false,
      colo: colo(request),
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}

/**
 * Read the admission threshold from KV, but not more than once every two
 * seconds per data centre. Without this, a busy PoP would read KV thousands
 * of times per second for a number that changes every five seconds.
 *
 * On any failure we return 0, which means "nobody is admitted" - the safe
 * direction.
 */
async function currentThreshold(env: Env, ctx: ExecutionContext): Promise<number> {
  const cacheKey = new Request('https://gate.internal/threshold');
  const cache = caches.default;

  try {
    const hit = await cache.match(cacheKey);
    if (hit) return Number(await hit.text()) || 0;

    const value = (await env.QUEUE_STATE.get(THRESHOLD_KEY)) ?? '0';

    const response = new Response(value, {
      headers: { 'cache-control': `max-age=${THRESHOLD_CACHE_SECONDS}` },
    });
    ctx.waitUntil(cache.put(cacheKey, response.clone()));

    return Number(value) || 0;
  } catch (error) {
    console.error('threshold read failed', error);
    return 0;
  }
}

function colo(request: Request): string {
  return (request as { cf?: { colo?: string } }).cf?.colo ?? 'local';
}

function html(body: string): Response {
  return new Response(body, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}
