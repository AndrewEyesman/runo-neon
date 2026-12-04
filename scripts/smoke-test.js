#!/usr/bin/env node
import assert from 'node:assert/strict';

const baseUrl = (process.argv[2] || '').replace(/\/$/, '');
if (!baseUrl) {
  console.error('Usage: node scripts/smoke-test.js <public-url>');
  process.exit(1);
}

async function openSse(url) {
  const controller = new AbortController();
  const res = await fetch(url, {
    headers: { Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  assert.equal(res.status, 200, `Expected 200 from SSE stream, got ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events = [];
  const waiters = [];

  function dispatch(ev) {
    events.push(ev);
    while (waiters.length > 0) {
      const idx = waiters.findIndex((w) => w.predicate(ev));
      if (idx === -1) break;
      const [w] = waiters.splice(idx, 1);
      w.resolve(ev);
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
          if (dataStr) dispatch({ event: eventName, data: JSON.parse(dataStr) });
        }
      }
    } catch {
      // Closed
    }
  })();

  function waitFor(predicate, timeoutMs = 15000) {
    const found = events.find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for SSE event')), timeoutMs);
      waiters.push({
        predicate,
        resolve: (ev) => {
          clearTimeout(timer);
          resolve(ev);
        },
      });
    });
  }

  return { waitFor, close: () => controller.abort() };
}

async function run() {
  console.log(`Running smoke test against ${baseUrl}...`);

  // 1. Home page loads
  const homeRes = await fetch(`${baseUrl}/`);
  assert.equal(homeRes.status, 200, 'Home page should return 200');
  const html = await homeRes.text();
  assert.ok(html.includes('RUNO'), 'Home page HTML should include RUNO');
  console.log('✓ Home page loaded');

  // 2. Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200, '/api/health should return 200');
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  console.log('✓ /api/health returned 200 OK');

  // 3. Player 1 creates room
  const createRes = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'SmokeAda' }),
  });
  assert.equal(createRes.status, 201, 'Create room should return 201');
  const p1 = await createRes.json();
  assert.match(p1.roomCode, /^[A-F0-9]{6}$/);
  console.log(`✓ Created room ${p1.roomCode}`);

  // 4. Player 2 joins room
  const joinRes = await fetch(`${baseUrl}/api/rooms/${p1.roomCode}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'SmokeBea' }),
  });
  assert.equal(joinRes.status, 200, 'Join room should return 200');
  const p2 = await joinRes.json();
  console.log('✓ Second player joined room');

  // 5. Connect both SSE streams
  const s1 = await openSse(`${baseUrl}/api/rooms/${p1.roomCode}/events?token=${encodeURIComponent(p1.token)}`);
  const s2 = await openSse(`${baseUrl}/api/rooms/${p1.roomCode}/events?token=${encodeURIComponent(p2.token)}`);

  try {
    await Promise.all([
      s1.waitFor((e) => e.event === 'state' && e.data.players.length === 2 && e.data.players.every((p) => p.connected)),
      s2.waitFor((e) => e.event === 'state' && e.data.players.length === 2 && e.data.players.every((p) => p.connected)),
    ]);
    console.log('✓ Both players connected over live SSE stream');

    // 6. Host deals
    const dealRes = await fetch(`${baseUrl}/api/rooms/${p1.roomCode}/deal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${p1.token}` },
    });
    assert.equal(dealRes.status, 200, 'Deal should return 200');
    console.log('✓ Host dealt a new round');

    // 7. Verify both players receive 7-card hands over SSE
    const [ev1, ev2] = await Promise.all([
      s1.waitFor((e) => e.event === 'state' && e.data.phase === 'playing'),
      s2.waitFor((e) => e.event === 'state' && e.data.phase === 'playing'),
    ]);

    assert.equal(ev1.data.you.hand.length, 7, 'Player 1 should receive 7 cards');
    assert.equal(ev2.data.you.hand.length, 7, 'Player 2 should receive 7 cards');
    assert.ok(ev1.data.topDiscard, 'Starting discard should be present');
    console.log(`✓ Both players received 7-card hands over SSE (top discard: ${ev1.data.topDiscard.color} ${ev1.data.topDiscard.value})`);
  } finally {
    // Clean up room nicely
    await fetch(`${baseUrl}/api/rooms/${p1.roomCode}/leave`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${p1.token}` },
    }).catch(() => {});
    await fetch(`${baseUrl}/api/rooms/${p1.roomCode}/leave`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${p2.token}` },
    }).catch(() => {});
    s1.close();
    s2.close();
  }

  console.log('ALL SMOKE TESTS PASSED!');
}

run().catch((err) => {
  console.error('Smoke test failed:', err);
  process.exit(1);
});
