import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../src/server.js';

function startTestServer(opts = {}) {
  return new Promise((resolve) => {
    const { server, manager } = createAppServer({ port: 0, ...opts });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        manager,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

async function openSseStream(url) {
  const controller = new AbortController();
  const res = await fetch(url, {
    headers: { Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events = [];
  const waiters = [];

  function dispatch(eventObj) {
    events.push(eventObj);
    while (waiters.length > 0) {
      const idx = waiters.findIndex((w) => w.predicate(eventObj));
      if (idx === -1) break;
      const [w] = waiters.splice(idx, 1);
      w.resolve(eventObj);
    }
  }

  (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const chunk = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (!chunk || chunk.startsWith(':')) continue;
          let eventName = 'message';
          let dataStr = '';
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            if (line.startsWith('data:')) dataStr += line.slice(5).trim();
          }
          if (dataStr) {
            dispatch({ event: eventName, data: JSON.parse(dataStr) });
          }
        }
      }
    } catch {
      // Closed via AbortController
    }
  })();

  function waitFor(predicate, timeoutMs = 4000) {
    const existing = events.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for SSE event'));
      }, timeoutMs);
      waiters.push({
        predicate,
        resolve: (ev) => {
          clearTimeout(timer);
          resolve(ev);
        },
      });
    });
  }

  function close() {
    controller.abort();
  }

  return { waitFor, close, events };
}

test('HTTP + SSE end-to-end: health, lobbies, create/join, deal, 7-card hands over SSE', async (t) => {
  const { server, baseUrl } = await startTestServer();
  t.after(() => server.close());

  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  const healthJson = await health.json();
  assert.equal(healthJson.ok, true);

  // Ada creates room
  const createRes = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Ada' }),
  });
  assert.equal(createRes.status, 201);
  const ada = await createRes.json();
  assert.match(ada.roomCode, /^[A-F0-9]{6}$/);

  const adaStream = await openSseStream(
    `${baseUrl}/api/rooms/${ada.roomCode}/events?token=${encodeURIComponent(ada.token)}`
  );
  t.after(() => adaStream.close());

  await adaStream.waitFor((e) => e.event === 'state' && e.data.players[0].connected === true);

  // Lobby appears in /api/lobbies
  const lobbiesRes = await fetch(`${baseUrl}/api/lobbies`);
  const lobbiesJson = await lobbiesRes.json();
  assert.equal(lobbiesJson.lobbies.length, 1);
  assert.equal(lobbiesJson.lobbies[0].code, ada.roomCode);
  assert.equal(lobbiesJson.lobbies[0].hostName, 'Ada');

  // Bea joins
  const joinRes = await fetch(`${baseUrl}/api/rooms/${ada.roomCode}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Bea' }),
  });
  assert.equal(joinRes.status, 200);
  const bea = await joinRes.json();

  const beaStream = await openSseStream(
    `${baseUrl}/api/rooms/${ada.roomCode}/events?token=${encodeURIComponent(bea.token)}`
  );
  t.after(() => beaStream.close());

  await Promise.all([
    adaStream.waitFor((e) => e.event === 'state' && e.data.players.length === 2 && e.data.players.every((p) => p.connected)),
    beaStream.waitFor((e) => e.event === 'state' && e.data.players.length === 2 && e.data.players.every((p) => p.connected)),
  ]);

  // Host deals
  const dealRes = await fetch(`${baseUrl}/api/rooms/${ada.roomCode}/deal`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ada.token}` },
  });
  assert.equal(dealRes.status, 200);

  const [adaDealt, beaDealt] = await Promise.all([
    adaStream.waitFor((e) => e.event === 'state' && e.data.phase === 'playing'),
    beaStream.waitFor((e) => e.event === 'state' && e.data.phase === 'playing'),
  ]);

  assert.equal(adaDealt.data.you.hand.length, 7);
  assert.equal(beaDealt.data.you.hand.length, 7);
  assert.notDeepEqual(
    adaDealt.data.you.hand.map((c) => c.id),
    beaDealt.data.you.hand.map((c) => c.id)
  );

  // Room hidden from lobbies while playing
  const lobbiesPlaying = await (await fetch(`${baseUrl}/api/lobbies`)).json();
  assert.equal(lobbiesPlaying.lobbies.length, 0);
});

test('CORS allows configured origins and RENDER_EXTERNAL_URL, blocks others, enforces body size & rate limits', async (t) => {
  const { server, baseUrl } = await startTestServer({
    env: {
      ALLOWED_ORIGINS: 'https://allowed.example.com',
      RENDER_EXTERNAL_URL: 'https://runo-neon.onrender.com/',
    },
    rateLimitMax: 5,
  });
  t.after(() => server.close());

  // Allowed origin works
  const okCors = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://allowed.example.com' },
  });
  assert.equal(okCors.status, 200);
  assert.equal(okCors.headers.get('access-control-allow-origin'), 'https://allowed.example.com');

  // RENDER_EXTERNAL_URL works
  const renderCors = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://runo-neon.onrender.com' },
  });
  assert.equal(renderCors.status, 200);
  assert.equal(renderCors.headers.get('access-control-allow-origin'), 'https://runo-neon.onrender.com');

  // Disallowed foreign origin rejected
  const badCors = await fetch(`${baseUrl}/api/lobbies`, {
    headers: { Origin: 'https://evil.example.net' },
  });
  assert.equal(badCors.status, 403);

  // Oversized body rejected with 413
  const bigBody = JSON.stringify({ name: 'A'.repeat(10_000) });
  const tooBig = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: bigBody,
  });
  assert.equal(tooBig.status, 413);

  // Rate limit triggers 429 after max requests
  let got429 = false;
  for (let i = 0; i < 8; i++) {
    const r = await fetch(`${baseUrl}/api/lobbies`);
    if (r.status === 429) {
      got429 = true;
      break;
    }
  }
  assert.equal(got429, true, 'rate limiter should return 429');
});
