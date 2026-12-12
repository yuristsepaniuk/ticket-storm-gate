/**
 * The two pages the gate can return.
 *
 * They are strings inside the worker on purpose. There is no build step,
 * no asset upload and no origin request. Five million people can be served
 * this HTML by the CDN itself.
 */

import type { QueueTicket } from './token';

const STYLE = `
  body { font: 16px/1.6 system-ui, sans-serif; margin: 0; background: #fbfaf7; color: #1c1c1c; }
  main { max-width: 560px; margin: 12vh auto; padding: 0 24px; }
  h1 { font-size: 1.7rem; font-weight: 600; margin: 0 0 12px; }
  p { color: #4a4a4a; }
  .big { font-size: 3rem; font-weight: 200; color: #b23a1e; line-height: 1; margin: 24px 0 4px; }
  .bar { height: 8px; background: #e2ddd4; border-radius: 4px; overflow: hidden; margin: 20px 0; }
  .bar div { height: 100%; background: #b23a1e; width: 0; transition: width .6s; }
  .meta { font-size: 13px; color: #7a7570; margin-top: 28px; }
  code { background: #efeae1; padding: 1px 5px; border-radius: 3px; font-size: 13px; }
  .ok { color: #2c6e49; }
`;

export function queuePage(ticket: QueueTicket | null, threshold: number): string {
  const ahead = ticket ? Math.max(0, ticket.number - threshold) : null;

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>You are in the queue</title><style>${STYLE}</style>
</head><body><main>
  <h1>You are in the queue</h1>
  <p>Tickets are being sold. Keep this page open &mdash; you will be let in automatically.</p>

  <div class="big" id="ahead">${ahead ?? '&mdash;'}</div>
  <p>places ahead of you</p>

  <div class="bar"><div id="bar"></div></div>

  <p class="meta">
    Your number: <code id="num">${ticket?.number ?? '?'}</code><br>
    Now admitting up to: <code id="thr">${threshold}</code><br>
    Served by: <code id="colo">&mdash;</code>
  </p>
</main>
<script>
  // A tiny poll. Nothing here touches the origin: the answer comes
  // from the same data centre that served this page.
  const total = 1000000;

  async function tick() {
    try {
      const r = await fetch('/api/queue-status', { cache: 'no-store' });
      const s = await r.json();

      if (s.admitted) { location.reload(); return; }

      document.getElementById('ahead').textContent = s.ahead ?? '-';
      document.getElementById('num').textContent = s.number ?? '?';
      document.getElementById('thr').textContent = s.threshold;
      document.getElementById('colo').textContent = s.colo;

      const done = s.number ? Math.min(100, (s.threshold / s.number) * 100) : 0;
      document.getElementById('bar').style.width = done + '%';
    } catch (e) {
      // A failed poll is not an error worth showing. Try again later.
    }
    // Random spacing so five million browsers do not all poll together.
    setTimeout(tick, 4000 + Math.random() * 4000);
  }

  tick();
</script>
</body></html>`;
}

export function shopPage(colo: string): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Choose your seat</title><style>${STYLE}</style>
</head><body><main>
  <h1 class="ok">You are in</h1>
  <p>This is where the seat map would load. You are holding a signed entry pass,
  so requests from this browser are allowed to reach the real API.</p>
  <p class="meta">
    Served by: <code>${colo}</code><br>
    Pass valid for 15 minutes.
  </p>
</main></body></html>`;
}
