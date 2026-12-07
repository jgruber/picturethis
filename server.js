/*
 * picturethis — phone-as-canvas Pictionary
 *
 * Multi-screen web app: a main-board big display + player phones. Players
 * take turns drawing on a canvas; the stroke mirrors in real-time onto the
 * board. Teams-and-scoring + hostless admin, patterned after showmedonttellme.
 *
 * Roles:
 *   board  — big display (lobby QR grid, drawer name, scores strip, mirrored
 *            canvas, hourglass)
 *   player — phone (slot picker, name + team, draw controls, settings drawer)
 *
 * Turn model:
 *   Rotation alternates teams round-robin through each team's joined roster.
 *   When a player becomes the active drawer, the hourglass resets to its
 *   configured duration and starts after a 2 s grace period so the drawer
 *   can brace. "Got it" from any phone awards +1 to the drawer's team and
 *   hands off to the next drawer; "Pass pen" hands off without scoring.
 *
 * Drawing protocol (unchanged, kept low-latency):
 *   draw:begin  { strokeId, color, width }   — reliable
 *   draw:points { strokeId, points: [[x,y]] } — volatile, one per rAF
 *   draw:end    { strokeId }                 — reliable
 */

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');

const PORT = parseInt(process.env.PORT || '3000', 10);
const DEFAULT_ROOM = 'DRAW';
const DEFAULT_PASSPHRASE = process.env.DRAW_DEFAULT_PASSPHRASE || 'draw';
const MAX_PLAYERS = 10;
const CARDS_FILE = path.join(__dirname, 'cards.json');
// Per-game pass budget shared across both teams. Keeps the "that card is
// impossible" escape hatch from being gamed into free re-rolls every turn.
const DEFAULT_SKIPS_PER_GAME = 2;
const MAX_SKIPS_PER_GAME = 10;
// Short-lived one-shot QR join tokens. The board mints one when it renders
// the lobby QRs; a scanning phone redeems it for the passphrase and never
// sees the plaintext on the screen. Tokens expire fast and burn on redeem.
const JOIN_TOKEN_TTL_MS = 10 * 60 * 1000;

// ---------- card deck ----------
// Loaded once at startup. Cards are tagged with a Pictionary-style category
// (Person/Place/Animal, Object, Action, Difficult, All-Play); the server
// pulls a random card per team turn, sends the subject privately to the
// active drawer, and keeps the category visible for everyone.
let CARD_DECK = { categories: {}, cards: [] };
function loadDeck() {
  try {
    const raw = JSON.parse(fs.readFileSync(CARDS_FILE, 'utf8'));
    CARD_DECK = {
      name: raw.name || 'Deck',
      categories: raw.categories || {},
      cards: (raw.cards || []).map((c, i) => ({
        id: c.id || `c${i}`,
        category: String(c.category || 'O'),
        subject: String(c.subject || '').trim(),
      })).filter((c) => c.subject),
    };
    console.log(`[picturethis] loaded ${CARD_DECK.cards.length} cards from cards.json`);
  } catch (e) {
    console.warn('[picturethis] could not load cards.json:', e.message);
    CARD_DECK = { categories: {}, cards: [] };
  }
}
loadDeck();

function categoryLabel(c) { return CARD_DECK.categories[c] || c; }

// 16-colour drawing palette the phone and board share. Keep the order and
// contents stable — swatches render in this order on the phone.
const PALETTE = [
  '#000000', '#ffffff', '#7f7f7f', '#c3c3c3',
  '#884400', '#ff6a00', '#ffd400', '#a3e635',
  '#22c55e', '#0ea5e9', '#2563eb', '#1e1b4b',
  '#7c3aed', '#ec4899', '#ef4444', '#f9a8d4',
];
const DEFAULT_COLOR = '#000000';
const DEFAULT_WIDTH = 6;
const MIN_WIDTH = 2;
const MAX_WIDTH = 48;
const MAX_STROKES_PER_ROOM = 2000;

// 16-colour team palette. Picked for contrast against the dark purple page
// gradient. Teams can pick any colour from here via the settings drawer.
const TEAM_PALETTE = [
  '#ef4444', '#f97316', '#f59e0b', '#eab308',
  '#84cc16', '#22c55e', '#10b981', '#14b8a6',
  '#06b6d4', '#0ea5e9', '#3b82f6', '#6366f1',
  '#8b5cf6', '#a855f7', '#ec4899', '#f43f5e',
];

// ---------- rooms ----------
const rooms = new Map();

function makePlayers(n) {
  return Array.from({ length: n }, (_, i) => ({
    slot: i,
    name: '',
    // Default teams alternate A / B so two-team games balance out of the box.
    teamId: i % 2 === 0 ? 'A' : 'B',
    joined: false,
    ready: false,
  }));
}

function makeTeams() {
  return [
    { id: 'A', name: 'Team A', score: 0, color: TEAM_PALETTE[0] },   // red
    { id: 'B', name: 'Team B', score: 0, color: TEAM_PALETTE[10] },  // blue
  ];
}

function newRoom(code) {
  const room = {
    code,
    passphrase: DEFAULT_PASSPHRASE,
    // lobby | drawing | turn-ended | over
    phase: 'lobby',
    numPlayers: 4,
    players: makePlayers(4),
    teams: makeTeams(),
    // The team currently drawing + guessing. Pass-pen stays within this team;
    // the team's turn only ends on Got-it, End-turn, or timer expiry. On a
    // team change we move to the first teammate who hasn't drawn recently.
    activeTeamId: null,
    activeSlot: null,
    // Per-team cursor into that team's roster — bumped on every teammate
    // hand-off so the pen cycles fairly within a team.
    teamCursors: { A: 0, B: 0 },
    // Pictionary standard turn length is 60s. Everything else scales from
    // this: the hourglass totalMs mirrors turnSeconds*1000 unless the player
    // explicitly overrides the hourglass duration in Settings.
    winTarget: 5,
    winner: null,
    turnSeconds: 60,
    // Pass-the-card budget shared by both teams for the whole game. A pass
    // keeps the clock running and swaps in a fresh card for the same drawer.
    skipsPerGame: DEFAULT_SKIPS_PER_GAME,
    skipsRemaining: DEFAULT_SKIPS_PER_GAME,
    // Per-turn archive (one entry per completed team turn): canvas size,
    // strokes, drawer, team, subject, outcome. Reset on every resetGame; the
    // board uses this to render the end-of-game gallery.
    history: [],
    // token -> { expiresAt }. Mints are passphrase-authenticated at the
    // board, redeems are one-shot and return the current passphrase.
    joinTokens: new Map(),
    // Ring buffer of host-impacting actions: [{ ts, action, slot, extra }].
    // Capped so we never leak memory on a long-lived room. Exposed to the
    // room's passphrase-holder via /api/rooms/:code/audit.
    auditLog: [],
    // Optional host-token feature. Off by default. When hostLocked is
    // true, destructive actions (resetGame, deleteRoom, setPassphrase,
    // startGame) require the socket to present hostToken.
    hostLocked: false,
    hostToken: null,
    message: null,
    // Pictionary card state. `drawPool` holds the shuffled card ids remaining
    // in the current "shoe"; when it empties, we reshuffle. `privateCard` is
    // the card currently held by the active drawer — subject travels only to
    // that one socket, never into publicState.
    drawPool: [],
    currentCategory: null,
    currentCategoryLabel: null,
    revealedCard: null, // last card's { category, subject } once the turn ends
    privateCard: null,
    // Drawing surface.
    canvas: { w: 1000, h: 1778 },
    canvasBg: '#ffffff',
    strokes: [],
    currentStroke: null,
    strokeCounter: 0,
    // Hourglass timer. Any joined player can enable/disable, configure,
    // start/pause/reset from the settings drawer. Also auto-starts 2s after
    // a new drawer takes the pen.
    timer: {
      // Enabled by default — Pictionary IS a timed game. Can be turned off
      // in Settings for free-draw / practice sessions.
      enabled: true,
      totalMs: 60_000,
      remainingMs: 60_000,
      running: false,
      endAt: null,
    },
  };
  rooms.set(code, room);
  return room;
}

function getRoom(code) {
  const c = (code || DEFAULT_ROOM).toUpperCase();
  return rooms.get(c) || newRoom(c);
}

function sanitizeCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
}

function connectedSlotsFor(room) {
  const out = new Set();
  const sockets = io && io.sockets && io.sockets.adapter.rooms.get(room.code);
  if (!sockets) return out;
  for (const sid of sockets) {
    const s = io.sockets.sockets.get(sid);
    if (!s) continue;
    if (s.data && s.data.role === 'player' && typeof s.data.slot === 'number') {
      out.add(s.data.slot);
    }
  }
  return out;
}

function publicState(room) {
  const connected = connectedSlotsFor(room);
  return {
    code: room.code,
    phase: room.phase,
    hasPassphrase: !!room.passphrase,
    numPlayers: room.numPlayers,
    players: room.players.map((p) => ({
      slot: p.slot,
      name: p.name,
      teamId: p.teamId,
      joined: p.joined,
      ready: p.ready,
      connected: connected.has(p.slot),
    })),
    teams: room.teams,
    activeTeamId: room.activeTeamId,
    activeSlot: room.activeSlot,
    // Only the category is public — the subject is the drawer's secret.
    currentCategory: room.currentCategory,
    currentCategoryLabel: room.currentCategoryLabel,
    // Last turn's revealed card (shown briefly on the board after Got-it/End).
    revealedCard: room.revealedCard,
    deckSize: CARD_DECK.cards.length,
    winTarget: room.winTarget,
    winner: room.winner,
    turnSeconds: room.turnSeconds,
    skipsPerGame: room.skipsPerGame,
    skipsRemaining: room.skipsRemaining,
    // Just the count during play; the board asks for the full gallery
    // on-demand so we don't rebroadcast megabytes every state tick.
    turnsPlayed: room.history.length,
    hostLocked: !!room.hostLocked,
    message: room.message,
    canvas: room.canvas,
    canvasBg: room.canvasBg,
    strokeCount: room.strokes.length,
    timer: timerSnapshot(room),
    palette: PALETTE,
    config: {
      minWidth: MIN_WIDTH,
      maxWidth: MAX_WIDTH,
      defaultColor: DEFAULT_COLOR,
      defaultWidth: DEFAULT_WIDTH,
      maxPlayers: MAX_PLAYERS,
      teamPalette: TEAM_PALETTE,
    },
  };
}

// ---------- express + sockets ----------
const app = express();
app.use(express.json());
app.use('/room-client', express.static(path.join(__dirname, 'node_modules/room-client-node/browser')));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/qr', async (req, res) => {
  const data = String(req.query.data || '');
  if (!data) return res.status(400).end('missing data');
  try {
    res.type('png');
    const buf = await QRCode.toBuffer(data, { width: 320, margin: 1, errorCorrectionLevel: 'M' });
    res.send(buf);
  } catch (e) {
    res.status(500).end(String(e));
  }
});

app.get('/healthz', (req, res) => res.json({ ok: true, rooms: [...rooms.keys()] }));

// Join-token mint. Board calls with the passphrase it already holds; we
// return a one-shot token the QR encodes as ?join=TOKEN. Redeem flow below
// swaps that back for the passphrase on the scanning phone.
function pruneJoinTokens(room) {
  const now = Date.now();
  for (const [t, entry] of room.joinTokens) {
    if (entry.expiresAt <= now) room.joinTokens.delete(t);
  }
}
// Returns true if the action is allowed under the current host-lock
// policy: either the room isn't locked, or this socket presented the
// correct host token. Silently ignores unauthorized calls — the client
// can inspect state.hostLocked to know whether to show the control.
function hostTokenOK(room, socket) {
  if (!room.hostLocked) return true;
  return socket.data && socket.data.hostToken === room.hostToken;
}

const AUDIT_LOG_CAP = 200;
function audit(room, action, extra) {
  if (!room.auditLog) room.auditLog = [];
  room.auditLog.push({
    ts: Date.now(),
    action: String(action),
    extra: extra ? { ...extra } : undefined,
  });
  if (room.auditLog.length > AUDIT_LOG_CAP) {
    room.auditLog.splice(0, room.auditLog.length - AUDIT_LOG_CAP);
  }
}

function mintJoinToken(room) {
  pruneJoinTokens(room);
  // 16 bytes → 22 chars base64url. Short enough to QR well, big enough to
  // make guessing a live token useless.
  const token = crypto.randomBytes(16).toString('base64url');
  room.joinTokens.set(token, { expiresAt: Date.now() + JOIN_TOKEN_TTL_MS });
  return { token, expiresAt: Date.now() + JOIN_TOKEN_TTL_MS, ttlMs: JOIN_TOKEN_TTL_MS };
}
app.post('/api/rooms/:code/joinToken', (req, res) => {
  const code = sanitizeCode(req.params.code);
  const room = rooms.get(code);
  if (!room) return res.status(404).json({ ok: false, error: 'not_found' });
  const supplied = String((req.body && req.body.passphrase) || '');
  if (room.passphrase !== supplied) {
    return res.status(403).json({ ok: false, error: 'passphrase_required' });
  }
  res.json({ ok: true, ...mintJoinToken(room) });
});
app.post('/api/rooms/:code/redeemJoinToken', (req, res) => {
  const code = sanitizeCode(req.params.code);
  const room = rooms.get(code);
  if (!room) return res.status(404).json({ ok: false, error: 'not_found' });
  const token = String((req.body && req.body.token) || '');
  pruneJoinTokens(room);
  const entry = room.joinTokens.get(token);
  if (!entry) return res.status(404).json({ ok: false, error: 'bad_or_expired_token' });
  room.joinTokens.delete(token);
  // Rooms without a passphrase still get a token flow — redeem simply
  // returns an empty string which the client stores (no-op).
  res.json({ ok: true, passphrase: room.passphrase || '' });
});

// Host-audit log: who did what and when. Protected by the room's
// passphrase so arbitrary visitors can't read it. Returned newest-last
// to mirror a usual tail-of-log reading order.
app.get('/api/rooms/:code/audit', (req, res) => {
  const code = sanitizeCode(req.params.code);
  const room = rooms.get(code);
  if (!room) return res.status(404).json({ ok: false, error: 'not_found' });
  const pass = String(req.query.passphrase || req.headers['x-passphrase'] || '');
  if (room.passphrase && room.passphrase !== pass) {
    return res.status(403).json({ ok: false, error: 'passphrase_required' });
  }
  res.json({ ok: true, code: room.code, entries: room.auditLog || [] });
});

// End-of-game drawing gallery. Returned only while the room is in the
// 'over' phase so a nosey client can't grab the subjects during play (the
// subject is on each entry because we show the word under each drawing).
app.get('/api/rooms/:code/gallery', (req, res) => {
  const code = sanitizeCode(req.params.code);
  const room = rooms.get(code);
  if (!room) return res.status(404).json({ ok: false, error: 'not_found' });
  if (room.phase !== 'over') return res.status(403).json({ ok: false, error: 'game_in_progress' });
  res.json({
    ok: true,
    code: room.code,
    canvas: room.canvas,
    canvasBg: room.canvasBg,
    winner: room.winner,
    turns: room.history,
  });
});

app.get('/api/rooms', (req, res) => {
  const list = [...rooms.values()].map((r) => ({
    code: r.code,
    phase: r.phase,
    numPlayers: r.numPlayers,
    playersJoined: r.players.slice(0, r.numPlayers).filter((p) => p.joined).length,
    hasPassphrase: !!r.passphrase,
    teams: r.teams.map((t) => ({ id: t.id, score: t.score })),
    strokeCount: r.strokes.length,
  }));
  list.sort((a, b) => a.code.localeCompare(b.code));
  res.json({ rooms: list });
});

app.post('/api/rooms', (req, res) => {
  const code = sanitizeCode(req.body && req.body.code);
  const passphrase = String((req.body && req.body.passphrase) || '').trim().slice(0, 64);
  if (!code) return res.status(400).json({ ok: false, error: 'code_required' });
  if (!passphrase) return res.status(400).json({ ok: false, error: 'passphrase_required' });
  if (rooms.has(code)) return res.status(409).json({ ok: false, error: 'already_exists' });
  const room = newRoom(code);
  room.passphrase = passphrase;
  res.json({ ok: true, code });
});

app.delete('/api/rooms/:code', (req, res) => {
  const code = sanitizeCode(req.params.code);
  const passphrase = String((req.body && req.body.passphrase) || req.headers['x-passphrase'] || '');
  if (!code) return res.status(400).json({ ok: false, error: 'code_required' });
  if (code === DEFAULT_ROOM) return res.status(400).json({ ok: false, error: 'cannot_delete_default_room' });
  const room = rooms.get(code);
  if (!room) return res.status(404).json({ ok: false, error: 'not_found' });
  if (room.passphrase !== passphrase) return res.status(403).json({ ok: false, error: 'passphrase_required' });
  cleanupRoom(room);
  io.to(code).emit('room_deleted', { code });
  io.in(code).disconnectSockets(true);
  rooms.delete(code);
  res.json({ ok: true });
});

const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 25000,
  pingTimeout: 20000,
  perMessageDeflate: false,
});

function broadcast(room) {
  io.to(room.code).emit('state', publicState(room));
}

function setMsg(room, msg, ttlMs = 2500) {
  room.message = msg;
  broadcast(room);
  if (!msg) return;
  setTimeout(() => {
    if (room.message === msg) {
      room.message = null;
      broadcast(room);
    }
  }, ttlMs);
}

function sanitizeColor(c) {
  const s = String(c || '').trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) return s;
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  return DEFAULT_COLOR;
}

function sanitizeWidth(w) {
  const n = Number(w);
  if (!isFinite(n)) return DEFAULT_WIDTH;
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, n));
}

function sanitizePoints(pts) {
  if (!Array.isArray(pts)) return [];
  const out = [];
  for (const p of pts) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const x = Number(p[0]), y = Number(p[1]);
    if (!isFinite(x) || !isFinite(y)) continue;
    out.push([Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))]);
    if (out.length >= 512) break;
  }
  return out;
}

function isActiveDrawer(room, slot, socket) {
  if (slot == null || slot !== room.activeSlot) return false;
  if (!socket || socket.data.role !== 'player' || socket.data.slot !== slot) return false;
  return true;
}

// ---------- hourglass timer ----------
function timerSnapshot(room) {
  const t = room.timer;
  return {
    enabled: t.enabled,
    totalMs: t.totalMs,
    remainingMs: t.running ? Math.max(0, (t.endAt || 0) - Date.now()) : t.remainingMs,
    running: t.running,
    endAt: t.running ? t.endAt : null,
    serverNow: Date.now(),
  };
}

function broadcastTimer(room) {
  io.to(room.code).emit('timer:state', timerSnapshot(room));
}

const timerDoneHandles = new Map();
function clearTimerDone(room) {
  const h = timerDoneHandles.get(room.code);
  if (h) { clearTimeout(h); timerDoneHandles.delete(room.code); }
}
function scheduleTimerDone(room) {
  clearTimerDone(room);
  const t = room.timer;
  if (!t.running || !t.endAt) return;
  const ms = Math.max(0, t.endAt - Date.now());
  const h = setTimeout(() => {
    timerDoneHandles.delete(room.code);
    if (!rooms.has(room.code)) return;
    const live = rooms.get(room.code);
    if (!live.timer.running) return;
    live.timer.running = false;
    live.timer.remainingMs = 0;
    live.timer.endAt = null;
    broadcastTimer(live);
    // Pictionary rule: if the timer runs out mid-draw, the team doesn't
    // score and the pen passes to the next team. Reveal the card first so
    // the board can show what they were trying to draw.
    if (live.phase === 'drawing' && live.activeTeamId != null) {
      endTeamTurn(live, "Time's up!", 'timeout');
    } else {
      broadcast(live);
    }
  }, ms);
  timerDoneHandles.set(room.code, h);
}

// 2-second grace between taking the pen and the hourglass starting.
const TURN_START_DELAY_MS = 2000;
const turnTimerHandles = new Map();

function cancelTurnTimer(room) {
  const h = turnTimerHandles.get(room.code);
  if (h) { clearTimeout(h); turnTimerHandles.delete(room.code); }
  if (room.timer.running) {
    room.timer.running = false;
    room.timer.endAt = null;
    room.timer.remainingMs = room.timer.totalMs;
    clearTimerDone(room);
    broadcastTimer(room);
  }
}

function armTurnTimer(room) {
  if (!room.timer.enabled) return;
  if (room.timer.running) clearTimerDone(room);
  room.timer.running = false;
  room.timer.endAt = null;
  room.timer.remainingMs = room.timer.totalMs;
  broadcastTimer(room);

  const prev = turnTimerHandles.get(room.code);
  if (prev) clearTimeout(prev);
  const h = setTimeout(() => {
    turnTimerHandles.delete(room.code);
    if (!rooms.has(room.code)) return;
    const live = rooms.get(room.code);
    if (!live.timer.enabled) return;
    if (live.activeSlot == null) return;
    live.timer.remainingMs = live.timer.totalMs;
    live.timer.running = true;
    live.timer.endAt = Date.now() + live.timer.remainingMs;
    scheduleTimerDone(live);
    broadcastTimer(live);
  }, TURN_START_DELAY_MS);
  turnTimerHandles.set(room.code, h);
}

// ---------- team / turn rotation ----------
// Pictionary-style: the HOURGLASS measures a whole TEAM's turn. Within that
// team's turn the pen can be passed between teammates (teacher-and-student
// style, if they want), but the clock keeps running. Only three things end
// a team's turn: Got-it (+1, next team up), explicit End-turn, or the
// hourglass hitting zero.
function joinedActivePlayers(room) {
  return room.players.slice(0, room.numPlayers).filter((p) => p.joined && p.ready);
}

function teamRoster(room, teamId) {
  return joinedActivePlayers(room).filter((p) => p.teamId === teamId).map((p) => p.slot);
}

function teamsWithPlayers(room) {
  return room.teams.filter((t) => teamRoster(room, t.id).length > 0);
}

function teamForSlot(room, slot) {
  if (slot == null) return null;
  const p = room.players[slot];
  if (!p) return null;
  return room.teams.find((t) => t.id === p.teamId) || null;
}

function nextTeamId(room, fromTeamId) {
  const avail = teamsWithPlayers(room);
  if (!avail.length) return null;
  if (fromTeamId == null) return avail[0].id;
  const i = avail.findIndex((t) => t.id === fromTeamId);
  // Cycle through teams-with-players so a team with no joined players is
  // skipped automatically rather than blocking the rotation.
  return avail[(i + 1) % avail.length].id;
}

// Pick the next teammate for `teamId`, honouring teamCursors so the pen
// cycles fairly. Returns a slot, or null if the team has no players.
function pickTeammate(room, teamId) {
  const roster = teamRoster(room, teamId);
  if (!roster.length) return null;
  const cur = room.teamCursors[teamId] | 0;
  const slot = roster[cur % roster.length];
  room.teamCursors[teamId] = (cur + 1) % roster.length;
  return slot;
}

// Within a team: hand the pen to another teammate without ending the team's
// turn or touching the hourglass. Returns the new slot, or null if there
// is no other teammate to pass to.
function passWithinTeam(room) {
  if (room.activeTeamId == null) return null;
  const roster = teamRoster(room, room.activeTeamId);
  if (roster.length <= 1) return null;
  const idx = roster.indexOf(room.activeSlot);
  const next = roster[(idx + 1) % roster.length];
  room.activeSlot = next;
  return next;
}

// ---------- deck helpers ----------
function shuffleDrawPool(room) {
  const ids = CARD_DECK.cards.map((c) => c.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  room.drawPool = ids;
}
function drawNextCard(room) {
  if (!CARD_DECK.cards.length) return null;
  if (!room.drawPool.length) shuffleDrawPool(room);
  if (!room.drawPool.length) return null;
  const id = room.drawPool.shift();
  return CARD_DECK.cards.find((c) => c.id === id) || drawNextCard(room);
}
function sendPrivateCardTo(room, slot) {
  if (!room.privateCard || slot == null) return;
  const sockets = io.sockets.adapter.rooms.get(room.code);
  if (!sockets) return;
  for (const sid of sockets) {
    const s = io.sockets.sockets.get(sid);
    if (!s) continue;
    if (s.data && s.data.role === 'player' && s.data.slot === slot) {
      s.emit('card:private', room.privateCard);
    }
  }
}

// ---------- game lifecycle ----------
// Start a new TEAM turn: a team becomes active, a teammate picks up the pen,
// canvas is cleared, a fresh card is dealt to the drawer, the hourglass is
// armed (with its 2 s pre-roll).
function startTeamTurn(room, teamId) {
  if (teamId == null) { room.activeTeamId = null; room.activeSlot = null; return; }
  room.activeTeamId = teamId;
  room.activeSlot = pickTeammate(room, teamId);
  room.phase = 'drawing';
  room.strokes = [];
  room.currentStroke = null;
  room.revealedCard = null;
  // Deal a card privately to the active drawer. Everyone else only sees the
  // category; the subject is the drawer's secret until the turn ends.
  const card = drawNextCard(room);
  if (card) {
    room.privateCard = { id: card.id, category: card.category, subject: card.subject };
    room.currentCategory = card.category;
    room.currentCategoryLabel = categoryLabel(card.category);
  } else {
    room.privateCard = null;
    room.currentCategory = null;
    room.currentCategoryLabel = null;
  }
  io.to(room.code).emit('canvas:cleared');
  armTurnTimer(room);
  broadcast(room);
  sendPrivateCardTo(room, room.activeSlot);
}

// End the current team's turn. Reveals the card to everyone (so the losing
// team can see what they missed) and clears private state.
function revealAndClearCard(room) {
  if (room.privateCard) {
    room.revealedCard = { category: room.privateCard.category, subject: room.privateCard.subject };
  }
  room.privateCard = null;
  room.currentCategory = null;
  room.currentCategoryLabel = null;
}

// Snapshot the just-finished turn (strokes + card + drawer + outcome) into
// the room's history so the board can offer a "download drawings" gallery
// at game end. Keeps the full stroke list — a Pictionary turn tops out at
// MAX_STROKES_PER_ROOM strokes so cost is bounded.
function archiveTurn(room, outcome) {
  if (!room.revealedCard) return;
  const drawer = (room.players[room.activeSlot] || {});
  const team = room.teams.find((t) => t.id === room.activeTeamId);
  room.history.push({
    index: room.history.length + 1,
    ts: Date.now(),
    outcome,
    drawerSlot: room.activeSlot,
    drawerName: drawer.name || (room.activeSlot != null ? `Player ${room.activeSlot + 1}` : '?'),
    teamId: team ? team.id : null,
    teamName: team ? team.name : null,
    teamColor: team ? team.color : null,
    category: room.revealedCard.category,
    categoryLabel: categoryLabel(room.revealedCard.category),
    subject: room.revealedCard.subject,
    canvas: { w: room.canvas.w, h: room.canvas.h },
    canvasBg: room.canvasBg,
    strokes: room.strokes.map((s) => ({
      color: s.color, width: s.width,
      // Shallow-copy points so later game state can't mutate history.
      points: s.points.map((p) => [p[0], p[1]]),
    })),
  });
}

// Shared "team turn over" path. Reveals the card, drops to turn-ended for
// 2.5 s so everyone can read the word on the board, then advances.
const TURN_END_LINGER_MS = 2500;
function endTeamTurn(room, bannerMsg, outcome = 'ended') {
  if (room.currentStroke) finalizeCurrentStroke(room);
  cancelTurnTimer(room);
  revealAndClearCard(room);
  archiveTurn(room, outcome);
  room.phase = 'turn-ended';
  if (bannerMsg) setMsg(room, bannerMsg, TURN_END_LINGER_MS);
  else broadcast(room);
  const code = room.code;
  setTimeout(() => {
    if (!rooms.has(code)) return;
    const live = rooms.get(code);
    if (live.phase !== 'turn-ended') return;
    const nextId = nextTeamId(live, live.activeTeamId);
    startTeamTurn(live, nextId);
  }, TURN_END_LINGER_MS);
}

function endGameIfWon(room) {
  const winner = room.teams.find((t) => t.score >= room.winTarget);
  if (!winner) return false;
  room.winner = { teamId: winner.id, teamName: winner.name, score: winner.score };
  room.phase = 'over';
  room.activeTeamId = null;
  room.activeSlot = null;
  cancelTurnTimer(room);
  setMsg(room, `${winner.name} wins with ${winner.score}!`, 8000);
  return true;
}

function resetGame(room) {
  cancelTurnTimer(room);
  room.phase = 'lobby';
  room.activeTeamId = null;
  room.activeSlot = null;
  room.teamCursors = { A: 0, B: 0 };
  room.strokes = [];
  room.currentStroke = null;
  room.winner = null;
  room.teams.forEach((t) => { t.score = 0; });
  room.drawPool = [];
  room.privateCard = null;
  room.revealedCard = null;
  room.currentCategory = null;
  room.currentCategoryLabel = null;
  room.skipsRemaining = room.skipsPerGame;
  room.history = [];
  io.to(room.code).emit('canvas:cleared');
}

function cleanupRoom(room) {
  cancelTurnTimer(room);
  clearTimerDone(room);
}

function finalizeCurrentStroke(room) {
  const cur = room.currentStroke;
  if (!cur) return;
  room.currentStroke = null;
  if (!cur.points.length) return;
  room.strokes.push(cur);
  if (room.strokes.length > MAX_STROKES_PER_ROOM) {
    room.strokes.splice(0, room.strokes.length - MAX_STROKES_PER_ROOM);
  }
}

// ---------- socket handlers ----------
io.on('connection', (socket) => {
  socket.data.room = null;
  socket.data.role = null;
  socket.data.slot = null;

  socket.on('disconnect', () => {
    const code = socket.data.room;
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    if (room.currentStroke && room.activeSlot === socket.data.slot) {
      finalizeCurrentStroke(room);
    }
    setImmediate(() => broadcast(room));
  });

  socket.on('join', ({ code, role, slot, passphrase }, cb) => {
    const wanted = (code || DEFAULT_ROOM).toUpperCase();
    const existing = rooms.get(wanted);
    if (!existing) {
      if (cb) cb({ ok: false, error: 'room_not_found', code: wanted });
      return;
    }
    const supplied = String(passphrase || '');
    if (existing.passphrase !== supplied) {
      if (cb) cb({ ok: false, error: 'passphrase_required', code: wanted });
      return;
    }
    const room = existing;
    socket.join(room.code);
    socket.data.room = room.code;
    socket.data.role = role;
    socket.data.slot = typeof slot === 'number' ? slot : null;
    if (cb) cb({ ok: true, code: room.code });

    socket.emit('state', publicState(room));
    socket.emit('canvas:snapshot', {
      canvas: room.canvas,
      canvasBg: room.canvasBg,
      strokes: room.strokes,
      currentStroke: room.currentStroke,
    });
    // If this socket is the active drawer reconnecting mid-turn, resend
    // their private card so they can keep drawing without losing the word.
    if (role === 'player' && socket.data.slot != null
        && socket.data.slot === room.activeSlot && room.privateCard) {
      socket.emit('card:private', room.privateCard);
    }
    broadcast(room);
  });

  function roomIfPlayer() {
    const room = rooms.get(socket.data.room);
    if (!room) return null;
    const slot = socket.data.slot;
    const pl = typeof slot === 'number' ? room.players[slot] : null;
    return pl && pl.joined ? room : null;
  }

  // ---------- player lobby actions ----------
  socket.on('player:setName', ({ slot, name }) => {
    const room = rooms.get(socket.data.room);
    if (!room) return;
    const n = Math.max(0, Math.min(room.numPlayers - 1, Number(slot) || 0));
    const p = room.players[n];
    if (!p) return;
    p.name = String(name || '').slice(0, 24);
    p.joined = true;
    socket.data.slot = n;
    broadcast(room);
  });

  socket.on('player:ready', ({ slot, ready }) => {
    const room = rooms.get(socket.data.room);
    if (!room) return;
    const n = Math.max(0, Math.min(room.numPlayers - 1, Number(slot) || 0));
    const p = room.players[n];
    if (!p) return;
    p.ready = !!ready;
    p.joined = true;
    broadcast(room);
  });

  socket.on('player:setTeam', ({ slot, teamId }) => {
    const room = rooms.get(socket.data.room);
    if (!room) return;
    const n = Math.max(0, Math.min(room.numPlayers - 1, Number(slot) || 0));
    const p = room.players[n];
    if (!p) return;
    if (!room.teams.some((t) => t.id === teamId)) return;
    p.teamId = teamId;
    broadcast(room);
  });

  // ---------- host-ish settings (any joined player) ----------
  socket.on('host:setNumPlayers', ({ numPlayers }) => {
    const room = roomIfPlayer();
    if (!room) return;
    if (room.phase !== 'lobby') return;
    const n = Math.max(2, Math.min(MAX_PLAYERS, Number(numPlayers) || 4));
    if (n === room.numPlayers) return;
    const prev = room.players;
    room.numPlayers = n;
    room.players = Array.from({ length: n }, (_, i) => prev[i] || {
      slot: i, name: '', teamId: i % 2 === 0 ? 'A' : 'B', joined: false, ready: false,
    });
    broadcast(room);
  });

  socket.on('host:setTurnSeconds', ({ seconds }) => {
    const room = roomIfPlayer();
    if (!room) return;
    const s = Math.max(15, Math.min(600, Number(seconds) || 60));
    room.turnSeconds = s;
    // Also keep the hourglass default length in sync — turn length and
    // hourglass duration are the same concept here.
    room.timer.totalMs = s * 1000;
    if (!room.timer.running) room.timer.remainingMs = room.timer.totalMs;
    broadcastTimer(room);
    broadcast(room);
  });

  socket.on('host:setWinTarget', ({ target }) => {
    const room = roomIfPlayer();
    if (!room) return;
    room.winTarget = Math.max(1, Math.min(100, Number(target) || 5));
    broadcast(room);
  });

  // Pass-the-card budget for the whole game. Edited in Settings; takes
  // effect immediately. If the new cap is higher than what's remaining,
  // we top the budget up to the new cap; if lower, we clamp down so the
  // in-game counter can't exceed the fresh ceiling.
  socket.on('host:setSkipsPerGame', ({ count }) => {
    const room = roomIfPlayer();
    if (!room) return;
    const n = Math.max(0, Math.min(MAX_SKIPS_PER_GAME, Number(count) || 0));
    const delta = n - room.skipsPerGame;
    room.skipsPerGame = n;
    room.skipsRemaining = Math.max(0, Math.min(n, room.skipsRemaining + delta));
    broadcast(room);
  });

  // Drawer passes an impossible card. Deals a fresh one for the same drawer
  // without ending the turn or touching the hourglass. Consumes one from the
  // shared budget.
  socket.on('player:skipCard', (_, cb) => {
    const room = rooms.get(socket.data.room);
    if (!room) { if (cb) cb({ ok: false, error: 'no_room' }); return; }
    if (room.phase !== 'drawing') { if (cb) cb({ ok: false, error: 'not_drawing' }); return; }
    if (!isActiveDrawer(room, socket.data.slot, socket)) {
      if (cb) cb({ ok: false, error: 'not_your_turn' });
      return;
    }
    if (room.skipsRemaining <= 0) {
      if (cb) cb({ ok: false, error: 'no_skips_left' });
      setMsg(room, 'No passes left for this game.', 2500);
      broadcast(room);
      return;
    }
    // Clear any in-flight stroke so the new subject gets a fresh canvas.
    if (room.currentStroke) finalizeCurrentStroke(room);
    room.strokes = [];
    io.to(room.code).emit('canvas:cleared');
    const card = drawNextCard(room);
    if (!card) {
      if (cb) cb({ ok: false, error: 'deck_empty' });
      return;
    }
    room.skipsRemaining -= 1;
    room.privateCard = { id: card.id, category: card.category, subject: card.subject };
    room.currentCategory = card.category;
    room.currentCategoryLabel = categoryLabel(card.category);
    const left = room.skipsRemaining;
    setMsg(room, `Pass used — ${left} ${left === 1 ? 'pass' : 'passes'} left.`, 2200);
    broadcast(room);
    sendPrivateCardTo(room, room.activeSlot);
    if (cb) cb({ ok: true, remaining: room.skipsRemaining });
  });

  socket.on('host:setTeamName', ({ teamId, name }) => {
    const room = roomIfPlayer();
    if (!room) return;
    // Team identity is lobby-only, matching the client's disabled-input gate.
    // Renaming mid-round would confuse the scoreboard and the message strip.
    if (room.phase !== 'lobby') return;
    const t = room.teams.find((x) => x.id === teamId);
    if (!t) return;
    t.name = String(name || '').slice(0, 24) || t.id;
    broadcast(room);
  });

  socket.on('host:setTeamColor', ({ teamId, color }) => {
    const room = roomIfPlayer();
    if (!room) return;
    if (room.phase !== 'lobby') return;
    const t = room.teams.find((x) => x.id === teamId);
    if (!t) return;
    // Only accept from the published palette so no arbitrary CSS slips in.
    if (!TEAM_PALETTE.includes(color)) return;
    t.color = color;
    broadcast(room);
  });

  socket.on('host:setPassphrase', ({ passphrase }, cb) => {
    const room = roomIfPlayer();
    if (!room) { if (cb) cb({ ok: false, error: 'not_a_player' }); return; }
    if (!hostTokenOK(room, socket)) { if (cb) cb({ ok: false, error: 'host_locked' }); return; }
    const pp = String(passphrase || '').trim().slice(0, 64);
    if (!pp) { if (cb) cb({ ok: false, error: 'Passphrase cannot be empty.' }); return; }
    room.passphrase = pp;
    audit(room, 'setPassphrase', { by: socket.data.slot });
    broadcast(room);
    if (cb) cb({ ok: true });
  });

  socket.on('host:deleteRoom', (_, cb) => {
    const room = roomIfPlayer();
    if (!room) { if (cb) cb({ ok: false, error: 'not_a_player' }); return; }
    if (!hostTokenOK(room, socket)) { if (cb) cb({ ok: false, error: 'host_locked' }); return; }
    if (room.code === DEFAULT_ROOM) {
      if (cb) cb({ ok: false, error: 'cannot_delete_default_room' });
      return;
    }
    const code = room.code;
    audit(room, 'deleteRoom', { by: socket.data.slot });
    cleanupRoom(room);
    io.to(code).emit('room_deleted', { code });
    rooms.delete(code);
    if (cb) cb({ ok: true });
    setTimeout(() => { io.in(code).disconnectSockets(true); }, 50);
  });

  // ---------- game control ----------
  socket.on('host:startGame', (_, cb) => {
    const room = roomIfPlayer();
    if (!room) { if (cb) cb({ ok: false, error: 'not_a_player' }); return; }
    const joined = joinedActivePlayers(room);
    if (!joined.length) { if (cb) cb({ ok: false, error: 'no_players' }); return; }
    if (teamsWithPlayers(room).length < 1) {
      if (cb) cb({ ok: false, error: 'no_teams' }); return;
    }
    room.teams.forEach((t) => { t.score = 0; });
    room.teamCursors = { A: 0, B: 0 };
    room.winner = null;
    audit(room, 'startGame', { by: socket.data.slot });
    const first = teamsWithPlayers(room)[0];
    startTeamTurn(room, first ? first.id : null);
    if (cb) cb({ ok: true });
  });

  // Jump to a specific player. If they're on the other team, that team
  // takes over (fresh hourglass). If they're on the active team, this is
  // a within-team hand-off (hourglass unchanged).
  socket.on('host:setActive', ({ slot }) => {
    const room = roomIfPlayer();
    if (!room) return;
    if (room.phase === 'over') return;
    const n = Number(slot);
    const pl = room.players[n];
    if (!pl || !pl.joined) return;
    if (room.currentStroke) finalizeCurrentStroke(room);
    if (pl.teamId === room.activeTeamId && room.phase === 'drawing') {
      // Teammate hand-off — keep the clock, the canvas and the card.
      room.activeSlot = n;
      broadcast(room);
      sendPrivateCardTo(room, n);
    } else {
      // Different team (or coming from lobby / over): start a new team turn.
      startTeamTurn(room, pl.teamId);
    }
  });

  // End this team's turn WITHOUT scoring — like the hourglass ran out.
  // Goes directly to the next team.
  socket.on('host:nextTurn', () => {
    const room = roomIfPlayer();
    if (!room) return;
    if (room.phase === 'over' || room.phase === 'lobby') return;
    if (room.currentStroke) finalizeCurrentStroke(room);
    revealAndClearCard(room);
    const nextId = nextTeamId(room, room.activeTeamId);
    startTeamTurn(room, nextId);
  });

  socket.on('host:endTurn', () => {
    const room = roomIfPlayer();
    if (!room) return;
    if (room.phase !== 'drawing') return;
    endTeamTurn(room, 'Turn ended.', 'ended');
  });

  socket.on('host:resetGame', () => {
    const room = roomIfPlayer();
    if (!room) return;
    if (!hostTokenOK(room, socket)) return;
    audit(room, 'resetGame', { by: socket.data.slot });
    resetGame(room);
    broadcast(room);
  });

  // Mint a host token and lock the room. The caller stores the token in
  // localStorage; the socket records it so it keeps working across
  // reconnects for that same client. Any player can call this once; only
  // the token-holder can unlock (or an operator can tear the room down).
  socket.on('host:lockToHost', (_, cb) => {
    const room = roomIfPlayer();
    if (!room) { if (cb) cb({ ok: false, error: 'not_a_player' }); return; }
    if (room.hostLocked) {
      if (cb) cb({ ok: false, error: 'already_locked' });
      return;
    }
    room.hostToken = crypto.randomBytes(16).toString('hex');
    room.hostLocked = true;
    socket.data.hostToken = room.hostToken;
    audit(room, 'lockToHost', { by: socket.data.slot });
    broadcast(room);
    if (cb) cb({ ok: true, hostToken: room.hostToken });
  });

  socket.on('host:unlockFromHost', ({ hostToken } = {}, cb) => {
    const room = roomIfPlayer();
    if (!room) { if (cb) cb({ ok: false, error: 'not_a_player' }); return; }
    if (!room.hostLocked) { if (cb) cb({ ok: true }); return; }
    if (String(hostToken || '') !== room.hostToken) {
      if (cb) cb({ ok: false, error: 'bad_host_token' });
      return;
    }
    room.hostLocked = false;
    room.hostToken = null;
    audit(room, 'unlockFromHost', { by: socket.data.slot });
    broadcast(room);
    if (cb) cb({ ok: true });
  });

  // Attach a stored host token to this socket. Called by the client on
  // (re)connect so the server knows this is the host without re-prompting.
  socket.on('player:presentHostToken', ({ hostToken } = {}) => {
    const room = rooms.get(socket.data.room);
    if (!room || !room.hostLocked) return;
    if (String(hostToken || '') === room.hostToken) {
      socket.data.hostToken = hostToken;
    }
  });

  // Team guessed the picture — +1 to that team, reveal the card, next team's turn.
  socket.on('player:gotIt', () => {
    const room = roomIfPlayer();
    if (!room) return;
    if (room.phase !== 'drawing') return;
    const team = teamForSlot(room, room.activeSlot);
    if (team) team.score += 1;
    if (endGameIfWon(room)) { revealAndClearCard(room); broadcast(room); return; }
    endTeamTurn(room, `${team ? team.name : 'Team'} got it!`, 'got');
  });

  // Pictionary pass-pen: TEAMMATE ONLY. Hourglass keeps running.
  socket.on('player:passTurn', (_, cb) => {
    const room = rooms.get(socket.data.room);
    if (!room) return;
    const slot = socket.data.slot;
    if (!isActiveDrawer(room, slot, socket)) {
      if (cb) cb({ ok: false, error: 'not_your_turn' });
      return;
    }
    if (room.currentStroke) finalizeCurrentStroke(room);
    const next = passWithinTeam(room);
    if (next == null) {
      if (cb) cb({ ok: false, error: 'no_teammate' });
      setMsg(room, 'No teammate to pass to — tap End turn to give the other team the pen.', 3200);
      return;
    }
    broadcast(room);
    // Same team keeps the same card; just privately mirror it to the new drawer.
    sendPrivateCardTo(room, next);
    if (cb) cb({ ok: true, next });
  });

  // ---------- hourglass controls (settings drawer) ----------
  socket.on('timer:setEnabled', ({ enabled }) => {
    const room = roomIfPlayer();
    if (!room) return;
    room.timer.enabled = !!enabled;
    broadcastTimer(room);
    broadcast(room);
  });
  socket.on('timer:configure', ({ totalMs }) => {
    const room = roomIfPlayer();
    if (!room) return;
    const t = Math.max(1000, Math.min(180 * 60 * 1000, Number(totalMs) || 0));
    room.timer.totalMs = t;
    if (!room.timer.running) room.timer.remainingMs = t;
    broadcastTimer(room);
    broadcast(room);
  });
  socket.on('timer:start', () => {
    const room = roomIfPlayer();
    if (!room) return;
    const t = room.timer;
    if (t.running) return;
    if (t.remainingMs <= 0) t.remainingMs = t.totalMs;
    t.running = true;
    t.endAt = Date.now() + t.remainingMs;
    scheduleTimerDone(room);
    broadcastTimer(room);
  });
  socket.on('timer:pause', () => {
    const room = roomIfPlayer();
    if (!room) return;
    const t = room.timer;
    if (!t.running) return;
    t.remainingMs = Math.max(0, (t.endAt || 0) - Date.now());
    t.running = false;
    t.endAt = null;
    clearTimerDone(room);
    broadcastTimer(room);
  });
  socket.on('timer:reset', () => {
    const room = roomIfPlayer();
    if (!room) return;
    const t = room.timer;
    t.running = false;
    t.remainingMs = t.totalMs;
    t.endAt = null;
    clearTimerDone(room);
    broadcastTimer(room);
  });

  // ---------- drawing protocol ----------
  socket.on('draw:canvas', ({ w, h }) => {
    const room = getRoom(socket.data.room);
    if (!isActiveDrawer(room, socket.data.slot, socket)) return;
    const W = Math.max(50, Math.min(4000, Number(w) || 0));
    const H = Math.max(50, Math.min(4000, Number(h) || 0));
    if (!W || !H) return;
    // Once the drawer has laid down any ink this turn, freeze the aspect so
    // a mid-turn phone rotation can't suddenly re-flow the board + guesser
    // mirrors. The drawer still gets their own live resize locally; the
    // server just stops broadcasting a new aspect so remote renderers hold
    // what they had.
    if (room.strokes.length || room.currentStroke) return;
    if (room.canvas.w === W && room.canvas.h === H) return;
    room.canvas = { w: W, h: H };
    io.to(room.code).emit('canvas:size', room.canvas);
    broadcast(room);
  });

  socket.on('draw:setBg', ({ color }) => {
    const room = getRoom(socket.data.room);
    if (!isActiveDrawer(room, socket.data.slot, socket)) return;
    const c = sanitizeColor(color);
    if (room.canvasBg === c) return;
    room.canvasBg = c;
    io.to(room.code).emit('canvas:bg', { color: c });
    broadcast(room);
  });

  socket.on('draw:begin', ({ strokeId, color, width }) => {
    const room = getRoom(socket.data.room);
    const slot = socket.data.slot;
    if (!isActiveDrawer(room, slot, socket)) return;
    if (room.currentStroke) finalizeCurrentStroke(room);
    const id = (typeof strokeId === 'string' && strokeId.length < 40)
      ? strokeId : `s${++room.strokeCounter}`;
    const stroke = {
      id, slot,
      color: sanitizeColor(color),
      width: sanitizeWidth(width),
      points: [],
    };
    room.currentStroke = stroke;
    socket.to(room.code).emit('draw:begin', { id, slot, color: stroke.color, width: stroke.width });
  });

  socket.on('draw:points', ({ strokeId, points }) => {
    const room = getRoom(socket.data.room);
    const slot = socket.data.slot;
    if (!isActiveDrawer(room, slot, socket)) return;
    const cur = room.currentStroke;
    if (!cur) return;
    if (strokeId && strokeId !== cur.id) return;
    const pts = sanitizePoints(points);
    if (!pts.length) return;
    const roomPointsLeft = 8000 - cur.points.length;
    if (roomPointsLeft > 0) {
      for (let i = 0; i < pts.length && i < roomPointsLeft; i++) cur.points.push(pts[i]);
    }
    socket.volatile.to(room.code).emit('draw:points', { id: cur.id, points: pts });
  });

  socket.on('draw:end', ({ strokeId }) => {
    const room = getRoom(socket.data.room);
    const slot = socket.data.slot;
    if (!isActiveDrawer(room, slot, socket)) return;
    const cur = room.currentStroke;
    if (!cur) return;
    if (strokeId && strokeId !== cur.id) return;
    finalizeCurrentStroke(room);
    socket.to(room.code).emit('draw:end', { id: cur.id });
  });

  socket.on('draw:clear', () => {
    const room = getRoom(socket.data.room);
    const slot = socket.data.slot;
    if (!isActiveDrawer(room, slot, socket)) return;
    room.strokes = [];
    room.currentStroke = null;
    io.to(room.code).emit('canvas:cleared');
    broadcast(room);
  });

  socket.on('draw:undo', () => {
    const room = getRoom(socket.data.room);
    const slot = socket.data.slot;
    if (!isActiveDrawer(room, slot, socket)) return;
    if (room.currentStroke) {
      room.currentStroke = null;
      io.to(room.code).emit('canvas:drop_current');
    } else if (room.strokes.length) {
      const removed = room.strokes.pop();
      io.to(room.code).emit('canvas:undo', { id: removed.id });
    }
    broadcast(room);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    getRoom(DEFAULT_ROOM);
    console.log(`[picturethis] listening on http://localhost:${PORT}`);
    console.log(`[picturethis] default room code: ${DEFAULT_ROOM}`);
  });
}

module.exports = { app, server, io, rooms, getRoom, PALETTE, TEAM_PALETTE };
