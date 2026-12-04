import { sound } from './sound.js';

const SESSION_KEY = 'runo_session_v1';
const NAME_KEY = 'runo_player_name_v1';
const LOBBY_POLL_MS = 5000;

const $ = (id) => document.getElementById(id);

const els = {
  topbarRoomChip: $('topbar-room-chip'),
  topbarRoomCode: $('topbar-room-code'),
  btnCopyCodeTop: $('btn-copy-code-top'),
  connPill: $('conn-pill'),
  connLabel: $('conn-label'),
  btnRules: $('btn-rules'),
  btnSound: $('btn-sound'),
  soundIcon: $('sound-icon'),
  btnSideToggle: $('btn-side-toggle'),
  chatUnreadBadge: $('chat-unread-badge'),
  btnLeaveRoom: $('btn-leave-room'),
  toastContainer: $('toast-container'),

  viewMenu: $('view-menu'),
  menuNotice: $('menu-notice'),
  menuNoticeText: $('menu-notice-text'),
  btnDismissNotice: $('btn-dismiss-notice'),
  formMenu: $('form-menu'),
  inputName: $('input-name'),
  btnCreateRoom: $('btn-create-room'),
  inputRoomCode: $('input-room-code'),
  btnJoinRoom: $('btn-join-room'),
  btnRefreshLobbies: $('btn-refresh-lobbies'),
  lobbiesList: $('lobbies-list'),

  viewRoom: $('view-room'),
  subviewLobby: $('subview-lobby'),
  lobbyCode: $('lobby-code'),
  btnCopyCodeLobby: $('btn-copy-code-lobby'),
  btnCopyInvite: $('btn-copy-invite'),
  lobbySeatCount: $('lobby-seat-count'),
  lobbySeats: $('lobby-seats'),
  btnLobbyDeal: $('btn-lobby-deal'),
  lobbyStatusMsg: $('lobby-status-msg'),

  subviewTable: $('subview-table'),
  opponentsRow: $('opponents-row'),
  activeColorSwatch: $('active-color-swatch'),
  activeColorLabel: $('active-color-label'),
  directionGlyph: $('direction-glyph'),
  directionLabel: $('direction-label'),
  btnDrawPile: $('btn-draw-pile'),
  drawPileCount: $('draw-pile-count'),
  drawPileLabel: $('draw-pile-label'),
  discardPileSlot: $('discard-pile-slot'),
  arenaLogStrip: $('arena-log-strip'),
  handDock: $('hand-dock'),
  turnStatus: $('turn-status'),
  btnCallRuno: $('btn-call-runo'),
  youCalledBadge: $('you-called-badge'),
  btnDrawInline: $('btn-draw-inline'),
  handCards: $('hand-cards'),

  subviewResults: $('subview-results'),
  resultsBadge: $('results-badge'),
  resultsTitle: $('results-title'),
  resultsSubtitle: $('results-subtitle'),
  standingsList: $('standings-list'),
  btnPlayAgain: $('btn-play-again'),
  resultsStatusMsg: $('results-status-msg'),

  sidePanel: $('side-panel'),
  btnSideClose: $('btn-side-close'),
  sideTabs: Array.from(document.querySelectorAll('.side-tab')),
  sideTabChat: $('side-tab-chat'),
  sideTabPlayers: $('side-tab-players'),
  sideTabLog: $('side-tab-log'),
  chatMessages: $('chat-messages'),
  formChat: $('form-chat'),
  inputChat: $('input-chat'),
  chatCounter: $('chat-counter'),
  sidePlayersList: $('side-players-list'),
  sideLogList: $('side-log-list'),

  modalWild: $('modal-wild'),
  btnWildClose: $('btn-wild-close'),
  btnWildCancel: $('btn-wild-cancel'),
  wildColorBtns: Array.from(document.querySelectorAll('.color-choice-btn')),

  modalConfirm: $('modal-confirm'),
  confirmTitle: $('confirm-title'),
  confirmMessage: $('confirm-message'),
  btnConfirmCancel: $('btn-confirm-cancel'),
  btnConfirmOk: $('btn-confirm-ok'),

  modalRules: $('modal-rules'),
  btnRulesClose: $('btn-rules-close'),
  btnRulesDone: $('btn-rules-done'),
};

const appState = {
  session: null, // { roomCode, playerId, token }
  room: null, // latest server snapshot
  eventSource: null,
  reconnectTimer: null,
  reconnectDelay: 1000,
  lobbyTimer: null,
  pendingWildCardId: null,
  confirmAction: null,
  actionBusy: false,
  lastSeq: 0,
  wasMyTurn: false,
  seenChatCount: 0,
  unreadChat: 0,
  activeSideTab: 'chat',
  sideOpen: window.innerWidth > 1020,
  lastLobbiesJson: null,
};

// Multi-tab session coordination so refreshing/reopening reconnects to the same seat,
// while opening a second tab/window in the same browser allows playing as a second player.
const tabId = Math.random().toString(36).slice(2);
const sessionChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('runo-session-lock') : null;

if (sessionChannel) {
  sessionChannel.onmessage = (ev) => {
    const msg = ev.data;
    if (!msg || msg.from === tabId) return;
    if (msg.type === 'who_holds' && appState.session && appState.session.token === msg.token) {
      sessionChannel.postMessage({ type: 'i_hold', from: tabId, token: msg.token });
    }
  };
}

function isSessionHeldByAnotherTab(token) {
  if (!sessionChannel || !token) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const handler = (ev) => {
      const msg = ev.data;
      if (msg && msg.type === 'i_hold' && msg.token === token && msg.from !== tabId) {
        settled = true;
        sessionChannel.removeEventListener('message', handler);
        resolve(true);
      }
    };
    sessionChannel.addEventListener('message', handler);
    sessionChannel.postMessage({ type: 'who_holds', from: tabId, token });
    setTimeout(() => {
      if (!settled) {
        sessionChannel.removeEventListener('message', handler);
        resolve(false);
      }
    }, 80);
  });
}

function saveSession(session) {
  appState.session = session;
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota errors
  }
}

function clearSession() {
  const prevToken = appState.session?.token;
  appState.session = null;
  try {
    sessionStorage.removeItem(SESSION_KEY);
    const stored = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!prevToken || (stored && stored.token === prevToken)) {
      localStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // Ignore
  }
}

function loadSavedName() {
  try {
    return localStorage.getItem(NAME_KEY) || '';
  } catch {
    return '';
  }
}

function saveName(name) {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // Ignore
  }
}

function showToast(message, variant = 'info', durationMs = 3600) {
  const div = document.createElement('div');
  div.className = `toast ${variant}`;
  div.textContent = message;
  els.toastContainer.appendChild(div);
  setTimeout(() => {
    div.remove();
  }, durationMs);
}

function showMenuNotice(message) {
  if (!message) {
    els.menuNotice.classList.add('hidden');
    els.menuNoticeText.textContent = '';
    return;
  }
  els.menuNoticeText.textContent = message;
  els.menuNotice.classList.remove('hidden');
}

function setConnectionStatus(status) {
  const labels = {
    connecting: 'Connecting',
    connected: 'Connected',
    reconnecting: 'Reconnecting…',
    disconnected: 'Disconnected',
  };
  els.connPill.dataset.status = status;
  els.connLabel.textContent = labels[status] || status;
}

function updateSoundButton() {
  const on = sound.isEnabled();
  els.btnSound.setAttribute('aria-pressed', String(on));
  els.soundIcon.textContent = on ? '🔊' : '🔇';
  els.btnSound.title = on ? 'Sound on (click to mute)' : 'Sound muted (click to unmute)';
}

async function apiFetch(path, { method = 'GET', body = null, token = null } = {}) {
  const headers = {};
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await fetch(path, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data?.code || 'HTTP_ERROR';
    throw err;
  }
  return data;
}

/* ---------- Card SVG Rendering (Original Geometric Artwork) ---------- */
function createCardSvg(value) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('class', 'card-symbol-svg');
  svg.setAttribute('aria-hidden', 'true');

  if (value === 'skip') {
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '32');
    circle.setAttribute('cy', '32');
    circle.setAttribute('r', '20');
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke', 'currentColor');
    circle.setAttribute('stroke-width', '7');
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', '18');
    line.setAttribute('y1', '46');
    line.setAttribute('x2', '46');
    line.setAttribute('y2', '18');
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '7');
    line.setAttribute('stroke-linecap', 'round');
    svg.append(circle, line);
    return svg;
  }

  if (value === 'reverse') {
    const p1 = document.createElementNS(ns, 'path');
    p1.setAttribute('d', 'M16 26 H44 L36 16 M44 26 L36 34');
    p1.setAttribute('fill', 'none');
    p1.setAttribute('stroke', 'currentColor');
    p1.setAttribute('stroke-width', '6');
    p1.setAttribute('stroke-linecap', 'round');
    p1.setAttribute('stroke-linejoin', 'round');

    const p2 = document.createElementNS(ns, 'path');
    p2.setAttribute('d', 'M48 40 H20 L28 30 M20 40 L28 50');
    p2.setAttribute('fill', 'none');
    p2.setAttribute('stroke', 'currentColor');
    p2.setAttribute('stroke-width', '6');
    p2.setAttribute('stroke-linecap', 'round');
    p2.setAttribute('stroke-linejoin', 'round');
    svg.append(p1, p2);
    return svg;
  }

  if (value === 'draw2') {
    const r1 = document.createElementNS(ns, 'rect');
    r1.setAttribute('x', '14');
    r1.setAttribute('y', '18');
    r1.setAttribute('width', '22');
    r1.setAttribute('height', '32');
    r1.setAttribute('rx', '4');
    r1.setAttribute('fill', 'rgba(255,255,255,0.25)');
    r1.setAttribute('stroke', 'currentColor');
    r1.setAttribute('stroke-width', '4');

    const r2 = document.createElementNS(ns, 'rect');
    r2.setAttribute('x', '28');
    r2.setAttribute('y', '10');
    r2.setAttribute('width', '22');
    r2.setAttribute('height', '32');
    r2.setAttribute('rx', '4');
    r2.setAttribute('fill', 'currentColor');
    r2.setAttribute('stroke', 'currentColor');
    r2.setAttribute('stroke-width', '3');
    svg.append(r1, r2);
    return svg;
  }

  if (value === 'wild' || value === 'wild4') {
    const colors = [
      { d: 'M32 6 L54 32 L32 32 Z', fill: '#ef4444' },
      { d: 'M54 32 L32 58 L32 32 Z', fill: '#eab308' },
      { d: 'M32 58 L10 32 L32 32 Z', fill: '#22c55e' },
      { d: 'M10 32 L32 6 L32 32 Z', fill: '#3b82f6' },
    ];
    for (const seg of colors) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', seg.d);
      p.setAttribute('fill', seg.fill);
      p.setAttribute('stroke', '#ffffff');
      p.setAttribute('stroke-width', '2');
      svg.appendChild(p);
    }
    if (value === 'wild4') {
      const circle = document.createElementNS(ns, 'circle');
      circle.setAttribute('cx', '32');
      circle.setAttribute('cy', '32');
      circle.setAttribute('r', '14');
      circle.setAttribute('fill', '#141822');
      circle.setAttribute('stroke', '#ffffff');
      circle.setAttribute('stroke-width', '2.5');
      const txt = document.createElementNS(ns, 'text');
      txt.setAttribute('x', '32');
      txt.setAttribute('y', '37');
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('fill', '#ffffff');
      txt.setAttribute('font-size', '15');
      txt.setAttribute('font-weight', '900');
      txt.textContent = '+4';
      svg.append(circle, txt);
    } else {
      const center = document.createElementNS(ns, 'circle');
      center.setAttribute('cx', '32');
      center.setAttribute('cy', '32');
      center.setAttribute('r', '6');
      center.setAttribute('fill', '#141822');
      center.setAttribute('stroke', '#ffffff');
      center.setAttribute('stroke-width', '2');
      svg.appendChild(center);
    }
    return svg;
  }

  return svg;
}

function cardCornerText(value) {
  switch (value) {
    case 'skip': return '⊘';
    case 'reverse': return '⇄';
    case 'draw2': return '+2';
    case 'wild': return 'W';
    case 'wild4': return '+4';
    default: return value;
  }
}

function cardAriaLabel(card) {
  const valMap = {
    skip: 'Skip',
    reverse: 'Reverse',
    draw2: 'Draw 2',
    wild: 'Wild',
    wild4: 'Wild Draw 4',
  };
  const v = valMap[card.value] || card.value;
  return card.color === 'wild' ? v : `${card.color} ${v}`;
}

function createCardElement(card) {
  const el = document.createElement('div');
  el.className = 'runo-card';
  el.dataset.color = card.color;

  const cornerStr = cardCornerText(card.value);
  const topCorner = document.createElement('div');
  topCorner.className = 'card-corner top';
  topCorner.textContent = cornerStr;

  const center = document.createElement('div');
  center.className = 'card-center';
  if (/^[0-9]$/.test(card.value)) {
    const num = document.createElement('span');
    num.className = 'card-number-big';
    num.textContent = card.value;
    center.appendChild(num);
  } else {
    center.appendChild(createCardSvg(card.value));
  }

  const bottomCorner = document.createElement('div');
  bottomCorner.className = 'card-corner bottom';
  bottomCorner.textContent = cornerStr;

  el.append(topCorner, center, bottomCorner);
  return el;
}

/* ---------- Navigation & View Switching ---------- */
function enterMenuView(noticeMessage = null) {
  disconnectStream();
  appState.room = null;
  appState.lastSeq = 0;
  appState.wasMyTurn = false;
  appState.seenChatCount = 0;
  appState.unreadChat = 0;
  appState.lastLobbiesJson = null;
  closeWildModal();
  closeConfirmModal();

  els.viewMenu.classList.remove('hidden');
  els.viewRoom.classList.add('hidden');
  els.topbarRoomChip.classList.add('hidden');
  els.connPill.classList.add('hidden');
  els.btnSideToggle.classList.add('hidden');
  els.btnLeaveRoom.classList.add('hidden');

  if (noticeMessage) {
    showMenuNotice(noticeMessage);
  }
  startLobbyPolling();
  refreshLobbies();
}

function enterRoomView(code) {
  stopLobbyPolling();
  showMenuNotice(null);

  els.viewMenu.classList.add('hidden');
  els.viewRoom.classList.remove('hidden');
  els.topbarRoomChip.classList.remove('hidden');
  els.topbarRoomCode.textContent = code;
  els.connPill.classList.remove('hidden');
  els.btnSideToggle.classList.remove('hidden');
  els.btnLeaveRoom.classList.remove('hidden');

  // Update URL cleanly without reloading
  const url = new URL(window.location.href);
  url.searchParams.set('room', code);
  window.history.replaceState({}, '', url);

  updateSidePanelVisibility();
}

function updateSidePanelVisibility() {
  els.sidePanel.classList.toggle('collapsed', !appState.sideOpen);
  els.btnSideToggle.setAttribute('aria-expanded', String(appState.sideOpen));
  if (appState.sideOpen && appState.activeSideTab === 'chat') {
    appState.unreadChat = 0;
    updateUnreadBadge();
    scrollChatToBottom();
  }
}

function setActiveSideTab(tab) {
  appState.activeSideTab = tab;
  for (const btn of els.sideTabs) {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  }
  els.sideTabChat.classList.toggle('hidden', tab !== 'chat');
  els.sideTabPlayers.classList.toggle('hidden', tab !== 'players');
  els.sideTabLog.classList.toggle('hidden', tab !== 'log');
  if (tab === 'chat' && appState.sideOpen) {
    appState.unreadChat = 0;
    updateUnreadBadge();
    scrollChatToBottom();
  }
}

function updateUnreadBadge() {
  if (appState.unreadChat > 0) {
    els.chatUnreadBadge.textContent = appState.unreadChat > 99 ? '99+' : String(appState.unreadChat);
    els.chatUnreadBadge.classList.remove('hidden');
  } else {
    els.chatUnreadBadge.classList.add('hidden');
  }
}

function scrollChatToBottom() {
  requestAnimationFrame(() => {
    els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  });
}

/* ---------- Active Lobbies ---------- */
function startLobbyPolling() {
  stopLobbyPolling();
  appState.lobbyTimer = setInterval(refreshLobbies, LOBBY_POLL_MS);
}

function stopLobbyPolling() {
  if (appState.lobbyTimer) {
    clearInterval(appState.lobbyTimer);
    appState.lobbyTimer = null;
  }
}

async function refreshLobbies() {
  if (appState.session) return;
  try {
    const data = await apiFetch('/api/lobbies');
    renderLobbies(data.lobbies || []);
  } catch {
    els.lobbiesList.textContent = '';
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Could not load lobbies right now. Click Refresh to try again.';
    els.lobbiesList.appendChild(empty);
  }
}

function renderLobbies(lobbies) {
  const sig = JSON.stringify(lobbies);
  if (sig === appState.lastLobbiesJson) return;
  appState.lastLobbiesJson = sig;
  els.lobbiesList.textContent = '';
  if (!lobbies.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No open lobbies right now. Create a room and invite your friends!';
    els.lobbiesList.appendChild(empty);
    return;
  }

  for (const lobby of lobbies) {
    const row = document.createElement('div');
    row.className = 'lobby-item';

    const meta = document.createElement('div');
    meta.className = 'lobby-item-meta';

    const host = document.createElement('div');
    host.className = 'lobby-item-host';
    host.textContent = `${lobby.hostName}'s table`;

    const sub = document.createElement('div');
    sub.className = 'lobby-item-sub';

    const codeSpan = document.createElement('span');
    codeSpan.className = 'lobby-code-tag';
    codeSpan.textContent = lobby.code;

    const seatsSpan = document.createElement('span');
    seatsSpan.textContent = `${lobby.playerCount}/${lobby.maxPlayers} seats`;

    sub.append(codeSpan, seatsSpan);
    if (lobby.phase === 'finished') {
      const statusSpan = document.createElement('span');
      statusSpan.textContent = '• Between rounds';
      sub.appendChild(statusSpan);
    }

    meta.append(host, sub);

    const joinBtn = document.createElement('button');
    joinBtn.type = 'button';
    joinBtn.className = 'btn btn-primary btn-sm';
    joinBtn.textContent = 'Join';
    joinBtn.addEventListener('click', () => handleJoinRoom(lobby.code));

    row.append(meta, joinBtn);
    els.lobbiesList.appendChild(row);
  }
}

/* ---------- SSE Real-Time Connection ---------- */
function disconnectStream() {
  if (appState.reconnectTimer) {
    clearTimeout(appState.reconnectTimer);
    appState.reconnectTimer = null;
  }
  if (appState.eventSource) {
    appState.eventSource.close();
    appState.eventSource = null;
  }
}

function connectStream() {
  if (!appState.session) return;
  disconnectStream();

  const { roomCode, token } = appState.session;
  setConnectionStatus(appState.room ? 'reconnecting' : 'connecting');

  const url = `/api/rooms/${encodeURIComponent(roomCode)}/events?token=${encodeURIComponent(token)}`;
  const es = new EventSource(url);
  appState.eventSource = es;

  es.onopen = () => {
    appState.reconnectDelay = 1000;
    setConnectionStatus('connected');
  };

  es.addEventListener('state', (ev) => {
    try {
      const snapshot = JSON.parse(ev.data);
      setConnectionStatus('connected');
      handleStateSnapshot(snapshot);
    } catch {
      // Ignore malformed chunk
    }
  });

  es.addEventListener('session_ended', (ev) => {
    let msg = 'Your session ended.';
    try {
      const data = JSON.parse(ev.data);
      if (data?.message) msg = data.message;
    } catch {
      // Ignore
    }
    clearSession();
    enterMenuView(msg);
  });

  es.onerror = async () => {
    if (appState.eventSource !== es) return;
    es.close();
    appState.eventSource = null;

    if (!appState.session) return;
    setConnectionStatus('reconnecting');

    // Probe room endpoint to distinguish expired/vanished session from transient network issue
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 || res.status === 404) {
        let serverMsg = 'Your room no longer exists (it may have expired or the server restarted).';
        try {
          const data = await res.json();
          if (data?.error) serverMsg = data.error;
        } catch {
          // Ignore
        }
        clearSession();
        enterMenuView(serverMsg);
        return;
      }
    } catch {
      // Network offline or server waking up — retry below
    }

    const delay = appState.reconnectDelay;
    appState.reconnectDelay = Math.min(5000, Math.round(appState.reconnectDelay * 1.5));
    appState.reconnectTimer = setTimeout(() => {
      if (appState.session) connectStream();
    }, delay);
  };
}

/* ---------- State Handling & Sound Cues ---------- */
function handleStateSnapshot(snapshot) {
  const prevRoom = appState.room;
  appState.room = snapshot;

  // Trigger audio cues on new monotonic events (skip initial connect replay)
  if (snapshot.lastEvent && snapshot.lastEvent.seq > appState.lastSeq) {
    const isInitial = appState.lastSeq === 0;
    appState.lastSeq = snapshot.lastEvent.seq;

    if (!isInitial) {
      const ev = snapshot.lastEvent;
      if (ev.type === 'deal') sound.playDeal();
      else if (ev.type === 'play') sound.playCard();
      else if (ev.type === 'draw') sound.playDraw();
      else if (ev.type === 'runo') {
        sound.playRuno();
        const caller = snapshot.players.find((p) => p.id === ev.actorId);
        if (caller && !caller.isYou) {
          showToast(`${caller.name} called RUNO!`, 'info', 2600);
        }
      } else if (ev.type === 'penalty') {
        sound.playPenalty();
        const victim = snapshot.players.find((p) => p.id === ev.actorId);
        if (victim) {
          showToast(
            victim.isYou
              ? 'Forgot RUNO! You drew 2 penalty cards.'
              : `${victim.name} forgot RUNO! Two-card penalty!`,
            'penalty',
            4000
          );
        }
      } else if (ev.type === 'win') {
        sound.playWin();
      } else if (ev.roundCancelled) {
        showToast('Round cancelled because a player left.', 'penalty', 4000);
      }

      const nowMyTurn = snapshot.phase === 'playing' && snapshot.you.isTurn;
      if (nowMyTurn && !appState.wasMyTurn && ev.type !== 'runo' && ev.type !== 'chat') {
        setTimeout(() => sound.playYourTurn(), 170);
      }
    }
  }

  appState.wasMyTurn = snapshot.phase === 'playing' && snapshot.you.isTurn;

  // Unread chat tracking
  const totalChat = snapshot.chat.length;
  if (!prevRoom) {
    appState.seenChatCount = totalChat;
  } else if (totalChat > appState.seenChatCount) {
    const delta = totalChat - appState.seenChatCount;
    const latest = snapshot.chat[totalChat - 1];
    appState.seenChatCount = totalChat;
    if (!(appState.sideOpen && appState.activeSideTab === 'chat') && latest?.playerId !== snapshot.you.id) {
      appState.unreadChat += delta;
      updateUnreadBadge();
    }
  } else if (totalChat < appState.seenChatCount) {
    appState.seenChatCount = totalChat;
  }

  // If Wild modal is open but it's no longer our turn or phase changed, close it
  if (appState.pendingWildCardId && (!snapshot.you.isTurn || snapshot.phase !== 'playing')) {
    closeWildModal();
  }

  renderRoom(snapshot);
}

/* ---------- Room Rendering ---------- */
function renderRoom(room) {
  els.topbarRoomCode.textContent = room.code;

  els.subviewLobby.classList.toggle('hidden', room.phase !== 'lobby');
  els.subviewTable.classList.toggle('hidden', room.phase !== 'playing');
  els.subviewResults.classList.toggle('hidden', room.phase !== 'finished');

  if (room.phase === 'lobby') {
    renderLobby(room);
  } else if (room.phase === 'playing') {
    renderTable(room);
  } else if (room.phase === 'finished') {
    renderResults(room);
  }

  renderSidePanel(room);
}

function renderLobby(room) {
  els.lobbyCode.textContent = room.code;
  els.lobbySeatCount.textContent = String(room.players.length);
  els.lobbySeats.textContent = '';

  for (let i = 0; i < 4; i++) {
    const p = room.players[i];
    const card = document.createElement('div');
    if (!p) {
      card.className = 'seat-card is-open';
      card.textContent = 'Open Seat — Share code to invite';
      els.lobbySeats.appendChild(card);
      continue;
    }

    card.className = `seat-card${p.isYou ? ' is-you' : ''}`;

    const info = document.createElement('div');
    info.className = 'seat-info';

    const nameRow = document.createElement('div');
    nameRow.className = 'seat-name-row';

    const dot = document.createElement('span');
    dot.className = `status-dot ${p.connected ? 'online' : 'offline'}`;
    dot.title = p.connected ? 'Online' : 'Offline';

    const nameEl = document.createElement('span');
    nameEl.textContent = p.name;
    nameRow.append(dot, nameEl);

    if (p.isHost) {
      const hostPill = document.createElement('span');
      hostPill.className = 'pill pill-host';
      hostPill.textContent = 'Host';
      nameRow.appendChild(hostPill);
    }
    if (p.isYou) {
      const youPill = document.createElement('span');
      youPill.className = 'pill pill-you';
      youPill.textContent = 'You';
      nameRow.appendChild(youPill);
    }
    if (!p.connected) {
      const offPill = document.createElement('span');
      offPill.className = 'pill pill-offline';
      offPill.textContent = 'Offline';
      nameRow.appendChild(offPill);
    }

    const sub = document.createElement('div');
    sub.style.fontSize = '0.82rem';
    sub.style.color = 'var(--text-muted)';
    sub.textContent = `${p.wins} ${p.wins === 1 ? 'win' : 'wins'}`;

    info.append(nameRow, sub);
    card.appendChild(info);

    if (room.you.isHost && !p.isYou) {
      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.className = 'btn btn-danger btn-sm';
      kickBtn.textContent = 'Remove';
      kickBtn.addEventListener('click', () => confirmRemovePlayer(p));
      card.appendChild(kickBtn);
    }

    els.lobbySeats.appendChild(card);
  }

  const host = room.players.find((p) => p.isHost);
  if (room.you.isHost) {
    els.btnLobbyDeal.classList.remove('hidden');
    els.btnLobbyDeal.disabled = !room.you.canDeal || appState.actionBusy;
    els.lobbyStatusMsg.textContent = room.you.dealBlockReason || 'Everyone is connected and ready to deal!';
  } else {
    els.btnLobbyDeal.classList.add('hidden');
    els.lobbyStatusMsg.textContent = room.you.dealBlockReason
      ? `Waiting to start — ${room.you.dealBlockReason}`
      : `Waiting for ${host ? host.name : 'the host'} to deal…`;
  }
}

function renderTable(room) {
  // Opponents in seat order starting after you
  const myIndex = room.players.findIndex((p) => p.isYou);
  const opponents = [];
  for (let offset = 1; offset < room.players.length; offset++) {
    opponents.push(room.players[(myIndex + offset) % room.players.length]);
  }

  els.opponentsRow.textContent = '';
  for (const opp of opponents) {
    const card = document.createElement('div');
    card.className = `opponent-card${opp.isTurn ? ' is-turn' : ''}${!opp.connected ? ' is-offline' : ''}`;

    const top = document.createElement('div');
    top.className = 'opponent-top';

    const nameEl = document.createElement('div');
    nameEl.className = 'opponent-name';
    const dot = document.createElement('span');
    dot.className = `status-dot ${opp.connected ? 'online' : 'offline'}`;
    const nameTxt = document.createElement('span');
    nameTxt.textContent = opp.name;
    nameEl.append(dot, nameTxt);
    top.appendChild(nameEl);

    if (opp.calledRuno) {
      const runoPill = document.createElement('span');
      runoPill.className = 'pill pill-runo';
      runoPill.textContent = 'RUNO!';
      top.appendChild(runoPill);
    } else if (!opp.connected) {
      const offPill = document.createElement('span');
      offPill.className = 'pill pill-offline';
      offPill.textContent = 'Offline';
      top.appendChild(offPill);
    } else if (opp.isTurn) {
      const turnPill = document.createElement('span');
      turnPill.className = 'pill pill-host';
      turnPill.textContent = 'Turn';
      top.appendChild(turnPill);
    }

    const bottom = document.createElement('div');
    bottom.className = 'opponent-bottom';

    const miniHand = document.createElement('div');
    miniHand.className = 'mini-hand';

    const fan = document.createElement('div');
    fan.className = 'mini-cards-fan';
    const fanCount = Math.min(opp.cardCount, 5);
    for (let i = 0; i < fanCount; i++) {
      const mc = document.createElement('span');
      mc.className = 'mini-card-back';
      fan.appendChild(mc);
    }

    const countText = document.createElement('strong');
    countText.style.color = 'var(--text)';
    countText.textContent = `${opp.cardCount} ${opp.cardCount === 1 ? 'card' : 'cards'}`;
    miniHand.append(fan, countText);

    const winsText = document.createElement('span');
    winsText.textContent = `${opp.wins}W`;

    bottom.append(miniHand, winsText);
    card.append(top, bottom);
    els.opponentsRow.appendChild(card);
  }

  // Center arena: Active color & direction
  els.activeColorSwatch.className = `color-swatch ${room.activeColor || ''}`;
  els.activeColorLabel.textContent = room.activeColor || '—';

  const isCw = room.direction >= 0;
  els.directionGlyph.textContent = isCw ? '↻' : '↺';
  els.directionGlyph.className = `direction-glyph ${isCw ? 'cw' : 'ccw'}`;
  els.directionLabel.textContent = isCw ? 'Clockwise' : 'Counter-clockwise';

  // Draw pile
  els.drawPileCount.textContent = String(room.drawCount);
  els.btnDrawPile.disabled = !room.you.isTurn || appState.actionBusy;
  els.btnDrawPile.classList.toggle('can-draw', room.you.isTurn);
  els.drawPileLabel.textContent = room.you.isTurn ? 'Draw (ends turn)' : 'Draw Pile';

  // Discard pile
  els.discardPileSlot.textContent = '';
  if (room.topDiscard) {
    els.discardPileSlot.appendChild(createCardElement(room.topDiscard));
  }

  // Latest log line on table
  const latestLog = room.log[room.log.length - 1];
  els.arenaLogStrip.textContent = latestLog ? latestLog.text : '';

  // Hand dock
  els.handDock.classList.toggle('is-your-turn', room.you.isTurn);
  const turnPlayer = room.players.find((p) => p.isTurn);
  els.turnStatus.className = `turn-status${room.you.isTurn ? ' yours' : ''}`;
  if (room.you.isTurn) {
    if (room.you.canCallRuno) {
      els.turnStatus.textContent = 'Your turn — call RUNO! before playing your last card!';
    } else {
      els.turnStatus.textContent = 'Your turn — play a glowing card or draw 1';
    }
  } else {
    els.turnStatus.textContent = turnPlayer
      ? `Waiting for ${turnPlayer.name}${turnPlayer.connected ? '' : ' (offline)'}…`
      : 'Waiting…';
  }

  // RUNO button: offered ONLY when your turn, exactly 1 card, and haven't called yet
  els.btnCallRuno.classList.toggle('hidden', !room.you.canCallRuno);
  els.btnCallRuno.disabled = appState.actionBusy;
  els.youCalledBadge.classList.toggle('hidden', !room.you.calledRuno);
  els.btnDrawInline.classList.toggle('hidden', !room.you.isTurn);
  els.btnDrawInline.disabled = appState.actionBusy;

  // Player hand cards
  els.handCards.textContent = '';
  for (const card of room.you.hand) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `hand-card-btn ${
      room.you.isTurn ? (card.playable ? 'playable' : 'unplayable') : 'waiting'
    }`;
    btn.disabled = !room.you.isTurn || !card.playable || appState.actionBusy;
    btn.setAttribute('aria-label', `${cardAriaLabel(card)}${card.playable ? ' (playable)' : ''}`);
    btn.appendChild(createCardElement(card));

    if (room.you.isTurn && card.playable) {
      btn.addEventListener('click', () => handleCardClick(card));
    }
    els.handCards.appendChild(btn);
  }
}

function renderResults(room) {
  const winner = room.standings.find((s) => s.isWinner) || room.players.find((p) => p.id === room.winnerId);
  const youWon = room.winnerId === room.you.id;

  els.resultsBadge.textContent = youWon ? 'Victory!' : 'Round Complete';
  els.resultsTitle.textContent = youWon
    ? 'You won the round!'
    : `${winner ? winner.name : 'Someone'} won the round!`;
  els.resultsSubtitle.textContent = 'Win counts carry over into the next round.';

  els.standingsList.textContent = '';
  room.standings.forEach((entry, idx) => {
    const row = document.createElement('div');
    row.className = `standing-row${entry.isWinner ? ' winner' : ''}`;

    const rank = document.createElement('div');
    rank.className = 'standing-rank';
    rank.textContent = `#${idx + 1}`;

    const main = document.createElement('div');
    main.className = 'standing-main';
    const nameEl = document.createElement('strong');
    nameEl.textContent = entry.name;
    main.appendChild(nameEl);

    if (entry.id === room.you.id) {
      const youPill = document.createElement('span');
      youPill.className = 'pill pill-you';
      youPill.textContent = 'You';
      main.appendChild(youPill);
    }
    if (!entry.stillInRoom) {
      const leftPill = document.createElement('span');
      leftPill.className = 'pill pill-offline';
      leftPill.textContent = 'Left';
      main.appendChild(leftPill);
    } else if (!entry.connected) {
      const offPill = document.createElement('span');
      offPill.className = 'pill pill-offline';
      offPill.textContent = 'Offline';
      main.appendChild(offPill);
    }

    const stats = document.createElement('div');
    stats.className = 'standing-stats';
    const cardsLeft = document.createElement('span');
    cardsLeft.textContent = entry.isWinner
      ? '0 cards'
      : `${entry.cardsLeft} ${entry.cardsLeft === 1 ? 'card' : 'cards'} left`;
    const wins = document.createElement('span');
    wins.className = 'standing-wins';
    wins.textContent = `${entry.wins} ${entry.wins === 1 ? 'win' : 'wins'}`;
    stats.append(cardsLeft, wins);

    row.append(rank, main, stats);
    els.standingsList.appendChild(row);
  });

  // Also note any newly joined players waiting for next round
  const inStandings = new Set(room.standings.map((s) => s.id));
  const newcomers = room.players.filter((p) => !inStandings.has(p.id));
  for (const nc of newcomers) {
    const row = document.createElement('div');
    row.className = 'standing-row';
    const rank = document.createElement('div');
    rank.className = 'standing-rank';
    rank.textContent = '•';
    const main = document.createElement('div');
    main.className = 'standing-main';
    const nameEl = document.createElement('strong');
    nameEl.textContent = nc.name;
    main.appendChild(nameEl);
    const badge = document.createElement('span');
    badge.className = 'pill pill-host';
    badge.textContent = 'Joined for next round';
    main.appendChild(badge);
    const stats = document.createElement('div');
    stats.className = 'standing-stats';
    const wins = document.createElement('span');
    wins.className = 'standing-wins';
    wins.textContent = `${nc.wins} wins`;
    stats.appendChild(wins);
    row.append(rank, main, stats);
    els.standingsList.appendChild(row);
  }

  const host = room.players.find((p) => p.isHost);
  if (room.you.isHost) {
    els.btnPlayAgain.classList.remove('hidden');
    els.btnPlayAgain.disabled = !room.you.canDeal || appState.actionBusy;
    els.resultsStatusMsg.textContent = room.you.dealBlockReason || 'Ready whenever you are!';
  } else {
    els.btnPlayAgain.classList.add('hidden');
    els.resultsStatusMsg.textContent = room.you.dealBlockReason
      ? `Cannot start next round yet: ${room.you.dealBlockReason}`
      : `Waiting for ${host ? host.name : 'the host'} to start the next round…`;
  }
}

function renderSidePanel(room) {
  // Players tab
  els.sidePlayersList.textContent = '';
  for (const p of room.players) {
    const row = document.createElement('div');
    row.className = 'player-row-side';

    const left = document.createElement('div');
    left.className = 'seat-info';

    const nameRow = document.createElement('div');
    nameRow.className = 'seat-name-row';
    const dot = document.createElement('span');
    dot.className = `status-dot ${p.connected ? 'online' : 'offline'}`;
    const nameEl = document.createElement('span');
    nameEl.textContent = p.name;
    nameRow.append(dot, nameEl);

    if (p.isHost) {
      const pill = document.createElement('span');
      pill.className = 'pill pill-host';
      pill.textContent = 'Host';
      nameRow.appendChild(pill);
    }
    if (p.isYou) {
      const pill = document.createElement('span');
      pill.className = 'pill pill-you';
      pill.textContent = 'You';
      nameRow.appendChild(pill);
    }
    if (p.calledRuno) {
      const pill = document.createElement('span');
      pill.className = 'pill pill-runo';
      pill.textContent = 'RUNO!';
      nameRow.appendChild(pill);
    }

    const details = document.createElement('div');
    details.style.fontSize = '0.8rem';
    details.style.color = 'var(--text-muted)';
    const parts = [
      `${p.wins} ${p.wins === 1 ? 'win' : 'wins'}`,
      p.connected ? 'Online' : 'Offline',
    ];
    if (room.phase === 'playing') {
      parts.unshift(`${p.cardCount} ${p.cardCount === 1 ? 'card' : 'cards'}`);
    }
    details.textContent = parts.join(' • ');

    left.append(nameRow, details);
    row.appendChild(left);

    if (room.you.isHost && !p.isYou) {
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-danger btn-sm';
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', () => confirmRemovePlayer(p));
      row.appendChild(removeBtn);
    }

    els.sidePlayersList.appendChild(row);
  }

  // Log tab (newest at bottom, last ~6–8 events)
  els.sideLogList.textContent = '';
  const visibleLogs = room.log.slice(-6);
  if (!visibleLogs.length) {
    const li = document.createElement('li');
    li.className = 'log-item';
    li.textContent = 'No events yet.';
    els.sideLogList.appendChild(li);
  } else {
    for (const entry of visibleLogs) {
      const li = document.createElement('li');
      li.className = `log-item kind-${entry.kind || 'info'}`;
      li.textContent = entry.text;
      els.sideLogList.appendChild(li);
    }
  }

  // Chat tab (plain text ONLY via textContent)
  const wasAtBottom =
    els.chatMessages.scrollHeight - els.chatMessages.scrollTop - els.chatMessages.clientHeight < 40;
  els.chatMessages.textContent = '';
  if (!room.chat.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Say hello to the table!';
    els.chatMessages.appendChild(empty);
  } else {
    for (const msg of room.chat) {
      const item = document.createElement('div');
      item.className = 'chat-msg';

      const head = document.createElement('div');
      head.className = 'chat-msg-head';

      const author = document.createElement('span');
      author.textContent = msg.name;

      const time = document.createElement('span');
      time.className = 'chat-msg-time';
      time.textContent = new Date(msg.ts).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });

      head.append(author, time);

      const body = document.createElement('div');
      body.textContent = msg.text; // Strict XSS-safe plain text

      item.append(head, body);
      els.chatMessages.appendChild(item);
    }
  }
  if (wasAtBottom && appState.sideOpen && appState.activeSideTab === 'chat') {
    scrollChatToBottom();
  }
}

/* ---------- User Actions ---------- */
function getValidatedName() {
  const name = els.inputName.value.trim();
  if (name.length < 1 || name.length > 20) {
    showToast('Enter a name between 1 and 20 characters first.', 'error');
    els.inputName.focus();
    return null;
  }
  saveName(name);
  return name;
}

async function handleCreateRoom() {
  const name = getValidatedName();
  if (!name || appState.actionBusy) return;
  appState.actionBusy = true;
  els.btnCreateRoom.disabled = true;
  try {
    const res = await apiFetch('/api/rooms', {
      method: 'POST',
      body: { name },
    });
    saveSession({ roomCode: res.roomCode, playerId: res.playerId, token: res.token });
    enterRoomView(res.roomCode);
    handleStateSnapshot(res.state);
    connectStream();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    appState.actionBusy = false;
    els.btnCreateRoom.disabled = false;
  }
}

async function handleJoinRoom(explicitCode = null) {
  const name = getValidatedName();
  if (!name || appState.actionBusy) return;
  const rawCode = (explicitCode ?? els.inputRoomCode.value).trim().toUpperCase();
  if (!/^[A-F0-9]{6}$/.test(rawCode)) {
    showToast('Enter a valid 6-character room code (0–9, A–F).', 'error');
    els.inputRoomCode.focus();
    return;
  }
  appState.actionBusy = true;
  els.btnJoinRoom.disabled = true;
  try {
    const res = await apiFetch(`/api/rooms/${encodeURIComponent(rawCode)}/join`, {
      method: 'POST',
      body: { name },
    });
    saveSession({ roomCode: res.roomCode, playerId: res.playerId, token: res.token });
    enterRoomView(res.roomCode);
    handleStateSnapshot(res.state);
    connectStream();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    appState.actionBusy = false;
    els.btnJoinRoom.disabled = false;
  }
}

async function handleDeal() {
  if (!appState.session || appState.actionBusy) return;
  appState.actionBusy = true;
  if (appState.room) renderRoom(appState.room);
  try {
    const { roomCode, token } = appState.session;
    await apiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/deal`, {
      method: 'POST',
      token,
    });
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    appState.actionBusy = false;
    if (appState.room) renderRoom(appState.room);
  }
}

function handleCardClick(card) {
  if (!appState.session || !appState.room || appState.actionBusy) return;
  if (card.value === 'wild' || card.value === 'wild4') {
    appState.pendingWildCardId = card.id;
    els.modalWild.classList.remove('hidden');
    return;
  }
  submitPlayCard(card.id, null);
}

async function submitPlayCard(cardId, chosenColor) {
  if (!appState.session || appState.actionBusy) return;
  appState.actionBusy = true;
  if (appState.room) renderRoom(appState.room);
  try {
    const { roomCode, token } = appState.session;
    const res = await apiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/play`, {
      method: 'POST',
      token,
      body: { cardId, chosenColor },
    });
    if (res.penalty && res.message) {
      // Toast will also show via SSE event; keep UX responsive if SSE slightly delayed
    }
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    appState.actionBusy = false;
    if (appState.room) renderRoom(appState.room);
  }
}

async function handleDrawCard() {
  if (!appState.session || appState.actionBusy) return;
  appState.actionBusy = true;
  if (appState.room) renderRoom(appState.room);
  try {
    const { roomCode, token } = appState.session;
    await apiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/draw`, {
      method: 'POST',
      token,
    });
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    appState.actionBusy = false;
    if (appState.room) renderRoom(appState.room);
  }
}

async function handleCallRuno() {
  if (!appState.session || appState.actionBusy) return;
  appState.actionBusy = true;
  if (appState.room) renderRoom(appState.room);
  try {
    const { roomCode, token } = appState.session;
    await apiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/runo`, {
      method: 'POST',
      token,
    });
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    appState.actionBusy = false;
    if (appState.room) renderRoom(appState.room);
  }
}

async function handleSendChat(ev) {
  ev.preventDefault();
  if (!appState.session) return;
  const text = els.inputChat.value.trim();
  if (!text) return;
  try {
    const { roomCode, token } = appState.session;
    els.inputChat.value = '';
    els.chatCounter.textContent = '0 / 240';
    await apiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/chat`, {
      method: 'POST',
      token,
      body: { text },
    });
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function confirmLeaveRoom() {
  const isPlaying = appState.room?.phase === 'playing';
  openConfirmModal(
    'Leave Room?',
    isPlaying
      ? 'A round is currently in progress. Leaving now will cancel the round for everyone with no winner.'
      : 'Are you sure you want to leave this room?',
    'Leave Room',
    async () => {
      if (!appState.session) return;
      const { roomCode, token } = appState.session;
      try {
        await apiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/leave`, {
          method: 'POST',
          token,
        });
      } catch {
        // Even if server already cleaned up, exit cleanly
      }
      clearSession();
      const url = new URL(window.location.href);
      url.searchParams.delete('room');
      window.history.replaceState({}, '', url);
      enterMenuView();
    }
  );
}

function confirmRemovePlayer(player) {
  const isPlaying = appState.room?.phase === 'playing';
  openConfirmModal(
    `Remove ${player.name}?`,
    isPlaying
      ? `Removing ${player.name} during a round will cancel the current round for everyone with no winner.`
      : `Remove ${player.name} from this room?`,
    'Remove Player',
    async () => {
      if (!appState.session) return;
      try {
        const { roomCode, token } = appState.session;
        await apiFetch(`/api/rooms/${encodeURIComponent(roomCode)}/remove`, {
          method: 'POST',
          token,
          body: { playerId: player.id },
        });
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  );
}

/* ---------- Modals & Clipboard ---------- */
function closeWildModal() {
  appState.pendingWildCardId = null;
  els.modalWild.classList.add('hidden');
}

function openConfirmModal(title, message, okLabel, onConfirm) {
  els.confirmTitle.textContent = title;
  els.confirmMessage.textContent = message;
  els.btnConfirmOk.textContent = okLabel;
  appState.confirmAction = onConfirm;
  els.modalConfirm.classList.remove('hidden');
}

function closeConfirmModal() {
  appState.confirmAction = null;
  els.modalConfirm.classList.add('hidden');
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg, 'success', 2200);
  } catch {
    showToast(`Copy manually: ${text}`, 'info', 4000);
  }
}

/* ---------- Event Listeners ---------- */
function bindEvents() {
  els.btnCreateRoom.addEventListener('click', handleCreateRoom);
  els.formMenu.addEventListener('submit', (ev) => {
    ev.preventDefault();
    handleJoinRoom();
  });
  els.inputRoomCode.addEventListener('input', () => {
    els.inputRoomCode.value = els.inputRoomCode.value.toUpperCase().replace(/[^A-F0-9]/g, '').slice(0, 6);
  });
  els.btnRefreshLobbies.addEventListener('click', refreshLobbies);
  els.btnDismissNotice.addEventListener('click', () => showMenuNotice(null));

  els.btnLobbyDeal.addEventListener('click', handleDeal);
  els.btnPlayAgain.addEventListener('click', handleDeal);
  els.btnDrawPile.addEventListener('click', handleDrawCard);
  els.btnDrawInline.addEventListener('click', handleDrawCard);
  els.btnCallRuno.addEventListener('click', handleCallRuno);
  els.btnLeaveRoom.addEventListener('click', confirmLeaveRoom);

  const copyCode = () => {
    if (appState.room) copyText(appState.room.code, `Room code ${appState.room.code} copied!`);
  };
  els.btnCopyCodeTop.addEventListener('click', copyCode);
  els.btnCopyCodeLobby.addEventListener('click', copyCode);
  els.btnCopyInvite.addEventListener('click', () => {
    if (!appState.room) return;
    const inviteUrl = `${window.location.origin}/?room=${appState.room.code}`;
    copyText(inviteUrl, 'Invite link copied!');
  });

  els.btnSound.addEventListener('click', () => {
    sound.toggle();
    updateSoundButton();
  });

  els.btnRules.addEventListener('click', () => els.modalRules.classList.remove('hidden'));
  els.btnRulesClose.addEventListener('click', () => els.modalRules.classList.add('hidden'));
  els.btnRulesDone.addEventListener('click', () => els.modalRules.classList.add('hidden'));
  els.modalRules.addEventListener('click', (ev) => {
    if (ev.target === els.modalRules) els.modalRules.classList.add('hidden');
  });

  els.btnWildClose.addEventListener('click', closeWildModal);
  els.btnWildCancel.addEventListener('click', closeWildModal);
  els.modalWild.addEventListener('click', (ev) => {
    if (ev.target === els.modalWild) closeWildModal();
  });
  for (const btn of els.wildColorBtns) {
    btn.addEventListener('click', () => {
      const cardId = appState.pendingWildCardId;
      const color = btn.dataset.color;
      closeWildModal();
      if (cardId && color) submitPlayCard(cardId, color);
    });
  }

  els.btnConfirmCancel.addEventListener('click', closeConfirmModal);
  els.modalConfirm.addEventListener('click', (ev) => {
    if (ev.target === els.modalConfirm) closeConfirmModal();
  });
  els.btnConfirmOk.addEventListener('click', async () => {
    const fn = appState.confirmAction;
    closeConfirmModal();
    if (fn) await fn();
  });

  els.btnSideToggle.addEventListener('click', () => {
    appState.sideOpen = !appState.sideOpen;
    updateSidePanelVisibility();
  });
  els.btnSideClose.addEventListener('click', () => {
    appState.sideOpen = false;
    updateSidePanelVisibility();
  });
  for (const tab of els.sideTabs) {
    tab.addEventListener('click', () => setActiveSideTab(tab.dataset.tab));
  }

  els.formChat.addEventListener('submit', handleSendChat);
  els.inputChat.addEventListener('input', () => {
    els.chatCounter.textContent = `${els.inputChat.value.length} / 240`;
  });

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (!els.modalWild.classList.contains('hidden')) closeWildModal();
      else if (!els.modalConfirm.classList.contains('hidden')) closeConfirmModal();
      else if (!els.modalRules.classList.contains('hidden')) els.modalRules.classList.add('hidden');
    }
  });
}

/* ---------- Bootstrap ---------- */
async function init() {
  bindEvents();
  updateSoundButton();

  const savedName = loadSavedName();
  if (savedName) els.inputName.value = savedName;

  const params = new URLSearchParams(window.location.search);
  const urlRoom = (params.get('room') || '').trim().toUpperCase();
  if (/^[A-F0-9]{6}$/.test(urlRoom)) {
    els.inputRoomCode.value = urlRoom;
  }

  // Attempt session restoration (tab sessionStorage first, then localStorage if unclaimed)
  let candidate = null;
  try {
    candidate = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    candidate = null;
  }

  if (!candidate) {
    try {
      const persisted = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (persisted && persisted.roomCode && persisted.token) {
        // If user opened an invite link to a DIFFERENT room, don't hijack them away from it
        const wantsOtherRoom = /^[A-F0-9]{6}$/.test(urlRoom) && urlRoom !== persisted.roomCode;
        if (!wantsOtherRoom) {
          const heldElsewhere = await isSessionHeldByAnotherTab(persisted.token);
          if (!heldElsewhere) {
            candidate = persisted;
          }
        }
      }
    } catch {
      candidate = null;
    }
  }

  if (candidate && candidate.roomCode && candidate.token) {
    try {
      const data = await apiFetch(`/api/rooms/${encodeURIComponent(candidate.roomCode)}`, {
        token: candidate.token,
      });
      saveSession(candidate);
      enterRoomView(candidate.roomCode);
      handleStateSnapshot(data.state);
      connectStream();
      return;
    } catch (err) {
      clearSession();
      enterMenuView(
        err.status === 404 || err.status === 401
          ? 'Your previous room is no longer available (it may have expired or the server restarted).'
          : null
      );
      return;
    }
  }

  enterMenuView();
  if (/^[A-F0-9]{6}$/.test(urlRoom)) {
    if (!els.inputName.value.trim()) els.inputName.focus();
    else els.btnJoinRoom.focus();
  }
}

init();
