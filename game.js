// game.js — De complete Quoridor-regels, nu voor 2 of 4 spelers en meerdere
// bordgroottes. Dit bestand kent geen scherm en geen netwerk: het rekent alleen.

// ── Instelbaar ────────────────────────────────────────────────────────────
// Een spel wordt gemaakt met newGame({ size, players }).
//   size    : 7, 9 of 11 (oneven, zodat elke kant een midden heeft)
//   players : 2 of 4
export const SIZES = [7, 9, 11];
export const DEFAULT_SIZE = 9;

// Kleuren/namen horen bij een speler-index.
export const PLAYER_NAMES = ['Blauw', 'Rood', 'Groen', 'Geel'];

// Hoeveel muren krijgt elke speler? Klassiek is 10 bij 9x9 met 2 spelers.
// We schalen mee met bord en aantal spelers.
function wallsPerPlayer(size, players) {
  return Math.round(((size + 1) * 2) / players); // 9/2p -> 10, 9/4p -> 5
}

// Startvakjes: elke speler in het midden van een zijde.
function startPositions(size, players) {
  const mid = Math.floor(size / 2);
  const all = [
    { r: size - 1, c: mid }, // 0 onder
    { r: 0, c: mid },        // 1 boven
    { r: mid, c: 0 },        // 2 links
    { r: mid, c: size - 1 }, // 3 rechts
  ];
  return all.slice(0, players);
}

// Doel van elke speler: de overkant. Een doel is een hele rand (axis + waarde);
// je wint zodra je pion op een vakje van die rand staat.
function goals(size, players) {
  const all = [
    { axis: 'r', value: 0 },        // 0 wil naar boven
    { axis: 'r', value: size - 1 }, // 1 wil naar onder
    { axis: 'c', value: size - 1 }, // 2 wil naar rechts
    { axis: 'c', value: 0 },        // 3 wil naar links
  ];
  return all.slice(0, players);
}

export function reachedGoal(cell, goal) {
  return cell[goal.axis] === goal.value;
}

// ── Een nieuw spel ─────────────────────────────────────────────────────────
export function newGame(opts = {}) {
  const size = opts.size || DEFAULT_SIZE;
  const players = opts.players || 2;
  return {
    size,
    players,
    pawns: startPositions(size, players),
    goals: goals(size, players),
    walls: [],
    wallsLeft: new Array(players).fill(wallsPerPlayer(size, players)),
    turn: 0,
    winner: null,
  };
}

// ── Hulpjes ────────────────────────────────────────────────────────────────
function inBounds(cell, size) {
  return cell.r >= 0 && cell.r < size && cell.c >= 0 && cell.c < size;
}
function sameCell(a, b) {
  return a.r === b.r && a.c === b.c;
}
// Welke speler (index) staat op dit vakje? -1 als het leeg is.
function occupantIndex(state, cell) {
  return state.pawns.findIndex((p) => p.r === cell.r && p.c === cell.c);
}

// Zit er een muur tussen twee náást elkaar liggende vakjes a en b?
function blockedBetween(walls, a, b) {
  const dr = b.r - a.r;
  const dc = b.c - a.c;
  if (dc === 1) return walls.some((w) => w.orient === 'v' && w.c === a.c && (w.r === a.r || w.r === a.r - 1));
  if (dc === -1) return walls.some((w) => w.orient === 'v' && w.c === b.c && (w.r === a.r || w.r === a.r - 1));
  if (dr === 1) return walls.some((w) => w.orient === 'h' && w.r === a.r && (w.c === a.c || w.c === a.c - 1));
  if (dr === -1) return walls.some((w) => w.orient === 'h' && w.r === b.r && (w.c === a.c || w.c === a.c - 1));
  return true;
}

// ── Pion-zetten (met springen over wie dan ook naast je) ────────────────────
export function pawnMoves(state, player) {
  const me = state.pawns[player];
  const moves = [];
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  for (const [dr, dc] of dirs) {
    const adj = { r: me.r + dr, c: me.c + dc };
    if (!inBounds(adj, state.size)) continue;
    if (blockedBetween(state.walls, me, adj)) continue;

    if (occupantIndex(state, adj) === -1) {
      moves.push(adj); // leeg vakje: gewone zet
    } else {
      // Er staat een andere pion: proberen te springen.
      const beyond = { r: adj.r + dr, c: adj.c + dc };
      const canStraight =
        inBounds(beyond, state.size) &&
        !blockedBetween(state.walls, adj, beyond) &&
        occupantIndex(state, beyond) === -1;

      if (canStraight) {
        moves.push(beyond);
      } else {
        const perp = dr === 0 ? [[-1, 0], [1, 0]] : [[0, -1], [0, 1]];
        for (const [pr, pc] of perp) {
          const diag = { r: adj.r + pr, c: adj.c + pc };
          if (
            inBounds(diag, state.size) &&
            !blockedBetween(state.walls, adj, diag) &&
            occupantIndex(state, diag) === -1
          ) {
            moves.push(diag);
          }
        }
      }
    }
  }
  return moves;
}

export function isLegalPawnMove(state, player, target) {
  return pawnMoves(state, player).some((m) => sameCell(m, target));
}

// ── Muren ───────────────────────────────────────────────────────────────────
function wallConflict(walls, wall) {
  return walls.some((w) => {
    if (w.r === wall.r && w.c === wall.c) return true; // zelfde plek of kruising
    if (w.orient === wall.orient) {
      if (wall.orient === 'h') return w.r === wall.r && Math.abs(w.c - wall.c) === 1;
      return w.c === wall.c && Math.abs(w.r - wall.r) === 1;
    }
    return false;
  });
}

// Bestaat er nog een pad van 'start' naar de doel-rand?
function pathExists(walls, size, start, goal) {
  const seen = new Set();
  const queue = [start];
  seen.add(start.r * size + start.c);
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  while (queue.length) {
    const cur = queue.shift();
    if (reachedGoal(cur, goal)) return true;
    for (const [dr, dc] of dirs) {
      const nxt = { r: cur.r + dr, c: cur.c + dc };
      if (!inBounds(nxt, size)) continue;
      if (blockedBetween(walls, cur, nxt)) continue;
      const key = nxt.r * size + nxt.c;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push(nxt);
    }
  }
  return false;
}

export function wallPlacementError(state, player, wall) {
  if (state.wallsLeft[player] <= 0) return 'Geen muren meer over.';
  if (wall.r < 0 || wall.r > state.size - 2 || wall.c < 0 || wall.c > state.size - 2) {
    return 'Muur valt buiten het bord.';
  }
  if (wallConflict(state.walls, wall)) return 'Hier ligt al een muur of hij kruist er een.';

  // Na plaatsing moet ELKE speler zijn doel nog kunnen bereiken.
  const after = state.walls.concat([wall]);
  for (let p = 0; p < state.players; p++) {
    if (!pathExists(after, state.size, state.pawns[p], state.goals[p])) {
      return 'Deze muur sluit een speler volledig in — dat mag niet.';
    }
  }
  return null;
}

export function canPlaceWall(state, player, wall) {
  return wallPlacementError(state, player, wall) === null;
}

// ── Zetten uitvoeren ────────────────────────────────────────────────────────
function nextTurn(state) {
  state.turn = (state.turn + 1) % state.players;
}

export function applyPawnMove(state, player, target) {
  if (state.winner !== null || state.turn !== player) return false;
  if (!isLegalPawnMove(state, player, target)) return false;
  state.pawns[player] = { r: target.r, c: target.c };
  if (reachedGoal(state.pawns[player], state.goals[player])) state.winner = player;
  else nextTurn(state);
  return true;
}

export function applyWall(state, player, wall) {
  if (state.winner !== null || state.turn !== player) return false;
  if (!canPlaceWall(state, player, wall)) return false;
  state.walls.push({ r: wall.r, c: wall.c, orient: wall.orient });
  state.wallsLeft[player] -= 1;
  nextTurn(state);
  return true;
}

// Eén ingang voor beide zet-soorten (handig voor het netwerk).
export function applyMove(state, player, move) {
  if (move.kind === 'pawn') return applyPawnMove(state, player, move.target);
  if (move.kind === 'wall') return applyWall(state, player, move.wall);
  return false;
}
