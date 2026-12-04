import crypto from 'node:crypto';

export const COLORS = ['red', 'yellow', 'green', 'blue'];
export const NUMBER_VALUES = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
export const ACTION_VALUES = ['skip', 'reverse', 'draw2'];
export const WILD_VALUES = ['wild', 'wild4'];

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
export const HAND_SIZE = 7;
export const MAX_NAME_LENGTH = 20;
export const MAX_CHAT_LENGTH = 240;
export const MAX_CHAT_MESSAGES = 50;
export const MAX_LOG_ENTRIES = 8;
export const ROOM_EXPIRE_MS = 2 * 60 * 60 * 1000;

export class GameError extends Error {
  constructor(message, status = 400, code = 'BAD_REQUEST') {
    super(message);
    this.name = 'GameError';
    this.status = status;
    this.code = code;
  }
}

export function isNumberCard(card) {
  return Boolean(card && card.color !== 'wild' && NUMBER_VALUES.includes(card.value));
}

export function isWildCard(card) {
  return Boolean(card && (card.value === 'wild' || card.value === 'wild4'));
}

export function isCardPlayable(card, topDiscard, activeColor) {
  if (!card) return false;
  if (isWildCard(card)) return true;
  if (activeColor && card.color === activeColor) return true;
  if (topDiscard && card.value === topDiscard.value) return true;
  return false;
}

export function createDeck() {
  const deck = [];
  for (const color of COLORS) {
    deck.push({ id: `${color}-0-1`, color, value: '0' });
    for (let n = 1; n <= 9; n++) {
      const val = String(n);
      deck.push({ id: `${color}-${val}-1`, color, value: val });
      deck.push({ id: `${color}-${val}-2`, color, value: val });
    }
    for (const action of ACTION_VALUES) {
      deck.push({ id: `${color}-${action}-1`, color, value: action });
      deck.push({ id: `${color}-${action}-2`, color, value: action });
    }
  }
  for (let i = 1; i <= 4; i++) {
    deck.push({ id: `wild-${i}`, color: 'wild', value: 'wild' });
    deck.push({ id: `wild4-${i}`, color: 'wild', value: 'wild4' });
  }
  return deck;
}

export function shuffle(cards, rng = Math.random) {
  const arr = cards.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function sanitizeName(raw) {
  if (typeof raw !== 'string') {
    throw new GameError('Name is required.', 400, 'INVALID_NAME');
  }
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (trimmed.length < 1 || trimmed.length > MAX_NAME_LENGTH) {
    throw new GameError(
      `Name must be between 1 and ${MAX_NAME_LENGTH} characters.`,
      400,
      'INVALID_NAME'
    );
  }
  return trimmed;
}

export function sanitizeRoomCode(raw) {
  if (typeof raw !== 'string') {
    throw new GameError('Room code is required.', 400, 'INVALID_CODE');
  }
  const code = raw.trim().toUpperCase();
  if (!/^[A-F0-9]{6}$/.test(code)) {
    throw new GameError('Room code must be 6 hex characters (0-9, A-F).', 400, 'INVALID_CODE');
  }
  return code;
}

export function sanitizeChatText(raw) {
  if (typeof raw !== 'string') {
    throw new GameError('Message cannot be empty.', 400, 'INVALID_CHAT');
  }
  const trimmed = raw.trim();
  if (trimmed.length < 1) {
    throw new GameError('Message cannot be empty.', 400, 'INVALID_CHAT');
  }
  if (trimmed.length > MAX_CHAT_LENGTH) {
    throw new GameError(
      `Message must be at most ${MAX_CHAT_LENGTH} characters.`,
      400,
      'INVALID_CHAT'
    );
  }
  return trimmed;
}

function formatCardName(card, chosenColor) {
  const valueMap = {
    skip: 'Skip',
    reverse: 'Reverse',
    draw2: '+2',
    wild: 'wild',
    wild4: 'wild +4',
  };
  const label = valueMap[card.value] ?? card.value;
  if (isWildCard(card)) {
    return chosenColor ? `${label} → ${chosenColor}` : label;
  }
  return `${card.color} ${label}`;
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

function nextIndex(index, direction, length, steps = 1) {
  return (((index + direction * steps) % length) + length) % length;
}

export class RoomManager {
  constructor({ rng = Math.random, now = () => Date.now() } = {}) {
    this.rooms = new Map();
    this.rng = rng;
    this.now = now;
    this._seq = 0;
  }

  _nextId(prefix) {
    this._seq += 1;
    return `${prefix}_${this._seq}_${randomHex(4)}`;
  }

  _generateRoomCode() {
    for (let attempt = 0; attempt < 50; attempt++) {
      const code = randomHex(3).toUpperCase();
      if (!this.rooms.has(code)) return code;
    }
    throw new GameError('Could not allocate a room code. Please try again.', 503, 'ROOM_ALLOC');
  }

  _pushLog(room, text, kind = 'info') {
    room.log.push({
      id: this._nextId('log'),
      text,
      kind,
      ts: this.now(),
    });
    if (room.log.length > MAX_LOG_ENTRIES) {
      room.log.splice(0, room.log.length - MAX_LOG_ENTRIES);
    }
  }

  _emitEvent(room, type, details = {}) {
    room.version += 1;
    room.lastEvent = {
      seq: room.version,
      type,
      ts: this.now(),
      ...details,
    };
  }

  _updateDisconnectTimer(room) {
    const anyConnected = room.players.some((p) => p.connected);
    if (anyConnected) {
      room.emptySince = null;
    } else if (room.emptySince === null) {
      room.emptySince = this.now();
    }
  }

  getRoom(code) {
    const clean = sanitizeRoomCode(code);
    const room = this.rooms.get(clean);
    if (!room) {
      throw new GameError('Room not found. It may have expired or been closed.', 404, 'ROOM_NOT_FOUND');
    }
    return room;
  }

  authenticate(code, token) {
    const room = this.getRoom(code);
    if (!token || typeof token !== 'string') {
      throw new GameError('Missing player session token.', 401, 'UNAUTHORIZED');
    }
    const player = room.players.find((p) => p.token === token);
    if (!player) {
      throw new GameError(
        'Your session is no longer valid for this room.',
        401,
        'SESSION_INVALID'
      );
    }
    return { room, player };
  }

  createRoom(rawName) {
    const name = sanitizeName(rawName);
    const code = this._generateRoomCode();
    const player = {
      id: this._nextId('p'),
      name,
      token: randomHex(24),
      wins: 0,
      hand: [],
      calledRuno: false,
      connected: false,
      joinedAt: this.now(),
    };
    const room = {
      code,
      createdAt: this.now(),
      hostId: player.id,
      phase: 'lobby',
      players: [player],
      drawPile: [],
      discardPile: [],
      activeColor: null,
      direction: 1,
      turnIndex: -1,
      winnerId: null,
      standings: [],
      chat: [],
      log: [],
      lastEvent: null,
      emptySince: this.now(),
      version: 0,
    };
    this._pushLog(room, `${player.name} created the room.`, 'system');
    this._emitEvent(room, 'room_created', { actorId: player.id });
    this.rooms.set(code, room);
    return { room, player };
  }

  joinRoom(rawCode, rawName) {
    const room = this.getRoom(rawCode);
    const name = sanitizeName(rawName);
    if (room.phase === 'playing') {
      throw new GameError('Cannot join a room while a round is in progress.', 409, 'ROUND_IN_PROGRESS');
    }
    if (room.players.length >= MAX_PLAYERS) {
      throw new GameError('This room is full (4/4 players).', 409, 'ROOM_FULL');
    }
    const player = {
      id: this._nextId('p'),
      name,
      token: randomHex(24),
      wins: 0,
      hand: [],
      calledRuno: false,
      connected: false,
      joinedAt: this.now(),
    };
    room.players.push(player);
    this._pushLog(room, `${player.name} joined.`, 'system');
    this._emitEvent(room, 'player_joined', { actorId: player.id });
    return { room, player };
  }

  setPlayerConnected(code, token, connected) {
    const { room, player } = this.authenticate(code, token);
    const changed = player.connected !== Boolean(connected);
    player.connected = Boolean(connected);
    this._updateDisconnectTimer(room);
    if (changed) {
      this._emitEvent(room, connected ? 'player_connected' : 'player_disconnected', {
        actorId: player.id,
      });
    }
    return { room, player, changed };
  }

  listActiveLobbies() {
    const lobbies = [];
    for (const room of this.rooms.values()) {
      if (room.phase === 'playing') continue;
      if (room.players.length >= MAX_PLAYERS) continue;
      const connectedCount = room.players.filter((p) => p.connected).length;
      if (connectedCount < 1) continue;
      const host = room.players.find((p) => p.id === room.hostId) || room.players[0];
      lobbies.push({
        code: room.code,
        hostName: host ? host.name : 'Unknown',
        playerCount: room.players.length,
        maxPlayers: MAX_PLAYERS,
        phase: room.phase,
        createdAt: room.createdAt,
      });
    }
    lobbies.sort((a, b) => b.createdAt - a.createdAt);
    return lobbies;
  }

  deal(code, token, { deckOverride = null, firstPlayerIndexOverride = null } = {}) {
    const { room, player } = this.authenticate(code, token);
    if (room.hostId !== player.id) {
      throw new GameError('Only the host can deal a new round.', 403, 'NOT_HOST');
    }
    if (room.phase === 'playing') {
      throw new GameError('A round is already in progress.', 409, 'ROUND_IN_PROGRESS');
    }
    if (room.players.length < MIN_PLAYERS) {
      throw new GameError('Need at least 2 players to deal.', 409, 'NOT_ENOUGH_PLAYERS');
    }
    const offline = room.players.filter((p) => !p.connected);
    if (offline.length > 0) {
      const names = offline.map((p) => p.name).join(', ');
      throw new GameError(
        `Everyone must be connected before dealing (offline: ${names}).`,
        409,
        'PLAYER_OFFLINE'
      );
    }

    const deck = deckOverride ? deckOverride.map((c) => ({ ...c })) : shuffle(createDeck(), this.rng);

    for (const p of room.players) {
      p.hand = [];
      p.calledRuno = false;
    }

    for (let c = 0; c < HAND_SIZE; c++) {
      for (const p of room.players) {
        const card = deck.pop();
        if (card) p.hand.push(card);
      }
    }

    // Starting discard: first number card (0-9) found from top of remaining pile
    let startIdx = -1;
    for (let i = deck.length - 1; i >= 0; i--) {
      if (isNumberCard(deck[i])) {
        startIdx = i;
        break;
      }
    }
    if (startIdx === -1) {
      throw new GameError('No number card available for starting discard.', 500, 'DECK_ERROR');
    }
    const [startingDiscard] = deck.splice(startIdx, 1);

    room.drawPile = deck;
    room.discardPile = [startingDiscard];
    room.activeColor = startingDiscard.color;
    room.direction = 1;
    room.turnIndex =
      typeof firstPlayerIndexOverride === 'number'
        ? ((firstPlayerIndexOverride % room.players.length) + room.players.length) %
          room.players.length
        : Math.floor(this.rng() * room.players.length);
    room.phase = 'playing';
    room.winnerId = null;
    room.standings = [];

    this._pushLog(room, `${player.name} dealt a new round.`, 'deal');
    this._emitEvent(room, 'deal', {
      actorId: player.id,
      turnPlayerId: room.players[room.turnIndex].id,
      startingCard: startingDiscard,
    });
    return room;
  }

  _drawCards(room, targetPlayer, count) {
    const drawn = [];
    for (let i = 0; i < count; i++) {
      if (room.drawPile.length === 0) {
        if (room.discardPile.length > 1) {
          const top = room.discardPile[room.discardPile.length - 1];
          const under = room.discardPile.slice(0, -1);
          room.discardPile = [top];
          room.drawPile = shuffle(under, this.rng);
        } else {
          break;
        }
      }
      const card = room.drawPile.pop();
      if (card) {
        drawn.push(card);
        targetPlayer.hand.push(card);
      }
    }
    if (drawn.length > 0) {
      targetPlayer.calledRuno = false;
    }
    return drawn;
  }

  _requireTurn(room, player) {
    if (room.phase !== 'playing') {
      throw new GameError('No round is currently in progress.', 409, 'NOT_PLAYING');
    }
    const current = room.players[room.turnIndex];
    if (!current || current.id !== player.id) {
      throw new GameError("It is not your turn.", 409, 'NOT_YOUR_TURN');
    }
  }

  callRuno(code, token) {
    const { room, player } = this.authenticate(code, token);
    this._requireTurn(room, player);

    if (player.hand.length !== 1) {
      throw new GameError(
        'You can only call RUNO! when you have exactly 1 card left on your turn.',
        409,
        'RUNO_WRONG_COUNT'
      );
    }

    if (player.calledRuno) {
      return { room, alreadyCalled: true };
    }

    player.calledRuno = true;
    this._pushLog(room, `${player.name} called RUNO!`, 'runo');
    this._emitEvent(room, 'runo', { actorId: player.id });
    return { room, alreadyCalled: false };
  }

  drawCard(code, token) {
    const { room, player } = this.authenticate(code, token);
    this._requireTurn(room, player);

    const drawn = this._drawCards(room, player, 1);
    room.turnIndex = nextIndex(room.turnIndex, room.direction, room.players.length, 1);

    if (drawn.length > 0) {
      this._pushLog(room, `${player.name} drew a card.`, 'draw');
    } else {
      this._pushLog(room, `${player.name} tried to draw, but no cards remain.`, 'draw');
    }
    this._emitEvent(room, 'draw', {
      actorId: player.id,
      drawnCount: drawn.length,
      turnPlayerId: room.players[room.turnIndex].id,
    });
    return { room, drawn };
  }

  playCard(code, token, cardId, chosenColor = null) {
    const { room, player } = this.authenticate(code, token);
    this._requireTurn(room, player);

    if (!cardId || typeof cardId !== 'string') {
      throw new GameError('Card ID is required.', 400, 'INVALID_CARD');
    }

    const cardIdx = player.hand.findIndex((c) => c.id === cardId);
    if (cardIdx === -1) {
      throw new GameError('That card is not in your hand.', 400, 'CARD_NOT_IN_HAND');
    }

    const card = player.hand[cardIdx];
    const topDiscard = room.discardPile[room.discardPile.length - 1];

    if (!isCardPlayable(card, topDiscard, room.activeColor)) {
      throw new GameError(
        'That card cannot be played on the current discard pile.',
        409,
        'ILLEGAL_CARD'
      );
    }

    let normalizedColor = null;
    if (isWildCard(card)) {
      if (typeof chosenColor !== 'string' || !COLORS.includes(chosenColor)) {
        throw new GameError(
          'You must choose a valid color (red, yellow, green, or blue) when playing a Wild.',
          400,
          'COLOR_REQUIRED'
        );
      }
      normalizedColor = chosenColor;
    }

    // House rule: playing your last card without having called RUNO triggers a 2-card penalty,
    // keeps the attempted card in your hand, and ends your turn.
    if (player.hand.length === 1 && !player.calledRuno) {
      const drawn = this._drawCards(room, player, 2);
      player.calledRuno = false;
      room.turnIndex = nextIndex(room.turnIndex, room.direction, room.players.length, 1);
      this._pushLog(room, `${player.name} forgot RUNO! Two-card penalty!`, 'penalty');
      this._emitEvent(room, 'penalty', {
        actorId: player.id,
        drawnCount: drawn.length,
        turnPlayerId: room.players[room.turnIndex].id,
      });
      return { room, penalty: true, drawnCount: drawn.length };
    }

    // Execute legal play
    player.hand.splice(cardIdx, 1);
    player.calledRuno = false;
    room.discardPile.push(card);
    room.activeColor = isWildCard(card) ? normalizedColor : card.color;

    const n = room.players.length;
    let targetPlayer = null;
    let targetDrew = 0;

    if (card.value === 'skip') {
      targetPlayer = room.players[nextIndex(room.turnIndex, room.direction, n, 1)];
      room.turnIndex = nextIndex(room.turnIndex, room.direction, n, 2);
    } else if (card.value === 'reverse') {
      room.direction *= -1;
      if (n === 2) {
        // In 2-player games, Reverse acts as Skip (same player goes again)
        targetPlayer = room.players[nextIndex(room.turnIndex, room.direction, n, 1)];
      } else {
        room.turnIndex = nextIndex(room.turnIndex, room.direction, n, 1);
      }
    } else if (card.value === 'draw2') {
      targetPlayer = room.players[nextIndex(room.turnIndex, room.direction, n, 1)];
      targetDrew = this._drawCards(room, targetPlayer, 2).length;
      room.turnIndex = nextIndex(room.turnIndex, room.direction, n, 2);
    } else if (card.value === 'wild4') {
      targetPlayer = room.players[nextIndex(room.turnIndex, room.direction, n, 1)];
      targetDrew = this._drawCards(room, targetPlayer, 4).length;
      room.turnIndex = nextIndex(room.turnIndex, room.direction, n, 2);
    } else {
      room.turnIndex = nextIndex(room.turnIndex, room.direction, n, 1);
    }

    this._pushLog(
      room,
      `${player.name} played ${formatCardName(card, normalizedColor)}.`,
      'play'
    );

    // Check win AFTER final action card effect has been applied
    if (player.hand.length === 0) {
      player.wins += 1;
      room.phase = 'finished';
      room.winnerId = player.id;
      room.turnIndex = -1;
      room.standings = this._buildStandings(room, player.id);
      this._pushLog(room, `${player.name} won the round!`, 'win');
      this._emitEvent(room, 'win', {
        actorId: player.id,
        winnerId: player.id,
        card,
        chosenColor: normalizedColor,
        targetId: targetPlayer ? targetPlayer.id : null,
        targetDrew,
      });
      return { room, penalty: false, winnerId: player.id };
    }

    this._emitEvent(room, 'play', {
      actorId: player.id,
      card,
      chosenColor: normalizedColor,
      targetId: targetPlayer ? targetPlayer.id : null,
      targetDrew,
      turnPlayerId: room.players[room.turnIndex].id,
    });
    return { room, penalty: false, winnerId: null };
  }

  _buildStandings(room, winnerId) {
    return room.players
      .map((p, seatIndex) => ({
        id: p.id,
        name: p.name,
        cardsLeft: p.hand.length,
        wins: p.wins,
        isWinner: p.id === winnerId,
        seatIndex,
      }))
      .sort((a, b) => {
        if (a.isWinner !== b.isWinner) return a.isWinner ? -1 : 1;
        if (a.cardsLeft !== b.cardsLeft) return a.cardsLeft - b.cardsLeft;
        return a.seatIndex - b.seatIndex;
      })
      .map(({ seatIndex, ...entry }) => entry);
  }

  sendChat(code, token, rawText) {
    const { room, player } = this.authenticate(code, token);
    const text = sanitizeChatText(rawText);
    const msg = {
      id: this._nextId('msg'),
      playerId: player.id,
      name: player.name,
      text,
      ts: this.now(),
    };
    room.chat.push(msg);
    if (room.chat.length > MAX_CHAT_MESSAGES) {
      room.chat.splice(0, room.chat.length - MAX_CHAT_MESSAGES);
    }
    this._emitEvent(room, 'chat', { actorId: player.id, messageId: msg.id });
    return { room, message: msg };
  }

  leaveRoom(code, token) {
    const { room, player } = this.authenticate(code, token);
    return this._removePlayerFromRoom(room, player, false);
  }

  removePlayer(code, token, targetPlayerId) {
    const { room, player } = this.authenticate(code, token);
    if (room.hostId !== player.id) {
      throw new GameError('Only the host can remove players.', 403, 'NOT_HOST');
    }
    if (!targetPlayerId || targetPlayerId === player.id) {
      throw new GameError('Choose another player to remove.', 400, 'INVALID_TARGET');
    }
    const target = room.players.find((p) => p.id === targetPlayerId);
    if (!target) {
      throw new GameError('Player not found in this room.', 404, 'PLAYER_NOT_FOUND');
    }
    return this._removePlayerFromRoom(room, target, true);
  }

  _removePlayerFromRoom(room, target, byHost) {
    const idx = room.players.findIndex((p) => p.id === target.id);
    if (idx === -1) {
      throw new GameError('Player not found in this room.', 404, 'PLAYER_NOT_FOUND');
    }
    const wasPlaying = room.phase === 'playing';
    room.players.splice(idx, 1);

    if (room.players.length === 0) {
      this.rooms.delete(room.code);
      return { room: null, deleted: true, removedPlayer: target, roundCancelled: wasPlaying };
    }

    if (room.hostId === target.id) {
      room.hostId = room.players[0].id;
    }

    this._pushLog(
      room,
      byHost ? `${target.name} was removed by the host.` : `${target.name} left.`,
      'system'
    );

    if (wasPlaying) {
      room.phase = 'lobby';
      room.drawPile = [];
      room.discardPile = [];
      room.activeColor = null;
      room.direction = 1;
      room.turnIndex = -1;
      room.winnerId = null;
      room.standings = [];
      for (const p of room.players) {
        p.hand = [];
        p.calledRuno = false;
      }
      this._pushLog(room, 'Round ended because a player left.', 'system');
    }

    this._updateDisconnectTimer(room);
    this._emitEvent(room, byHost ? 'player_removed' : 'player_left', {
      actorId: target.id,
      roundCancelled: wasPlaying,
    });

    return { room, deleted: false, removedPlayer: target, roundCancelled: wasPlaying };
  }

  sweepExpiredRooms() {
    const now = this.now();
    const expired = [];
    for (const [code, room] of this.rooms.entries()) {
      if (room.emptySince !== null && now - room.emptySince >= ROOM_EXPIRE_MS) {
        this.rooms.delete(code);
        expired.push(code);
      }
    }
    return expired;
  }

  getSnapshot(room, viewerPlayerId) {
    const viewer = room.players.find((p) => p.id === viewerPlayerId);
    if (!viewer) {
      throw new GameError('Player not found in room.', 401, 'SESSION_INVALID');
    }
    const topDiscard =
      room.discardPile.length > 0 ? room.discardPile[room.discardPile.length - 1] : null;
    const currentTurnPlayer =
      room.phase === 'playing' && room.turnIndex >= 0 ? room.players[room.turnIndex] : null;
    const isYourTurn = Boolean(currentTurnPlayer && currentTurnPlayer.id === viewer.id);
    const isHost = room.hostId === viewer.id;

    let dealBlockReason = null;
    if (room.players.length < MIN_PLAYERS) {
      dealBlockReason = 'Need at least 2 players to start a round.';
    } else {
      const offline = room.players.filter((p) => !p.connected);
      if (offline.length > 0) {
        dealBlockReason = `Waiting for offline player${offline.length > 1 ? 's' : ''}: ${offline
          .map((p) => p.name)
          .join(', ')}.`;
      }
    }

    const canDeal = isHost && room.phase !== 'playing' && dealBlockReason === null;

    // Update standings wins dynamically in case room stays on finished screen
    const standings = room.standings.map((entry) => {
      const live = room.players.find((p) => p.id === entry.id);
      return {
        ...entry,
        wins: live ? live.wins : entry.wins,
        connected: live ? live.connected : false,
        stillInRoom: Boolean(live),
      };
    });

    return {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      direction: room.direction,
      activeColor: room.activeColor,
      topDiscard,
      discardCount: room.discardPile.length,
      drawCount: room.drawPile.length,
      turnPlayerId: currentTurnPlayer ? currentTurnPlayer.id : null,
      winnerId: room.winnerId,
      standings,
      version: room.version,
      lastEvent: room.lastEvent,
      log: room.log.slice(),
      chat: room.chat.slice(),
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        wins: p.wins,
        cardCount: p.hand.length,
        calledRuno: p.calledRuno,
        connected: p.connected,
        isHost: p.id === room.hostId,
        isYou: p.id === viewer.id,
        isTurn: Boolean(currentTurnPlayer && currentTurnPlayer.id === p.id),
      })),
      you: {
        id: viewer.id,
        name: viewer.name,
        wins: viewer.wins,
        isHost,
        isTurn: isYourTurn,
        calledRuno: viewer.calledRuno,
        canCallRuno:
          room.phase === 'playing' &&
          isYourTurn &&
          viewer.hand.length === 1 &&
          !viewer.calledRuno,
        canDeal,
        dealBlockReason,
        hand: viewer.hand.map((card) => ({
          ...card,
          playable:
            room.phase === 'playing' &&
            isYourTurn &&
            isCardPlayable(card, topDiscard, room.activeColor),
        })),
      },
    };
  }
}
