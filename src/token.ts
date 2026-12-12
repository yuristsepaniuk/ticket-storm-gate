/**
 * Signed queue tickets and entry passes.
 *
 * The whole point: the user carries their own place in the queue. We store
 * nothing per user anywhere. We only verify a signature, which costs about
 * twenty microseconds of local CPU and no network at all.
 *
 * Format (both tokens):
 *   v1.<eventId>.<value>.<time>.<keyId>.<signature>
 *
 * The signature covers everything before it. The key id is what makes key
 * rotation possible without throwing five million people out of the queue.
 */

const encoder = new TextEncoder();

export type KeyRing = {
  /** The key we sign new tokens with. */
  active: { id: string; secret: string };
  /** Every key we still accept, including the active one. */
  all: Map<string, string>;
};

/**
 * QUEUE_KEYS is "k2:newsecret,k1:oldsecret". The first entry signs;
 * all of them verify. To rotate: prepend a new key, deploy, and remove
 * the old one after the longest possible queue lifetime has passed.
 */
export function parseKeyRing(raw: string): KeyRing {
  const entries = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const at = part.indexOf(':');
      return { id: part.slice(0, at), secret: part.slice(at + 1) };
    });

  if (entries.length === 0) throw new Error('QUEUE_KEYS is empty');

  return {
    active: entries[0],
    all: new Map(entries.map((e) => [e.id, e.secret])),
  };
}

/** Importing an HMAC key costs real CPU, so keep them per isolate. */
const keyCache = new Map<string, CryptoKey>();

async function hmacKey(secret: string): Promise<CryptoKey> {
  const cached = keyCache.get(secret);
  if (cached) return cached;

  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  keyCache.set(secret, key);
  return key;
}

async function sign(payload: string, secret: string): Promise<string> {
  const key = await hmacKey(secret);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));

  // 16 bytes of HMAC-SHA256. Forging needs 2^128 work; the cookie stays small.
  return [...new Uint8Array(mac)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

/** Compare without revealing, through timing, how much of the value matched. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifySigned(
  token: string | null,
  ring: KeyRing,
): Promise<{ eventId: string; value: string; time: number } | null> {
  if (!token) return null;

  const parts = token.split('.');
  if (parts.length !== 6) return null;

  const [version, eventId, value, rawTime, keyId, signature] = parts;
  if (version !== 'v1') return null;

  const secret = ring.all.get(keyId);
  if (!secret) return null; // signed with a key we have retired

  const payload = `${version}.${eventId}.${value}.${rawTime}.${keyId}`;
  const expected = await sign(payload, secret);
  if (!timingSafeEqual(expected, signature)) return null;

  const time = Number(rawTime);
  if (!Number.isInteger(time)) return null;

  return { eventId, value, time };
}

/* ------------------------------------------------------------------ */
/* Queue ticket: "I am waiting, and this is my place"                   */
/* ------------------------------------------------------------------ */

export type QueueTicket = {
  eventId: string;
  /** Lottery number, 0 .. 999,999. Lower is admitted sooner. */
  number: number;
  /** Unix seconds. Used to expire abandoned tickets. */
  issuedAt: number;
};

/** How long a ticket stays valid if the holder does nothing. */
const TICKET_TTL_SECONDS = 7200;

export async function issueTicket(
  eventId: string,
  ring: KeyRing,
): Promise<{ ticket: QueueTicket; cookie: string }> {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);

  const ticket: QueueTicket = {
    eventId,
    number: bytes[0] % 1_000_000,
    issuedAt: Math.floor(Date.now() / 1000),
  };

  const payload =
    `v1.${eventId}.${ticket.number}.${ticket.issuedAt}.${ring.active.id}`;
  const signature = await sign(payload, ring.active.secret);

  return { ticket, cookie: `${payload}.${signature}` };
}

export async function verifyTicket(
  cookie: string | null,
  ring: KeyRing,
): Promise<QueueTicket | null> {
  const parsed = await verifySigned(cookie, ring);
  if (!parsed) return null;

  const number = Number(parsed.value);
  if (!Number.isInteger(number) || number < 0 || number > 999_999) return null;

  const age = Math.floor(Date.now() / 1000) - parsed.time;
  if (age > TICKET_TTL_SECONDS || age < -60) return null; // -60 allows clock skew

  return { eventId: parsed.eventId, number, issuedAt: parsed.time };
}

/* ------------------------------------------------------------------ */
/* Entry pass: "I was let in, and I may use the API"                    */
/* ------------------------------------------------------------------ */

export async function issuePass(
  eventId: string,
  userId: string,
  ring: KeyRing,
  ttlSeconds: number,
): Promise<string> {
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;

  const payload = `v1.${eventId}.${userId}.${expiresAt}.${ring.active.id}`;
  const signature = await sign(payload, ring.active.secret);

  return `${payload}.${signature}`;
}

export async function verifyPass(
  cookie: string | null,
  ring: KeyRing,
): Promise<{ eventId: string; userId: string } | null> {
  const parsed = await verifySigned(cookie, ring);
  if (!parsed) return null;

  // The time field on a pass is an expiry, not an issue time.
  if (parsed.time <= Math.floor(Date.now() / 1000)) return null;

  return { eventId: parsed.eventId, userId: parsed.value };
}

/* ------------------------------------------------------------------ */
/* Cookies                                                              */
/* ------------------------------------------------------------------ */

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;

  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq > 0 && trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return null;
}

export function setCookie(name: string, value: string, maxAge: number): string {
  return [
    `${name}=${value}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
  ].join('; ');
}
