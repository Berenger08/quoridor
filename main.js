// main.js — verbindt de spelregels (game.js) met scherm en netwerk.
//
// Netwerk-model: "host is de baas". De host bewaart de échte spelstand. Wie een
// zet wil doen stuurt die als verzoek naar de host; de host controleert hem,
// voert hem uit en stuurt de nieuwe stand naar iedereen. Zo lopen de borden
// nooit uit elkaar, en na een korte verbindingsval stuurt de host gewoon de
// stand opnieuw. Dit werkt met 2 én 4 spelers via één "ster" naar de host.

import {
  newGame,
  pawnMoves,
  canPlaceWall,
  applyMove,
  reachedGoal,
  PLAYER_NAMES,
} from './game.js';

// ── Toestand ────────────────────────────────────────────────────────────────
let state = newGame();
let config = { size: 9, players: 2 }; // gekozen in de lobby (host bepaalt)
let netMode = null;   // 'local' of 'online'
let isHost = false;
let myPlayer = 0;
let inputMode = 'move';
let orient = 'h';
let lastMove = null;  // {kind, player, to?/wall?} — voor het oplichten
let previewEl = null;

// PeerJS
let peer = null;
let conn = null;               // client: de verbinding met de host
let slots = [];                // host: slots[i] = { conn, token } per meespeler
let hostId = null;             // client: peer-id van de host
let reconnectDelay = 1000;     // client: oplopende wachttijd bij herverbinden
let leaving = false;

const EMOJIS = ['👍', '😄', '😅', '😮', '🔥', '🎉', '😤', '🤯'];
const FLIP_DEG = [0, 180, 270, 90]; // hoe elke speler het bord gedraaid ziet

const $ = (id) => document.getElementById(id);
const boardEl = $('board');
const statusEl = $('status');

// Een vast kenmerk per apparaat, zodat de host je na een herverbinding weer
// aan dezelfde kleur koppelt.
function myToken() {
  let t = sessionStorage.getItem('quoridor-token');
  if (!t) {
    t = 'p' + Math.floor(performance.now()).toString(36) + Math.floor(performance.now() * 7 % 1e6).toString(36);
    sessionStorage.setItem('quoridor-token', t);
  }
  return t;
}

// ── Wie mag er nu? ────────────────────────────────────────────────────────────
function controllingPlayer() {
  return netMode === 'online' ? myPlayer : state.turn;
}
function canIActNow() {
  if (state.winner !== null) return false;
  if (netMode === 'online') return state.turn === myPlayer;
  return true;
}

// ── Bord tekenen ──────────────────────────────────────────────────────────────
function render() {
  const size = state.size;

  // grid opbouwen dat meeschaalt met de bordgrootte
  const tracks = `var(--cell-size) repeat(${size - 1}, var(--groove-size) var(--cell-size))`;
  boardEl.style.gridTemplateColumns = tracks;
  boardEl.style.gridTemplateRows = tracks;
  boardEl.style.setProperty('--divisor', size + (size - 1) / 4);
  // draai het bord zodat je jezelf onderaan ziet (alleen online)
  boardEl.style.transform =
    netMode === 'online' ? `rotate(${FLIP_DEG[myPlayer]}deg)` : 'none';

  boardEl.innerHTML = '';

  const movable =
    canIActNow() && inputMode === 'move' ? pawnMoves(state, controllingPlayer()) : [];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.style.gridRow = 2 * r + 1;
      cell.style.gridColumn = 2 * c + 1;

      for (let p = 0; p < state.players; p++) {
        if (state.pawns[p].r === r && state.pawns[p].c === c) {
          const pawn = document.createElement('div');
          pawn.className = `pawn p${p}`;
          cell.appendChild(pawn);
        }
      }

      // laatste zet: een vage schaduw op het vakje waar de pion vandaan kwam,
      // zodat je ziet hoe hij bewoog
      if (lastMove && lastMove.kind === 'pawn' && lastMove.from.r === r && lastMove.from.c === c) {
        const ghost = document.createElement('div');
        ghost.className = `pawn ghost p${lastMove.player}`;
        cell.appendChild(ghost);
      }

      if (movable.some((m) => m.r === r && m.c === c)) {
        cell.classList.add('movable');
        cell.addEventListener('click', () => submit({ kind: 'pawn', target: { r, c } }));
      }
      boardEl.appendChild(cell);
    }
  }

  for (const w of state.walls) {
    const el = addWallEl(w, 'wall');
    if (lastMove && lastMove.kind === 'wall' &&
        lastMove.wall.r === w.r && lastMove.wall.c === w.c && lastMove.wall.orient === w.orient) {
      el.classList.add('lastmove-wall');
    }
  }

  if (canIActNow() && inputMode === 'wall') {
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const wall = { r, c, orient };
        if (!canPlaceWall(state, controllingPlayer(), wall)) continue;
        const dot = document.createElement('div');
        dot.className = 'wall-dot';
        dot.style.gridRow = 2 * r + 2;
        dot.style.gridColumn = 2 * c + 2;
        dot.addEventListener('click', () => submit({ kind: 'wall', wall }));
        dot.addEventListener('mouseenter', () => { previewEl = addWallEl(wall, 'wall preview-wall'); });
        dot.addEventListener('mouseleave', () => { if (previewEl) previewEl.remove(); previewEl = null; });
        boardEl.appendChild(dot);
      }
    }
  }

  drawScoreboard();
  updateStatus();
}

function addWallEl(w, className) {
  const el = document.createElement('div');
  el.className = className;
  if (w.orient === 'h') {
    el.style.gridRow = 2 * w.r + 2;
    el.style.gridColumn = `${2 * w.c + 1} / span 3`;
  } else {
    el.style.gridColumn = 2 * w.c + 2;
    el.style.gridRow = `${2 * w.r + 1} / span 3`;
  }
  boardEl.appendChild(el);
  return el;
}

function drawScoreboard() {
  const sb = $('scoreboard');
  sb.innerHTML = '';
  for (let p = 0; p < state.players; p++) {
    const div = document.createElement('div');
    div.className = `player p${p}`;
    if (state.turn === p && state.winner === null) div.classList.add('active');
    const you = netMode === 'online' && p === myPlayer ? ' (jij)' : '';
    div.innerHTML = `<span class="dot"></span> ${PLAYER_NAMES[p]}${you} <span class="walls">${state.wallsLeft[p]}🧱</span>`;
    sb.appendChild(div);
  }
}

function updateStatus() {
  const name = (p) => PLAYER_NAMES[p];
  if (state.winner !== null) {
    let msg = `${name(state.winner)} wint! 🎉`;
    if (netMode === 'online') msg = state.winner === myPlayer ? 'Je hebt gewonnen! 🎉' : `${name(state.winner)} wint!`;
    setStatus(msg);
  } else if (netMode === 'online') {
    setStatus(state.turn === myPlayer ? 'Jij bent aan zet.' : `${name(state.turn)} is aan zet…`);
  } else {
    setStatus(`${name(state.turn)} is aan zet.`);
  }
}

function setStatus(text) { statusEl.textContent = text; }

// ── Een zet indienen ──────────────────────────────────────────────────────────
function submit(move) {
  if (!canIActNow()) return;
  if (netMode === 'local') {
    if (applyLocally(state.turn, move)) render();
  } else if (isHost) {
    if (applyLocally(myPlayer, move)) broadcastSync();
  } else if (conn && conn.open) {
    conn.send({ type: 'intent', move }); // wachten op de nieuwe stand van de host
  }
}

// Voer een zet uit en onthoud 'm als laatste zet — inclusief het vakje waar de
// pion vandaan kwam, zodat je op het bord kunt zien hoe hij bewoog.
function applyLocally(player, move) {
  const from = move.kind === 'pawn'
    ? { r: state.pawns[player].r, c: state.pawns[player].c }
    : null;
  if (!applyMove(state, player, move)) return false;
  lastMove = move.kind === 'pawn'
    ? { kind: 'pawn', player, from, to: move.target }
    : { kind: 'wall', player, wall: move.wall };
  return true;
}

// ── Host: berichten van meespelers ────────────────────────────────────────────
function hostHandle(c, msg) {
  if (msg.type === 'join') {
    const idx = assignSlot(c, msg.token);
    if (idx === -1) { c.send({ type: 'full' }); return; }
    c.playerIndex = idx;
    c.send({ type: 'welcome', playerIndex: idx, config });
    broadcastSync();
    setStatus('Speler verbonden.');
  } else if (msg.type === 'intent') {
    if (c.playerIndex === state.turn && applyLocally(c.playerIndex, msg.move)) {
      broadcastSync();
    }
  } else if (msg.type === 'emoji') {
    broadcastEmoji(c.playerIndex, msg.emoji);
  }
}

function assignSlot(c, token) {
  for (let i = 1; i < config.players; i++) {
    if (slots[i] && slots[i].token === token) { slots[i].conn = c; return i; } // herverbinding
  }
  for (let i = 1; i < config.players; i++) {
    if (!slots[i] || !slots[i].conn || !slots[i].conn.open) { slots[i] = { conn: c, token }; return i; }
  }
  return -1;
}

function broadcastSync() {
  const payload = { type: 'sync', state, lastMove };
  for (let i = 1; i < config.players; i++) {
    if (slots[i] && slots[i].conn && slots[i].conn.open) slots[i].conn.send(payload);
  }
  render(); // de host zelf
}

function broadcastEmoji(from, emoji) {
  for (let i = 1; i < config.players; i++) {
    if (slots[i] && slots[i].conn && slots[i].conn.open) slots[i].conn.send({ type: 'emoji', from, emoji });
  }
  showEmoji(from, emoji);
}

// ── Client: berichten van de host ─────────────────────────────────────────────
function clientHandle(msg) {
  if (msg.type === 'welcome') {
    myPlayer = msg.playerIndex;
    config = msg.config;
    startGame();
  } else if (msg.type === 'sync') {
    state = msg.state;
    lastMove = msg.lastMove;
    reconnectDelay = 1000; // gelukt: teller terug
    if ($('game').classList.contains('hidden')) startGame();
    render();
  } else if (msg.type === 'emoji') {
    showEmoji(msg.from, msg.emoji);
  } else if (msg.type === 'full') {
    setStatus('Dit spel zit al vol.');
  }
}

// ── Netwerk opzetten ──────────────────────────────────────────────────────────
const PREFIX = 'quoridor-';

function randomCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += letters[Math.floor((performance.now() * (i + 1) * 97) % letters.length)];
  return code;
}

function hostGame() {
  leaving = false;
  netMode = 'online';
  isHost = true;
  myPlayer = 0;
  config = readSetup();
  state = newGame(config);
  slots = [];
  const code = randomCode();
  peer = new Peer(PREFIX + code);

  peer.on('open', () => {
    $('my-code').textContent = code;
    $('code-box').classList.remove('hidden');
    startGame();
    setStatus(`Wachten op spelers… deel code ${code}.`);
  });
  peer.on('connection', (c) => {
    c.on('data', (msg) => hostHandle(c, msg));
    c.on('close', () => setStatus('Een speler ging even offline…'));
  });
  peer.on('disconnected', () => { if (!leaving) peer.reconnect(); });
  peer.on('error', (err) => {
    if (err.type === 'unavailable-id') { peer.destroy(); hostGame(); }
    else setStatus('Verbindingsfout: ' + err.type);
  });
}

function joinGame() {
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length !== 4) { setStatus('Vul een spelcode van 4 tekens in.'); return; }
  leaving = false;
  netMode = 'online';
  isHost = false;
  hostId = PREFIX + code;
  peer = new Peer();

  peer.on('open', () => { setStatus('Verbinden…'); connectToHost(); });
  peer.on('disconnected', () => { if (!leaving) peer.reconnect(); });
  peer.on('error', (err) => {
    if (err.type === 'peer-unavailable') { setStatus('Geen spel gevonden met die code.'); }
    else setStatus('Verbindingsfout: ' + err.type);
  });
}

function connectToHost() {
  conn = peer.connect(hostId, { reliable: true });
  conn.on('open', () => conn.send({ type: 'join', token: myToken() }));
  conn.on('data', clientHandle);
  conn.on('close', scheduleReconnect);
  conn.on('error', scheduleReconnect);
}

function scheduleReconnect() {
  if (leaving || isHost) return;
  setStatus('Verbinding weg — opnieuw verbinden…');
  setTimeout(() => {
    if (leaving) return;
    if (peer.disconnected) { try { peer.reconnect(); } catch (e) {} }
    connectToHost();
  }, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 1.6, 8000);
}

// ── Emoji tonen ───────────────────────────────────────────────────────────────
const HOME_EDGE = ['bottom', 'top', 'left', 'right']; // startzijde per speler
let emojiTimer = null;
function showEmoji(from, emoji) {
  const pop = $('emoji-pop');
  // draai de emoji-laag mee met het bord, zodat "jouw kant" vanuit elk aanzicht klopt
  pop.style.transform = netMode === 'online' ? `rotate(${FLIP_DEG[myPlayer]}deg)` : 'none';
  const color = getComputedStyle(document.documentElement).getPropertyValue(`--p${from}`);
  pop.innerHTML =
    `<div class="emoji-face edge-${HOME_EDGE[from]}"><span class="emoji-inner" style="color:${color}">${emoji}</span></div>`;
  pop.classList.remove('hidden');
  clearTimeout(emojiTimer);
  emojiTimer = setTimeout(() => pop.classList.add('hidden'), 1600);
}

function sendEmoji(emoji) {
  if (netMode === 'local') showEmoji(state.turn, emoji);
  else if (isHost) broadcastEmoji(myPlayer, emoji);
  else if (conn && conn.open) conn.send({ type: 'emoji', emoji });
}

// ── Lobby → spel ──────────────────────────────────────────────────────────────
function readSetup() {
  const size = Number(document.querySelector('#seg-size .on').dataset.size);
  const players = Number(document.querySelector('#seg-players .on').dataset.players);
  return { size, players };
}

function startGame() {
  $('lobby').classList.add('hidden');
  $('game').classList.remove('hidden');
  inputMode = 'move';
  updateModeButtons();
  updateGameButtons();
  render();
}

// "Opnieuw" kan bij een eigen apparaat en bij de host; de menu-knop altijd.
function updateGameButtons() {
  const canRestart = netMode === 'local' || isHost;
  $('btn-newgame').classList.toggle('hidden', !canRestart);
  $('btn-exit').classList.remove('hidden');
}

// Terug naar het menu: bij online netjes de verbinding sluiten.
function leaveGame() {
  leaving = true;
  if (peer) { try { peer.destroy(); } catch (e) {} }
  peer = null; conn = null; slots = []; hostId = null;
  netMode = null; isHost = false;
  lastMove = null;
  $('game').classList.add('hidden');
  $('lobby').classList.remove('hidden');
  $('code-box').classList.add('hidden');
  $('btn-newgame').classList.add('hidden');
  $('btn-exit').classList.add('hidden');
  setStatus('Kies hieronder hoe je wilt spelen.');
}

function startLocal() {
  leaving = false;
  netMode = 'local';
  isHost = false;
  config = readSetup();
  state = newGame(config);
  lastMove = null;
  startGame();
}

function updateModeButtons() {
  $('btn-mode-move').classList.toggle('active', inputMode === 'move');
  $('btn-mode-wall').classList.toggle('active', inputMode === 'wall');
  $('btn-orient').classList.toggle('hidden', inputMode !== 'wall');
}

// ── Knoppen ───────────────────────────────────────────────────────────────────
function wireSegments(id) {
  document.querySelectorAll(`#${id} button`).forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll(`#${id} button`).forEach((b) => b.classList.remove('on'));
      btn.classList.add('on');
    });
  });
}
wireSegments('seg-size');
wireSegments('seg-players');

$('btn-host').addEventListener('click', hostGame);
$('btn-join').addEventListener('click', joinGame);
$('btn-local').addEventListener('click', startLocal);

$('btn-mode-move').addEventListener('click', () => { inputMode = 'move'; updateModeButtons(); render(); });
$('btn-mode-wall').addEventListener('click', () => { inputMode = 'wall'; updateModeButtons(); render(); });
$('btn-orient').addEventListener('click', () => {
  orient = orient === 'h' ? 'v' : 'h';
  $('btn-orient').textContent = 'Richting: ' + (orient === 'h' ? 'horizontaal' : 'verticaal');
  render();
});
$('btn-newgame').addEventListener('click', () => {
  state = newGame(config);
  lastMove = null;
  $('btn-newgame').classList.add('hidden');
  inputMode = 'move';
  updateModeButtons();
  if (isHost) broadcastSync(); else render();
});

$('btn-exit').addEventListener('click', () => $('confirm-exit').classList.remove('hidden'));
$('btn-exit-no').addEventListener('click', () => $('confirm-exit').classList.add('hidden'));
$('btn-exit-yes').addEventListener('click', () => { $('confirm-exit').classList.add('hidden'); leaveGame(); });

$('btn-rules').addEventListener('click', () => $('rules').classList.remove('hidden'));
$('btn-rules-close').addEventListener('click', () => $('rules').classList.add('hidden'));

// emoji-balk vullen
const bar = $('emoji-bar');
for (const e of EMOJIS) {
  const b = document.createElement('button');
  b.textContent = e;
  b.addEventListener('click', () => sendEmoji(e));
  bar.appendChild(b);
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
