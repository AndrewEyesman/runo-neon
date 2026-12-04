import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoomManager, GameError } from './game.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MAX_BODY_BYTES = 8 * 1024; // 8 KB cap for JSON API bodies
const HEARTBEAT_MS = 20_000;
const EXPIRE_SWEEP_MS = 60_000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

class RateLimiter {
  constructor({ windowMs = 60_000, max = 180 } = {}) {
    this.windowMs = windowMs;
    this.max = max;
    this.hits = new Map();
  }

  check(key, now = Date.now()) {
    let bucket = this.hits.get(key);
    if (!bucket || now - bucket.start >= this.windowMs) {
      bucket = { start: now, count: 0 };
      this.hits.set(key, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, this.max - bucket.count);
    const retryAfterSec = Math.max(1, Math.ceil((bucket.start + this.windowMs - now) / 1000));
    return {
      allowed: bucket.count <= this.max,
      remaining,
      retryAfterSec,
    };
  }

  prune(now = Date.now()) {
    for (const [key, bucket] of this.hits.entries()) {
      if (now - bucket.start >= this.windowMs) {
        this.hits.delete(key);
      }
    }
  }
}

function normalizeOrigin(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return null;
  }
}

function buildAllowedOrigins(port, env = process.env) {
  const allowed = new Set();
  if (env.ALLOWED_ORIGINS && env.ALLOWED_ORIGINS.trim()) {
    for (const part of env.ALLOWED_ORIGINS.split(',')) {
      const norm = normalizeOrigin(part);
      if (norm) allowed.add(norm);
    }
  } else {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
    if (port && String(port) !== '3000') {
      allowed.add(`http://localhost:${port}`);
      allowed.add(`http://127.0.0.1:${port}`);
    }
  }
  const renderOrigin = normalizeOrigin(env.RENDER_EXTERNAL_URL);
  if (renderOrigin) {
    allowed.add(renderOrigin);
  }
  return allowed;
}

function getRequestSelfOrigin(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (!host) return null;
  const rawProto = req.headers['x-forwarded-proto'];
  const proto = rawProto
    ? String(rawProto).split(',')[0].trim()
    : req.socket?.encrypted
      ? 'https'
      : 'http';
  return normalizeOrigin(`${proto}://${String(host).split(',')[0].trim()}`);
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        settled = true;
        reject(new GameError('Request body too large.', 413, 'PAYLOAD_TOO_LARGE'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new GameError('JSON body must be an object.', 400, 'INVALID_JSON'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new GameError('Invalid JSON payload.', 400, 'INVALID_JSON'));
      }
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(new GameError('Failed to read request body.', 400, 'READ_ERROR'));
    });
  });
}

function extractToken(req, url) {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const headerToken = req.headers['x-runo-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const queryToken = url.searchParams.get('token');
  if (queryToken && queryToken.trim()) {
    return queryToken.trim();
  }
  return null;
}

function sendJson(res, status, data, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function writeSse(res, eventName, payload) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
}

export function createAppServer({
  port = Number(process.env.PORT) || 3000,
  env = process.env,
  rng = Math.random,
  now = () => Date.now(),
  rateLimitMax = 240,
  createRoomRateLimitMax = 30,
  publicDir = PUBLIC_DIR,
} = {}) {
  const manager = new RoomManager({ rng, now });
  const allowedOrigins = buildAllowedOrigins(port, env);
  const apiLimiter = new RateLimiter({ windowMs: 60_000, max: rateLimitMax });
  const createLimiter = new RateLimiter({ windowMs: 60_000, max: createRoomRateLimitMax });
  const startedAt = now();

  // Map<roomCode, Map<playerId, Set<ServerResponse>>>
  const streams = new Map();

  function getPlayerStreams(code, playerId) {
    let roomMap = streams.get(code);
    if (!roomMap) {
      roomMap = new Map();
      streams.set(code, roomMap);
    }
    let set = roomMap.get(playerId);
    if (!set) {
      set = new Set();
      roomMap.set(playerId, set);
    }
    return set;
  }

  function broadcastRoomState(room) {
    if (!room) return;
    const roomMap = streams.get(room.code);
    if (!roomMap) return;
    for (const player of room.players) {
      const set = roomMap.get(player.id);
      if (!set || set.size === 0) continue;
      const snapshot = manager.getSnapshot(room, player.id);
      for (const res of set) {
        writeSse(res, 'state', snapshot);
      }
    }
  }

  function closePlayerStreams(code, playerId, eventName, payload) {
    const roomMap = streams.get(code);
    if (!roomMap) return;
    const set = roomMap.get(playerId);
    if (!set) return;
    for (const res of set) {
      writeSse(res, eventName, payload);
      res.end();
    }
    roomMap.delete(playerId);
    if (roomMap.size === 0) {
      streams.delete(code);
    }
  }

  function applyCors(req, res) {
    const rawOrigin = req.headers.origin;
    if (!rawOrigin) return { ok: true, headers: {} };

    const origin = normalizeOrigin(rawOrigin);
    const selfOrigin = getRequestSelfOrigin(req);
    const isAllowed = Boolean(origin && (allowedOrigins.has(origin) || origin === selfOrigin));

    if (!isAllowed) {
      return { ok: false, headers: {} };
    }

    const headers = {
      'Access-Control-Allow-Origin': rawOrigin,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Runo-Token',
      'Access-Control-Max-Age': '600',
    };
    return { ok: true, headers };
  }

  async function serveStatic(req, res, pathname) {
    let relPath = pathname === '/' ? '/index.html' : pathname;
    try {
      relPath = decodeURIComponent(relPath);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }

    const normalized = path.posix.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
    const filePath = path.resolve(publicDir, '.' + (normalized.startsWith('/') ? normalized : '/' + normalized));
    if (!filePath.startsWith(path.resolve(publicDir))) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const content = await fs.readFile(filePath);
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': ['.html', '.js', '.css'].includes(ext) ? 'no-cache' : 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
      } else {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal server error');
      }
    }
  }

  async function handleApi(req, res, url) {
    const cors = applyCors(req, res);
    if (!cors.ok) {
      sendJson(res, 403, { error: 'Origin not allowed.', code: 'CORS_FORBIDDEN' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors.headers);
      res.end();
      return;
    }

    const pathname = url.pathname;

    // Health check bypasses rate limiter
    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(
        res,
        200,
        {
          ok: true,
          status: 'ok',
          uptimeSec: Math.floor((now() - startedAt) / 1000),
          rooms: manager.rooms.size,
        },
        cors.headers
      );
      return;
    }

    const ip = getClientIp(req);
    const limit = apiLimiter.check(ip, now());
    if (!limit.allowed) {
      sendJson(
        res,
        429,
        { error: 'Too many requests. Please slow down.', code: 'RATE_LIMITED' },
        { ...cors.headers, 'Retry-After': String(limit.retryAfterSec) }
      );
      return;
    }

    try {
      // GET /api/lobbies
      if (req.method === 'GET' && pathname === '/api/lobbies') {
        sendJson(res, 200, { lobbies: manager.listActiveLobbies() }, cors.headers);
        return;
      }

      // POST /api/rooms -> create room
      if (req.method === 'POST' && pathname === '/api/rooms') {
        const createLimit = createLimiter.check(ip, now());
        if (!createLimit.allowed) {
          sendJson(
            res,
            429,
            { error: 'Too many rooms created recently. Please wait a moment.', code: 'RATE_LIMITED' },
            { ...cors.headers, 'Retry-After': String(createLimit.retryAfterSec) }
          );
          return;
        }
        const body = await readJsonBody(req);
        const { room, player } = manager.createRoom(body.name);
        sendJson(
          res,
          201,
          {
            roomCode: room.code,
            playerId: player.id,
            token: player.token,
            state: manager.getSnapshot(room, player.id),
          },
          cors.headers
        );
        return;
      }

      // Match /api/rooms/:code/...
      const roomMatch = /^\/api\/rooms\/([^/]+)(?:\/([^/]+))?$/.exec(pathname);
      if (!roomMatch) {
        sendJson(res, 404, { error: 'API endpoint not found.', code: 'NOT_FOUND' }, cors.headers);
        return;
      }

      const rawCode = decodeURIComponent(roomMatch[1]);
      const action = roomMatch[2] || '';

      // POST /api/rooms/:code/join
      if (req.method === 'POST' && action === 'join') {
        const body = await readJsonBody(req);
        const { room, player } = manager.joinRoom(rawCode, body.name);
        broadcastRoomState(room);
        sendJson(
          res,
          200,
          {
            roomCode: room.code,
            playerId: player.id,
            token: player.token,
            state: manager.getSnapshot(room, player.id),
          },
          cors.headers
        );
        return;
      }

      const token = extractToken(req, url);

      // GET /api/rooms/:code -> current snapshot
      if (req.method === 'GET' && action === '') {
        const { room, player } = manager.authenticate(rawCode, token);
        sendJson(res, 200, { state: manager.getSnapshot(room, player.id) }, cors.headers);
        return;
      }

      // GET /api/rooms/:code/events -> SSE stream
      if (req.method === 'GET' && action === 'events') {
        const { room, player } = manager.authenticate(rawCode, token);

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          ...cors.headers,
        });
        res.write(': connected\n\n');

        const set = getPlayerStreams(room.code, player.id);
        set.add(res);

        // Mark player connected and push snapshot to everyone
        const { changed } = manager.setPlayerConnected(room.code, token, true);
        if (changed) {
          broadcastRoomState(room);
        } else {
          // Send initial snapshot to this newly attached stream
          writeSse(res, 'state', manager.getSnapshot(room, player.id));
        }

        const heartbeat = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(heartbeat);
            return;
          }
          res.write(': ping\n\n');
        }, HEARTBEAT_MS);
        heartbeat.unref();

        req.on('close', () => {
          clearInterval(heartbeat);
          const roomMap = streams.get(room.code);
          if (roomMap) {
            const pSet = roomMap.get(player.id);
            if (pSet) {
              pSet.delete(res);
              if (pSet.size === 0) {
                roomMap.delete(player.id);
                if (roomMap.size === 0) streams.delete(room.code);
                // Mark disconnected only if player is still in the room
                try {
                  const resConn = manager.setPlayerConnected(room.code, token, false);
                  if (resConn.changed) {
                    broadcastRoomState(resConn.room);
                  }
                } catch {
                  // Room or player already removed
                }
              }
            }
          }
        });
        return;
      }

      // POST /api/rooms/:code/deal
      if (req.method === 'POST' && action === 'deal') {
        const room = manager.deal(rawCode, token);
        broadcastRoomState(room);
        const { player } = manager.authenticate(rawCode, token);
        sendJson(res, 200, { ok: true, state: manager.getSnapshot(room, player.id) }, cors.headers);
        return;
      }

      // POST /api/rooms/:code/play
      if (req.method === 'POST' && action === 'play') {
        const body = await readJsonBody(req);
        const result = manager.playCard(rawCode, token, body.cardId, body.chosenColor ?? null);
        broadcastRoomState(result.room);
        const { player } = manager.authenticate(rawCode, token);
        sendJson(
          res,
          200,
          {
            ok: true,
            penalty: result.penalty,
            message: result.penalty
              ? 'You forgot to call RUNO! Two-card penalty and your turn ends.'
              : null,
            winnerId: result.winnerId ?? null,
            state: manager.getSnapshot(result.room, player.id),
          },
          cors.headers
        );
        return;
      }

      // POST /api/rooms/:code/draw
      if (req.method === 'POST' && action === 'draw') {
        const result = manager.drawCard(rawCode, token);
        broadcastRoomState(result.room);
        const { player } = manager.authenticate(rawCode, token);
        sendJson(
          res,
          200,
          {
            ok: true,
            drawnCount: result.drawn.length,
            state: manager.getSnapshot(result.room, player.id),
          },
          cors.headers
        );
        return;
      }

      // POST /api/rooms/:code/runo
      if (req.method === 'POST' && action === 'runo') {
        const result = manager.callRuno(rawCode, token);
        if (!result.alreadyCalled) {
          broadcastRoomState(result.room);
        }
        const { player } = manager.authenticate(rawCode, token);
        sendJson(
          res,
          200,
          {
            ok: true,
            alreadyCalled: result.alreadyCalled,
            state: manager.getSnapshot(result.room, player.id),
          },
          cors.headers
        );
        return;
      }

      // POST /api/rooms/:code/chat
      if (req.method === 'POST' && action === 'chat') {
        const body = await readJsonBody(req);
        const result = manager.sendChat(rawCode, token, body.text);
        broadcastRoomState(result.room);
        sendJson(res, 200, { ok: true, message: result.message }, cors.headers);
        return;
      }

      // POST /api/rooms/:code/leave
      if (req.method === 'POST' && action === 'leave') {
        const { room: beforeRoom, player } = manager.authenticate(rawCode, token);
        const code = beforeRoom.code;
        const result = manager.leaveRoom(rawCode, token);
        closePlayerStreams(code, player.id, 'session_ended', {
          reason: 'left',
          message: 'You left the room.',
        });
        if (!result.deleted && result.room) {
          broadcastRoomState(result.room);
        } else {
          streams.delete(code);
        }
        sendJson(res, 200, { ok: true, deleted: result.deleted }, cors.headers);
        return;
      }

      // POST /api/rooms/:code/remove
      if (req.method === 'POST' && action === 'remove') {
        const body = await readJsonBody(req);
        const { room: beforeRoom } = manager.authenticate(rawCode, token);
        const code = beforeRoom.code;
        const result = manager.removePlayer(rawCode, token, body.playerId);
        closePlayerStreams(code, result.removedPlayer.id, 'session_ended', {
          reason: 'removed',
          message: 'You were removed from the room by the host.',
        });
        if (!result.deleted && result.room) {
          broadcastRoomState(result.room);
        }
        sendJson(res, 200, { ok: true, roundCancelled: result.roundCancelled }, cors.headers);
        return;
      }

      sendJson(res, 404, { error: 'API endpoint not found.', code: 'NOT_FOUND' }, cors.headers);
    } catch (err) {
      if (err instanceof GameError) {
        sendJson(res, err.status, { error: err.message, code: err.code }, cors.headers);
        return;
      }
      console.error('Unexpected API error:', err);
      sendJson(res, 500, { error: 'Internal server error.', code: 'INTERNAL_ERROR' }, cors.headers);
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method not allowed');
      return;
    }
    await serveStatic(req, res, url.pathname);
  });

  const sweepTimer = setInterval(() => {
    const expired = manager.sweepExpiredRooms();
    for (const code of expired) {
      streams.delete(code);
    }
    apiLimiter.prune(now());
    createLimiter.prune(now());
  }, EXPIRE_SWEEP_MS);
  sweepTimer.unref();

  server.on('close', () => {
    clearInterval(sweepTimer);
    for (const roomMap of streams.values()) {
      for (const set of roomMap.values()) {
        for (const res of set) {
          if (!res.writableEnded) res.end();
        }
      }
    }
    streams.clear();
  });

  return { server, manager };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const { server } = createAppServer({ port });
  server.listen(port, host, () => {
    console.log(`Runo server listening on http://localhost:${port}`);
  });
}
