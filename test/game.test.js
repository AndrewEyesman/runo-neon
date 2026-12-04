import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLORS,
  createDeck,
  isNumberCard,
  RoomManager,
  ROOM_EXPIRE_MS,
} from '../src/game.js';

function setupConnectedRoom(names, opts = {}) {
  const manager = new RoomManager(opts);
  const { room, player: host } = manager.createRoom(names[0]);
  manager.setPlayerConnected(room.code, host.token, true);
  const players = [host];
  for (let i = 1; i < names.length; i++) {
    const joined = manager.joinRoom(room.code, names[i]);
    manager.setPlayerConnected(room.code, joined.player.token, true);
    players.push(joined.player);
  }
  return { manager, room, players };
}

test('deck composition has 108 exact Runo cards', () => {
  const deck = createDeck();
  assert.equal(deck.length, 108);

  const ids = new Set(deck.map((c) => c.id));
  assert.equal(ids.size, 108, 'every card has a unique id');

  for (const color of COLORS) {
    const colorCards = deck.filter((c) => c.color === color);
    assert.equal(colorCards.length, 25, `${color} should have 25 cards`);
    assert.equal(colorCards.filter((c) => c.value === '0').length, 1);
    for (let n = 1; n <= 9; n++) {
      assert.equal(colorCards.filter((c) => c.value === String(n)).length, 2);
    }
    assert.equal(colorCards.filter((c) => c.value === 'skip').length, 2);
    assert.equal(colorCards.filter((c) => c.value === 'reverse').length, 2);
    assert.equal(colorCards.filter((c) => c.value === 'draw2').length, 2);
  }

  assert.equal(deck.filter((c) => c.value === 'wild' && c.color === 'wild').length, 4);
  assert.equal(deck.filter((c) => c.value === 'wild4' && c.color === 'wild').length, 4);
});

test('deal gives 7 cards each and chooses first number card as starting discard', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea']);

  // Construct deterministic deck where top remaining cards after 14 dealt are action/wild cards
  // Remember deck.pop() deals from end of array, and starting discard scans from end of remaining deck.
  const deck = createDeck();
  // Put a known number card below several action/wild cards at the "top" of remaining pile
  const rest = deck.filter(
    (c) => !['wild-1', 'wild4-1', 'red-skip-1', 'blue-reverse-1', 'green-draw2-1', 'yellow-7-1'].includes(c.id)
  );
  // Bottom 14 cards to be popped first are at the very end of the array
  const dealt14 = rest.splice(rest.length - 14, 14);
  const customDeck = [
    ...rest,
    { id: 'yellow-7-1', color: 'yellow', value: '7' },
    { id: 'green-draw2-1', color: 'green', value: 'draw2' },
    { id: 'blue-reverse-1', color: 'blue', value: 'reverse' },
    { id: 'red-skip-1', color: 'red', value: 'skip' },
    { id: 'wild4-1', color: 'wild', value: 'wild4' },
    { id: 'wild-1', color: 'wild', value: 'wild' },
    ...dealt14,
  ];

  manager.deal(room.code, players[0].token, {
    deckOverride: customDeck,
    firstPlayerIndexOverride: 1,
  });

  assert.equal(room.phase, 'playing');
  assert.equal(players[0].hand.length, 7);
  assert.equal(players[1].hand.length, 7);
  assert.equal(room.discardPile.length, 1);
  assert.equal(room.discardPile[0].id, 'yellow-7-1');
  assert.equal(isNumberCard(room.discardPile[0]), true);
  assert.equal(room.activeColor, 'yellow');
  assert.equal(room.drawPile.length, 108 - 14 - 1);
  assert.equal(room.direction, 1);
  assert.equal(room.turnIndex, 1);
});

test('dealing requires host, at least 2 players, and all players connected', () => {
  const manager = new RoomManager();
  const { room, player: ada } = manager.createRoom('Ada');
  manager.setPlayerConnected(room.code, ada.token, true);

  assert.throws(() => manager.deal(room.code, ada.token), /at least 2 players/i);

  const { player: bea } = manager.joinRoom(room.code, 'Bea');
  // Bea not connected yet
  assert.throws(() => manager.deal(room.code, ada.token), /connected/i);

  manager.setPlayerConnected(room.code, bea.token, true);
  // Non-host cannot deal
  assert.throws(() => manager.deal(room.code, bea.token), /only the host/i);

  manager.deal(room.code, ada.token);
  assert.equal(room.phase, 'playing');
});

test('turn enforcement rejects out-of-turn play, draw, and RUNO calls', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea']);
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  // Bea tries to act on Ada's turn
  assert.throws(() => manager.drawCard(room.code, players[1].token), /not your turn/i);
  assert.throws(
    () => manager.playCard(room.code, players[1].token, players[1].hand[0].id),
    /not your turn/i
  );
  players[1].hand = [{ id: 'red-1-1', color: 'red', value: '1' }];
  assert.throws(() => manager.callRuno(room.code, players[1].token), /not your turn/i);
});

test('legal-move matching: active color, value/symbol, and Wild / Wild +4 always legal even when holding active color', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea']);
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  room.discardPile = [{ id: 'red-7-1', color: 'red', value: '7' }];
  room.activeColor = 'red';
  players[0].hand = [
    { id: 'blue-3-1', color: 'blue', value: '3' }, // illegal
    { id: 'blue-7-1', color: 'blue', value: '7' }, // matches value
    { id: 'red-2-1', color: 'red', value: '2' }, // matches active color
    { id: 'wild4-1', color: 'wild', value: 'wild4' }, // legal even though holding red
    { id: 'wild-1', color: 'wild', value: 'wild' }, // legal
  ];
  players[1].hand = [
    { id: 'green-draw2-1', color: 'green', value: 'draw2' },
    { id: 'yellow-9-1', color: 'yellow', value: '9' },
  ];

  // Illegal card rejected
  assert.throws(() => manager.playCard(room.code, players[0].token, 'blue-3-1'), /cannot be played/i);

  // Wild without color rejected
  assert.throws(() => manager.playCard(room.code, players[0].token, 'wild4-1'), /choose a valid color/i);

  // Wild +4 IS legal even while Ada holds red-2-1!
  manager.playCard(room.code, players[0].token, 'wild4-1', 'green');
  assert.equal(room.activeColor, 'green');
  assert.equal(players[1].hand.length, 6); // Bea drew 4
  assert.equal(room.turnIndex, 0); // 2-player: Ada goes again

  // Value match test: put green draw2 on top, yellow draw2 matches symbol
  room.discardPile.push({ id: 'green-draw2-2', color: 'green', value: 'draw2' });
  room.activeColor = 'green';
  players[0].hand.push({ id: 'yellow-draw2-1', color: 'yellow', value: 'draw2' });
  manager.playCard(room.code, players[0].token, 'yellow-draw2-1');
  assert.equal(room.activeColor, 'yellow');
  assert.equal(room.discardPile[room.discardPile.length - 1].id, 'yellow-draw2-1');
});

test('drawing a card always ends turn even if drawn card is playable, and drawing is allowed when holding playable cards', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea']);
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  room.discardPile = [{ id: 'red-5-1', color: 'red', value: '5' }];
  room.activeColor = 'red';
  players[0].hand = [{ id: 'red-9-1', color: 'red', value: '9' }, { id: 'red-8-1', color: 'red', value: '8' }];
  room.drawPile.push({ id: 'red-1-1', color: 'red', value: '1' }); // playable card on top of draw pile

  const { drawn } = manager.drawCard(room.code, players[0].token);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].id, 'red-1-1');
  assert.equal(players[0].hand.length, 3);
  assert.equal(room.turnIndex, 1, 'turn must end immediately even though drawn card is playable');
});

test('RUNO call timing, idempotency, clearing on draw, and forgot-to-call penalty', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea']);
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  room.discardPile = [{ id: 'red-5-1', color: 'red', value: '5' }];
  room.activeColor = 'red';

  // Cannot call RUNO with 2 cards
  players[0].hand = [
    { id: 'red-1-1', color: 'red', value: '1' },
    { id: 'red-2-1', color: 'red', value: '2' },
  ];
  assert.throws(() => manager.callRuno(room.code, players[0].token), /exactly 1 card/i);

  // Play down to 1 card -> still Bea's turn next
  manager.playCard(room.code, players[0].token, 'red-1-1');
  assert.equal(players[0].hand.length, 1);
  assert.equal(room.turnIndex, 1);

  // Ada cannot call RUNO on Bea's turn
  assert.throws(() => manager.callRuno(room.code, players[0].token), /not your turn/i);

  // Bea draws to pass turn back to Ada
  manager.drawCard(room.code, players[1].token);
  assert.equal(room.turnIndex, 0);

  // Ada tries to play last card WITHOUT calling RUNO -> 2-card penalty, card stays in hand, turn ends
  const pen = manager.playCard(room.code, players[0].token, 'red-2-1');
  assert.equal(pen.penalty, true);
  assert.equal(pen.drawnCount, 2);
  assert.equal(players[0].hand.length, 3);
  assert.ok(players[0].hand.some((c) => c.id === 'red-2-1'), 'attempted card remains in hand');
  assert.equal(room.discardPile[room.discardPile.length - 1].id, 'red-1-1', 'card was not discarded');
  assert.equal(room.turnIndex, 1, 'turn ended after penalty');

  // Set Ada back to 1 card on Ada's turn to test calling RUNO then drawing
  manager.drawCard(room.code, players[1].token);
  assert.equal(room.turnIndex, 0);
  players[0].hand = [{ id: 'red-2-1', color: 'red', value: '2' }];

  const call1 = manager.callRuno(room.code, players[0].token);
  assert.equal(call1.alreadyCalled, false);
  assert.equal(players[0].calledRuno, true);
  assert.equal(room.turnIndex, 0, 'calling RUNO does not end turn');

  // Calling again does nothing
  const call2 = manager.callRuno(room.code, players[0].token);
  assert.equal(call2.alreadyCalled, true);

  // Drawing clears RUNO call and ends turn
  manager.drawCard(room.code, players[0].token);
  assert.equal(players[0].calledRuno, false);
  assert.equal(players[0].hand.length, 2);
  assert.equal(room.turnIndex, 1);
});

test('Reverse and Skip in 2-player game give the same player another turn', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea']);
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  room.discardPile = [{ id: 'blue-4-1', color: 'blue', value: '4' }];
  room.activeColor = 'blue';
  players[0].hand = [
    { id: 'blue-reverse-1', color: 'blue', value: 'reverse' },
    { id: 'blue-skip-1', color: 'blue', value: 'skip' },
    { id: 'blue-draw2-1', color: 'blue', value: 'draw2' },
    { id: 'wild4-1', color: 'wild', value: 'wild4' },
    { id: 'blue-9-1', color: 'blue', value: '9' },
  ];

  manager.playCard(room.code, players[0].token, 'blue-reverse-1');
  assert.equal(room.direction, -1);
  assert.equal(room.turnIndex, 0, '2p Reverse acts as Skip');

  manager.playCard(room.code, players[0].token, 'blue-skip-1');
  assert.equal(room.turnIndex, 0, '2p Skip gives same player another turn');

  const beaCountBefore = players[1].hand.length;
  manager.playCard(room.code, players[0].token, 'blue-draw2-1');
  assert.equal(players[1].hand.length, beaCountBefore + 2);
  assert.equal(room.turnIndex, 0, '2p +2 gives same player another turn');

  manager.playCard(room.code, players[0].token, 'wild4-1', 'green');
  assert.equal(players[1].hand.length, beaCountBefore + 6);
  assert.equal(room.turnIndex, 0, '2p Wild +4 gives same player another turn');
});

test('Reverse, Skip, +2 and +4 in 3-player game target next player in direction and skip them', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea', 'Cal']);
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  room.discardPile = [{ id: 'green-3-1', color: 'green', value: '3' }];
  room.activeColor = 'green';

  // Ada (0) plays Reverse -> direction becomes -1, turn goes to Cal (2)
  players[0].hand = [
    { id: 'green-reverse-1', color: 'green', value: 'reverse' },
    { id: 'green-1-1', color: 'green', value: '1' },
  ];
  manager.playCard(room.code, players[0].token, 'green-reverse-1');
  assert.equal(room.direction, -1);
  assert.equal(room.turnIndex, 2);

  // Cal (2) plays Skip (direction -1) -> Bea (1) is skipped, turn goes to Ada (0)
  players[2].hand = [
    { id: 'green-skip-1', color: 'green', value: 'skip' },
    { id: 'green-2-1', color: 'green', value: '2' },
  ];
  manager.playCard(room.code, players[2].token, 'green-skip-1');
  assert.equal(room.turnIndex, 0);

  // Ada (0) plays +2 (direction -1) -> Cal (2) draws 2 and is skipped, turn goes to Bea (1)
  const calBefore = players[2].hand.length;
  players[0].hand = [
    { id: 'green-draw2-1', color: 'green', value: 'draw2' },
    { id: 'green-8-1', color: 'green', value: '8' },
  ];
  manager.playCard(room.code, players[0].token, 'green-draw2-1');
  assert.equal(players[2].hand.length, calBefore + 2);
  assert.equal(room.turnIndex, 1);

  // Bea (1) plays Wild +4 (direction -1) -> Ada (0) draws 4 and is skipped, turn goes to Cal (2)
  const adaBefore = players[0].hand.length;
  players[1].hand = [
    { id: 'wild4-2', color: 'wild', value: 'wild4' },
    { id: 'red-4-1', color: 'red', value: '4' },
  ];
  manager.playCard(room.code, players[1].token, 'wild4-2', 'red');
  assert.equal(players[0].hand.length, adaBefore + 4);
  assert.equal(room.activeColor, 'red');
  assert.equal(room.turnIndex, 2);
});

test('final action card still applies before round ends, and rematch keeps win counts', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea', 'Cal']);
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  room.discardPile = [{ id: 'red-5-1', color: 'red', value: '5' }];
  room.activeColor = 'red';
  players[0].hand = [{ id: 'red-draw2-1', color: 'red', value: 'draw2' }];
  players[1].hand = [
    { id: 'blue-1-1', color: 'blue', value: '1' },
    { id: 'blue-2-1', color: 'blue', value: '2' },
  ];
  players[2].hand = [
    { id: 'yellow-1-1', color: 'yellow', value: '1' },
    { id: 'yellow-2-1', color: 'yellow', value: '2' },
    { id: 'yellow-3-1', color: 'yellow', value: '3' },
  ];

  // Ada calls RUNO and wins with +2
  manager.callRuno(room.code, players[0].token);
  const res = manager.playCard(room.code, players[0].token, 'red-draw2-1');

  assert.equal(res.winnerId, players[0].id);
  assert.equal(room.phase, 'finished');
  assert.equal(players[0].wins, 1);
  assert.equal(players[1].hand.length, 4, 'Bea still drew 2 from Ada final +2');

  // Standings: Ada (0 cards, winner), Cal (3 cards), Bea (4 cards after +2)
  assert.deepEqual(
    room.standings.map((s) => ({ name: s.name, cardsLeft: s.cardsLeft, isWinner: s.isWinner })),
    [
      { name: 'Ada', cardsLeft: 0, isWinner: true },
      { name: 'Cal', cardsLeft: 3, isWinner: false },
      { name: 'Bea', cardsLeft: 4, isWinner: false },
    ]
  );

  // Rematch preserves win counts
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 2 });
  assert.equal(room.phase, 'playing');
  assert.equal(players[0].wins, 1);
  assert.equal(players[1].wins, 0);
  assert.equal(players[0].hand.length, 7);
  assert.equal(players[1].hand.length, 7);
  assert.equal(players[2].hand.length, 7);
});

test('reshuffling discard pile keeps top card and handles empty pile gracefully', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea']);
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  room.drawPile = [];
  room.discardPile = [
    { id: 'red-1-1', color: 'red', value: '1' },
    { id: 'blue-2-1', color: 'blue', value: '2' },
    { id: 'green-9-1', color: 'green', value: '9' }, // top card must stay
  ];
  room.activeColor = 'green';
  players[0].hand = [{ id: 'yellow-3-1', color: 'yellow', value: '3' }];

  const firstDraw = manager.drawCard(room.code, players[0].token);
  assert.equal(firstDraw.drawn.length, 1);
  assert.equal(room.discardPile.length, 1);
  assert.equal(room.discardPile[0].id, 'green-9-1', 'top discard card preserved');
  assert.equal(room.drawPile.length, 1);
  assert.notEqual(firstDraw.drawn[0].id, 'green-9-1');

  // Exhaust remaining card
  manager.drawCard(room.code, players[1].token);
  assert.equal(room.drawPile.length, 0);
  assert.equal(room.discardPile.length, 1);

  // Now draw with nothing left anywhere -> gives 0 cards, turn still ends
  const beforeLen = players[0].hand.length;
  const emptyDraw = manager.drawCard(room.code, players[0].token);
  assert.equal(emptyDraw.drawn.length, 0);
  assert.equal(players[0].hand.length, beforeLen);
  assert.equal(room.turnIndex, 1, 'turn still ends when nothing can be drawn');
});

test('snapshots hide other players hands, tokens, and draw pile order', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea']);
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  const snap = manager.getSnapshot(room, players[0].id);
  const rawJson = JSON.stringify(snap);

  assert.equal(snap.you.hand.length, 7);
  assert.equal(snap.drawCount, room.drawPile.length);
  assert.equal(snap.drawPile, undefined);

  // Neither Bea's token nor Bea's card IDs should appear anywhere in Ada's snapshot
  assert.ok(!rawJson.includes(players[1].token), 'other player token must not leak');
  for (const card of players[1].hand) {
    assert.ok(!rawJson.includes(card.id), `opponent card ${card.id} must not leak`);
  }
  for (const card of room.drawPile) {
    assert.ok(!rawJson.includes(card.id), `draw pile card ${card.id} must not leak`);
  }
});

test('leaving mid-round cancels round, transfers host, deletes empty room, and expires disconnected rooms after 2 hours', () => {
  let fakeNow = 1_000_000;
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea', 'Cal'], {
    now: () => fakeNow,
  });
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });

  // Host Ada leaves mid-round -> round cancelled, Bea becomes host
  const leaveRes = manager.leaveRoom(room.code, players[0].token);
  assert.equal(leaveRes.roundCancelled, true);
  assert.equal(room.phase, 'lobby');
  assert.equal(room.hostId, players[1].id);
  assert.equal(players[1].hand.length, 0);

  // Disconnect remaining players and advance clock 2 hours
  manager.setPlayerConnected(room.code, players[1].token, false);
  manager.setPlayerConnected(room.code, players[2].token, false);
  assert.equal(manager.listActiveLobbies().length, 0, 'room with 0 connected hidden from lobbies');

  fakeNow += ROOM_EXPIRE_MS - 1;
  assert.deepEqual(manager.sweepExpiredRooms(), []);
  fakeNow += 1;
  assert.deepEqual(manager.sweepExpiredRooms(), [room.code]);
  assert.equal(manager.rooms.size, 0);
});

test('chat keeps last 50 messages, joining finished room is allowed, and host can remove players', () => {
  const { manager, room, players } = setupConnectedRoom(['Ada', 'Bea']);

  // Chat limit & trimming
  assert.throws(() => manager.sendChat(room.code, players[0].token, '   '), /empty/i);
  assert.throws(() => manager.sendChat(room.code, players[0].token, 'x'.repeat(241)), /240/);
  for (let i = 1; i <= 55; i++) {
    manager.sendChat(room.code, players[0].token, `msg ${i}`);
  }
  assert.equal(room.chat.length, 50);
  assert.equal(room.chat[0].text, 'msg 6');
  assert.equal(room.chat[49].text, 'msg 55');

  // Play a quick round to finished state
  manager.deal(room.code, players[0].token, { firstPlayerIndexOverride: 0 });
  room.discardPile = [{ id: 'red-1-1', color: 'red', value: '1' }];
  room.activeColor = 'red';
  players[0].hand = [{ id: 'red-2-1', color: 'red', value: '2' }];
  manager.callRuno(room.code, players[0].token);
  manager.playCard(room.code, players[0].token, 'red-2-1');
  assert.equal(room.phase, 'finished');

  // Cal can join a finished room
  const { player: cal } = manager.joinRoom(room.code, 'Cal');
  manager.setPlayerConnected(room.code, cal.token, true);
  assert.equal(room.players.length, 3);
  assert.equal(manager.listActiveLobbies().length, 1);

  // Non-host cannot remove; host can remove Cal
  assert.throws(() => manager.removePlayer(room.code, players[1].token, cal.id), /only the host/i);
  manager.removePlayer(room.code, players[0].token, cal.id);
  assert.equal(room.players.length, 2);
});

