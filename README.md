# ticket-storm-gate

A Cloudflare Worker that puts a waiting room in front of a ticket shop.

Every request is handled at the edge. A first-time visitor gets a signed
*queue ticket* (a random number 0..999,999) in a cookie and sees the queue
page. An admission threshold lives in one KV key; when a visitor's number is
below it, the gate swaps the ticket for a signed *entry pass* and shows the
shop page. Nothing per user is stored server-side — the cookie's HMAC
signature is the whole state.

```
src/index.ts   the gate: who may pass
src/token.ts   signing and verifying tickets and passes
src/pages.ts   the two HTML pages
admit.sh       raises the admission threshold step by step
```

## What you need

- Node.js 20 or newer, and npm
- A Cloudflare account (the free plan is enough)

## Deploy it, from scratch

**1. Install dependencies**

```bash
npm install
```

This also runs `wrangler types`, which generates `worker-configuration.d.ts`.
That file is not in the archive on purpose — it is generated, never edited.

**2. Log in to your Cloudflare account**

```bash
npx wrangler login
```

**3. Create the KV namespace**

```bash
npx wrangler kv namespace create QUEUE_STATE
```

It prints an id. Open `wrangler.jsonc` and replace `please_fill_it` with it:

```jsonc
"kv_namespaces": [
    { "binding": "QUEUE_STATE", "id": "<the id you just got>", "remote": true }
]
```

**4. Set the signing secret**

`QUEUE_KEYS` is a comma-separated key ring, `id:secret`, newest key first.
One key is enough to start. Generate a random secret and store it:

```bash
openssl rand -hex 32          # copy the output
npx wrangler secret put QUEUE_KEYS
# when prompted, paste:  k1:<the random hex>
```

It is a secret, not a var — it never goes into `wrangler.jsonc`.

**5. Deploy**

```bash
npm run deploy
```

Wrangler prints the URL, something like
`https://ticket-storm-gate.<your-subdomain>.workers.dev`.

**6. Start with the gate closed**

```bash
npx wrangler kv key put --binding QUEUE_STATE threshold 0 --remote
```

Open the URL: you are in the queue, with a number and a live counter.

**7. Let people in**

```bash
bash admit.sh
```

It raises the threshold every 15 seconds (5000 → 20000 → ... → 1000000).
The open queue page polls `/api/queue-status` and reloads itself the moment
your number is admitted. To let everyone in at once:

```bash
npx wrangler kv key put --binding QUEUE_STATE threshold 1000000 --remote
```

## Running it locally

```bash
cp .dev.vars.example .dev.vars    # local-only secret, never commit it
npm run dev
```

Note: the KV binding is marked `"remote": true`, so `wrangler dev` reads the
real namespace in your account — do step 3 first, or drop that line to use a
local KV store instead (then set the threshold without `--remote`).

Other scripts: `npm run typecheck`, `npm run tail` (live logs from production).

## Not in this archive

These are generated or machine-local, and are recreated by the steps above:

| | |
|---|---|
| `node_modules/` | `npm install` |
| `worker-configuration.d.ts` | `npm install` (or `npm run types`) |
| `.wrangler/` | `wrangler dev` (local state cache) |
| `.dev.vars` | copy from `.dev.vars.example` |

`package-lock.json` **is** included, so you get the same dependency versions.

## If something goes wrong

- **Everyone is stuck in the queue.** The threshold key is missing or the
  worker cannot read KV. On any failure the gate deliberately admits nobody.
  Check step 3 and step 6, and `npm run tail`.
- **`QUEUE_KEYS is empty`.** Step 4 was skipped, or locally `.dev.vars` is
  missing.
- **Thrown out of the queue after a deploy.** The secret changed; old
  cookies no longer verify. Keep the old key in the ring when rotating:
  `k2:<new>,k1:<old>`.
