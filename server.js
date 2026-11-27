const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  allowEIO3: true,
  pingTimeout: 60000,
  pingInterval: 25000
});

app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;

/* ------------------------------------------------------------------ */
/* Constants                                                          */
/* ------------------------------------------------------------------ */

const COLORS = [
  '#e74c3c', '#3498db', '#2ecc71', '#f1c40f', '#9b59b6', '#e67e22',
  '#1abc9c', '#34495e', '#ff7675', '#74b9ff', '#fd79a8', '#a29bfe'
];

const MAP = { w: 1300, h: 850, tile: 40 };

const WALLS = [
  { x: 120, y: 120, w: 220, h: 40 }, { x: 120, y: 120, w: 40, h: 260 },
  { x: 300, y: 340, w: 220, h: 40 }, { x: 540, y: 120, w: 40, h: 260 },
  { x: 600, y: 120, w: 260, h: 40 }, { x: 840, y: 120, w: 40, h: 260 },
  { x: 900, y: 340, w: 240, h: 40 }, { x: 1140, y: 120, w: 40, h: 260 },
  { x: 120, y: 500, w: 300, h: 40 }, { x: 440, y: 500, w: 40, h: 230 },
  { x: 500, y: 730, w: 260, h: 40 }, { x: 780, y: 500, w: 40, h: 230 },
  { x: 840, y: 730, w: 340, h: 40 }, { x: 1140, y: 500, w: 40, h: 230 },
  { x: 1060, y: 640, w: 60, h: 60 }
];

const EMERGENCY_MEETING_X = 980;
const EMERGENCY_MEETING_Y = 300;

const VENTS = [
  { id: 'vent1', x: 260, y: 260, links: ['vent2','vent3'] },
  { id: 'vent2', x: 640, y: 220, links: ['vent1','vent4'] },
  { id: 'vent3', x: 300, y: 620, links: ['vent1','vent5'] },
  { id: 'vent4', x: 1060, y: 220, links: ['vent2','vent5'] },
  { id: 'vent5', x: 640, y: 640, links: ['vent3','vent4'] },
];

const TASK_LOCATIONS = [
  { id: 'task1', x: 240, y: 240, name: 'Swipe Card' },
  { id: 'task2', x: 620, y: 200, name: 'Fix Wiring' },
  { id: 'task3', x: 1020, y: 200, name: 'Empty Garbage' },
  { id: 'task4', x: 200, y: 600, name: 'Download Data' },
  { id: 'task5', x: 620, y: 620, name: 'Clear Asteroids' },
  { id: 'task6', x: 1020, y: 620, name: 'Prime Shields' }
];

const ROLE_TEAM = {
  crewmate: 'crew',
  impostor: 'impostor',
  sheriff: 'crew',
  judge: 'crew',
  chameleon: 'neutral',
  bounty_hunter: 'impostor',
  snitch: 'crew'
};

const ROLE_DISPLAY = {
  crewmate: 'Crewmate',
  impostor: 'Impostor',
  sheriff: 'Sheriff',
  judge: 'Judge',
  chameleon: 'Chameleon',
  bounty_hunter: 'Bounty Hunter',
  snitch: 'Snitch'
};

const ROLE_COLOR = {
  crewmate: '#2ea043',
  impostor: '#ff7b72',
  sheriff: '#58a6ff',
  judge: '#d29922',
  chameleon: '#79c0ff',
  bounty_hunter: '#bc8bfd',
  snitch: '#a5a5a5'
};

const KILL_COOLDOWN = 4000;       // ms between kills
const KILL_RANGE = 70;            // pixels
const TASK_RANGE = 60;            // pixels to complete task
const DISCUSSION_TIME = 25000;    // ms
const VOTING_TIME = 20000;        // ms
const EMERGENCY_LIMIT = 1;

/* ------------------------------------------------------------------ */
/* In-memory state                                                    */
/* ------------------------------------------------------------------ */

const ROOMS = {};       // roomCode -> room
const SOCKET_ROOM = {}; // socketId -> roomCode

function randItem(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function genCode() { return Math.random().toString(36).substring(2, 9).toUpperCase(); }

function createRoom(code, hostId, hostName) {
  const room = {
    code, hostId,
    players: {},
    createdAt: Date.now(),
    phase: 'lobby', // lobby | playing | meeting | voting | gameover
    gameStartTime: null,
    impostors: [],
    tasks: TASK_LOCATIONS.map(t => ({ ...t, doneBy: new Set() })),
    bodies: [],
    meeting: null,
    kills: {},          // socketId -> lastKillTimestamp
    emergencyUses: {},  // socketId -> count
    bounty: {},         // bountyHunterId -> targetId
    bountyCompleted: {},// bountyHunterId -> true
    chameleonMorphed: {},// socketId -> { originalRole, newRole }
    winner: null,
    winnerRoles: []
  };
  ROOMS[code] = room;
  addPlayer(room, hostId, hostName, true);
  return room;
}

function addPlayer(room, id, name, isHost = false) {
  const color = randItem(COLORS);
  room.players[id] = {
    id, name, color, hat: null,
    x: MAP.w / 2, y: MAP.h / 2,
    role: 'crewmate', alive: true,
    tasksDone: 0, isHost, lastKill: 0,
    emergencyUses: 0, voteTarget: null,
    morph: null
  };
  SOCKET_ROOM[id] = room.code;
  return room.players[id];
}

function getRoom(code) { return ROOMS[code]; }
function getPlayer(socketId) {
  const room = ROOMS[SOCKET_ROOM[socketId]];
  return room ? room.players[socketId] : null;
}

function removePlayer(socketId) {
  const code = SOCKET_ROOM[socketId];
  if (!code) return;
  const room = ROOMS[code];
  if (!room) { delete SOCKET_ROOM[socketId]; return; }
  delete room.players[socketId];
  delete SOCKET_ROOM[socketId];
  if (room.phase === 'playing') checkWin(room);
  if (Object.keys(room.players).length === 0) {
    delete ROOMS[code];
  } else if (room.hostId === socketId) {
    // transfer host
    const next = Object.keys(room.players)[0];
    room.hostId = next;
    room.players[next].isHost = true;
  }
}

/* ------------------------------------------------------------------ */
/* Role assignment                                                    */
/* ------------------------------------------------------------------ */

function assignRoles(room) {
  const ids = Object.keys(room.players);
  const n = ids.length;
  if (n < 4) return;

  let impostorCount = Math.max(1, Math.floor(n / 3));

  // reset
  ids.forEach(id => {
    const p = room.players[id];
    p.role = 'crewmate';
    p.alive = true;
    p.morph = null;
  });

  const shuffled = ids.slice().sort(() => Math.random() - 0.5);
  const impostors = shuffled.slice(0, impostorCount);
  impostors.forEach(id => { room.players[id].role = 'impostor'; });
  room.impostors = impostors.slice();

  const crewmates = shuffled.slice(impostorCount);
  const specialRoles = ['sheriff', 'judge', 'snitch', 'bounty_hunter', 'chameleon'];
  let si = 0;
  crewmates.forEach(id => {
    if (si < specialRoles.length && Math.random() < 0.45) {
      room.players[id].role = specialRoles[si];
      si++;
    }
  });

  // bounty hunter targets (must be non-impostor)
  const bhs = ids.filter(id => room.players[id].role === 'bounty_hunter');
  bhs.forEach(bh => {
    const targets = ids.filter(id => id !== bh && room.players[id].role !== 'impostor');
    if (targets.length) room.bounty[bh] = targets[Math.floor(Math.random() * targets.length)];
  });
}

/* ------------------------------------------------------------------ */
/* Game flow                                                          */
/* ------------------------------------------------------------------ */

function startGame(room) {
  if (room.phase !== 'lobby') return false;
  assignRoles(room);
  room.phase = 'playing';
  room.gameStartTime = Date.now();
  room.bodies = [];
  room.kills = {};
  room.emergencyUses = {};
  room.bounty = {};
  room.bountyCompleted = {};

  const bhs = Object.keys(room.players).filter(id => room.players[id].role === 'bounty_hunter');
  bhs.forEach(bh => {
    const targets = Object.keys(room.players).filter(id => id !== bh && room.players[id].role !== 'impostor');
    if (targets.length) room.bounty[bh] = targets[Math.floor(Math.random() * targets.length)];
  });

  const payload = {
    players: snapshotPlayers(room),
    roles: Object.fromEntries(Object.entries(room.players).map(([id, p]) => [id, p.role])),
    impostors: room.impostors,
    bounty: room.bounty,
    map: MAP,
    walls: WALLS,
    tasks: room.tasks,
    emergencyMeeting: { x: EMERGENCY_MEETING_X, y: EMERGENCY_MEETING_Y }
  };
  io.to(room.code).emit('gameStarted', payload);
  return true;
}

function snapshotPlayers(room) {
  const out = {};
  Object.entries(room.players).forEach(([id, p]) => {
    out[id] = {
      id: p.id, name: p.name, color: p.color, hat: p.hat, x: p.x, y: p.y,
      role: p.role, alive: p.alive, tasksDone: p.tasksDone,
      isHost: p.isHost, lastKill: p.lastKill, emergencyUses: p.emergencyUses,
      voteTarget: p.voteTarget, morph: p.morph
    };
  });
  return out;
}

function broadcastState(room) {
  io.to(room.code).emit('state', snapshotPlayers(room));
}

function killPlayer(room, victimId, killerId) {
  const victim = room.players[victimId];
  const killer = room.players[killerId];
  if (!victim || !victim.alive || !killer) return false;
  victim.alive = false;
  victim.killedBy = killerId;
  room.bodies.push({
    id: victimId, name: victim.name, color: victim.color,
    x: victim.x, y: victim.y, time: Date.now(), role: victim.role
  });

  // Bounty hunter target logic
  const killerRole = killer.role;
  const targetForKiller = room.bounty[killerId];
  if (targetForKiller === victimId && killerAlive(killerId)) {
    room.bountyCompleted[killerId] = true;
  }

  // Snitch reveal
  if (victim.role === 'snitch') {
    const impostorAlive = Object.values(room.players).find(p => p.alive && p.role === 'impostor');
    if (impostorAlive) {
      io.to(room.code).emit('snitchReveal', {
        victim: victim.name,
        revealed: impostorAlive.name,
        revealedRole: impostorAlive.role,
        by: killer ? killer.name : 'unknown'
      });
    }
  }

  // Sheriff penalty: killing a crewmate kills the sheriff too
  if (killerRole === 'sheriff' && ROLE_TEAM[victim.role] === 'crew') {
    killer.alive = false;
    killer.killedBy = 'self';
    io.to(room.code).emit('sheriffPenalty', { sheriff: killer.name, victim: victim.name });
  }

  checkWin(room);
  broadcastState(room);
  return true;
}

function killerAlive(socketId) {
  const p = getPlayer(socketId);
  return p && p.alive;
}

function callMeeting(room, callerId, type) {
  if (room.phase !== 'playing') return false;
  const caller = room.players[callerId];
  if (!caller || !caller.alive) return false;

  // Emergency meeting limit
  if (type === 'emergency') {
    if ((room.emergencyUses[callerId] || 0) >= EMERGENCY_LIMIT) return false;
    // must be near emergency button
    const d = dist(caller.x, caller.y, EMERGENCY_MEETING_X, EMERGENCY_MEETING_Y);
    if (d > 120) return false;
    room.emergencyUses[callerId] = (room.emergencyUses[callerId] || 0) + 1;
  }

  room.phase = 'meeting';
  room.meeting = {
    type, callerId, votes: {}, votedBy: {},
    discussionEnd: Date.now() + DISCUSSION_TIME,
    voteEnd: Date.now() + DISCUSSION_TIME + VOTING_TIME,
    startedAt: Date.now()
  };
  io.to(room.code).emit('meetingStarted', {
    type, caller: caller.name, discussionMs: DISCUSSION_TIME, votingMs: VOTING_TIME
  });
  broadcastState(room);
  return true;
}

function handleVote(room, voterId, targetId) {
  if (!room.meeting || room.phase !== 'meeting' && room.phase !== 'voting') return false;
  const voter = room.players[voterId];
  if (!voter || !voter.alive) return false;
  if (targetId && (!room.players[targetId] || !room.players[targetId].alive)) return false;

  room.meeting.votes[voterId] = targetId || null; // null = skip
  room.meeting.votedBy[voterId] = true;
  voter.voteTarget = targetId || null;

  io.to(room.code).emit('voteCast', { voter: voter.name, target: targetId ? room.players[targetId].name : 'Skip' });
  return true;
}

function resolveMeeting(room) {
  if (!room.meeting) return;
  const m = room.meeting;
  const votes = m.votes;
  const players = room.players;

  // Tally
  const tally = {};
  Object.values(votes).forEach(t => {
    if (t) tally[t] = (tally[t] || 0) + 1;
  });

  let ejectedId = null;
  let judgeOverride = false;

  // Judge override: judge's vote decides regardless of counts
  const judgeId = Object.keys(players).find(id => players[id].role === 'judge' && players[id].alive && votes[id]);
  if (judgeId) {
    ejectedId = votes[judgeId];
    judgeOverride = true;
  } else {
    // plurality
    let maxVotes = 0;
    let top = null;
    let tie = false;
    Object.entries(tally).forEach(([id, c]) => {
      if (c > maxVotes) { maxVotes = c; top = id; tie = false; }
      else if (c === maxVotes) { tie = true; }
    });
    if (!tie && top) ejectedId = top;
  }

  // Eject
  if (ejectedId && players[ejectedId]) {
    players[ejectedId].alive = false;
    players[ejectedId].killedBy = 'vote';
    room.bodies.push({
      id: ejectedId, name: players[ejectedId].name, color: players[ejectedId].color,
      x: players[ejectedId].x, y: players[ejectedId].y, time: Date.now(),
      role: players[ejectedId].role, ejected: true
    });

    // Snitch reveal on eject
    if (players[ejectedId].role === 'snitch') {
      const impostorAlive = Object.values(players).find(p => p.alive && p.role === 'impostor');
      if (impostorAlive) {
        io.to(room.code).emit('snitchReveal', {
          victim: players[ejectedId].name,
          revealed: impostorAlive.name,
          revealedRole: impostorAlive.role,
          by: 'vote'
        });
      }
    }
  }

  io.to(room.code).emit('meetingEnded', {
    ejected: ejectedId ? players[ejectedId] ? { id: ejectedId, name: players[ejectedId].name, role: players[ejectedId].role } : null : null,
    judgeOverride,
    tally: Object.entries(tally).map(([id, c]) => ({ id, name: players[id] ? players[id].name : id, votes: c }))
  });

  room.meeting = null;
  room.phase = 'playing';
  // reset vote targets
  Object.values(players).forEach(p => { p.voteTarget = null; });
  broadcastState(room);
  checkWin(room);
}

function checkWin(room) {
  if (room.winner || room.phase === 'gameover') return;
  const players = room.players;
  const alive = Object.values(players).filter(p => p.alive);
  const crewAlive = alive.filter(p => ROLE_TEAM[p.role] === 'crew');
  const impAlive = alive.filter(p => ROLE_TEAM[p.role] === 'impostor');
  const neutralAlive = alive.filter(p => ROLE_TEAM[p.role] === 'neutral');

  const allTasksDone = room.tasks.length > 0 && room.tasks.every(t => t.doneBy.size > 0);

  // Bounty hunter win: target dead and bounty hunter alive
  const bountyWinners = Object.entries(room.bountyCompleted).filter(([bh]) => players[bh] && players[bh].alive);

  // Impostors win if they outnumber crew OR bounty condition met
  if (impAlive.length >= crewAlive.length || bountyWinners.length > 0) {
    const winners = impAlive.map(p => p.name);
    bountyWinners.forEach(([bh]) => { if (players[bh] && !winners.includes(players[bh].name)) winners.push(players[bh].name); });
    endGame(room, 'impostor', winners, impAlive.map(p => p.role));
    return;
  }

  // Crew win: no impostors left OR all tasks done
  if (impAlive.length === 0 || (allTasksDone && crewAlive.length > 0)) {
    endGame(room, 'crew', crewAlive.map(p => p.name), crewAlive.map(p => p.role));
    return;
  }

  // Everyone dead except neutral chameleon -> neutral win (rare)
  if (crewAlive.length === 0 && impAlive.length === 0 && neutralAlive.length > 0) {
    endGame(room, 'neutral', neutralAlive.map(p => p.name), neutralAlive.map(p => p.role));
  }
}

function endGame(room, team, winnerNames, winnerRoles) {
  room.winner = team;
    room.winnerNames = winnerNames || [];
    room.winnerRoles = winnerRoles || [];
    room.phase = 'gameover';
  io.to(room.code).emit('gameOver', {
    team, winner: team,
    winners: room.winnerNames,
    winnerRoles: room.winnerRoles,
    roles: Object.fromEntries(Object.entries(room.players).map(([id, p]) => [id, p.role])),
    players: snapshotPlayers(room)
  });
}

/* ------------------------------------------------------------------ */
/* Movement / collision                                               */
/* ------------------------------------------------------------------ */

function rectCollide(x, y, w, h, wall) {
  return x < wall.x + wall.w && x + w > wall.x && y < wall.y + wall.h && y + h > wall.y;
}

function movePlayer(room, id, nx, ny) {
  const p = room.players[id];
  if (!p || !p.alive) return;
  const r = 14;
  const nextX = nx, nextY = ny;
  let collide = false;
  // check X
  for (const w of WALLS) {
    if (rectCollide(nextX - r, p.y - r, r * 2, r * 2, w)) { collide = true; break; }
  }
  if (!collide) p.x = nextX;
  collide = false;
  for (const w of WALLS) {
    if (rectCollide(p.x - r, nextY - r, r * 2, r * 2, w)) { collide = true; break; }
  }
  if (!collide) p.y = nextY;

  // task completion
  if (p.role !== 'impostor' || p.role === 'bounty_hunter') {
    room.tasks.forEach(t => {
      if (!t.doneBy.has(id) && dist(p.x, p.y, t.x, t.y) < TASK_RANGE) {
        t.doneBy.add(id);
        p.tasksDone = (p.tasksDone || 0) + 1;
        io.to(room.code).emit('taskDone', { player: p.name, task: t.name });
        checkWin(room);
      }
    });
  }

  broadcastState(room);
}

function dist(x1, y1, x2, y2) { return Math.hypot(x1 - x2, y1 - y2); }

function canKill(killer, target) {
  if (!target || !target.alive) return false;
  if (killer.role === 'impostor') return dist(killer.x, killer.y, target.x, target.y) < KILL_RANGE;
  if (killer.role === 'sheriff') return dist(killer.x, killer.y, target.x, target.y) < KILL_RANGE;
  if (killer.role === 'bounty_hunter') {
    return roomBountyTarget(killer.id) === target.id && dist(killer.x, killer.y, target.x, target.y) < KILL_RANGE;
  }
  return false;
}

function roomBountyTarget(bhId) {
  // find room
  for (const code in ROOMS) {
    if (ROOMS[code].players[bhId]) return ROOMS[code].bounty[bhId];
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Game loop                                                          */
/* ------------------------------------------------------------------ */

setInterval(() => {
  const now = Date.now();
  for (const code in ROOMS) {
    const room = ROOMS[code];
    if (room.phase !== 'playing') continue;

    // Sabotage deadline (O2 / Reactor) -> impostors win if time runs out
    if (room.sabotage && room.sabotage.deadline && now > room.sabotage.deadline) {
      const impNames = Object.values(room.players)
        .filter(p => p.alive && p.role === 'impostor')
        .map(p => p.name);
      endGame(room, 'impostor', impNames, ['impostor']);
      room.sabotage = null;
      continue;
    }
  }
}, 1000 / 30);

/* ------------------------------------------------------------------ */
/* Socket.io                                                          */
/* ------------------------------------------------------------------ */

io.on('connection', (socket) => {
  console.log('player connected', socket.id);

  socket.on('joinLobby', ({ name, roomCode }) => {
    const code = (roomCode || '').trim().toUpperCase() || genCode();
    let room = ROOMS[code];
    if (!room) {
      room = createRoom(code, socket.id, name);
    } else {
      if (room.phase !== 'lobby') {
        socket.emit('error', { msg: 'Game already in progress' });
        return;
      }
      addPlayer(room, socket.id, name, false);
    }
    socket.join(code);
    socket.emit('lobbyJoined', {
      code, playerId: socket.id,
      players: snapshotPlayers(room),
      hostId: room.hostId,
      isHost: room.hostId === socket.id
    });
    io.to(code).emit('lobbyUpdate', { players: snapshotPlayers(room), hostId: room.hostId });
    io.to(code).emit('chatMessage', { system: true, text: `${name} joined the lobby`, time: Date.now() });
  });

  socket.on('sendChat', ({ roomCode, text }) => {
    const room = ROOMS[roomCode];
    if (!room) return;
    const p = room.players[socket.id];
    if (!p) return;
    io.to(roomCode).emit('chatMessage', { player: p.name, text: (text || '').trim(), time: Date.now(), color: p.color });
  });

  socket.on('createRoom', ({ name }) => {
    const code = genCode();
    let room = ROOMS[code];
    if (!room) room = createRoom(code, socket.id, name);
    socket.join(code);
    socket.emit('lobbyJoined', { code, playerId: socket.id, players: snapshotPlayers(room), hostId: room.hostId, isHost: true });
    io.to(code).emit('lobbyUpdate', { players: snapshotPlayers(room), hostId: room.hostId });
  });

  socket.on('startGame', ({ roomCode }) => {
    const room = ROOMS[roomCode];
    if (!room || room.hostId !== socket.id) return;
    startGame(room);
  });

  socket.on('move', ({ roomCode, x, y }) => {
    const room = ROOMS[roomCode];
    if (!room || room.phase !== 'playing') return;
    movePlayer(room, socket.id, x, y);
  });

  socket.on('kill', ({ roomCode, targetId }) => {
    const room = ROOMS[roomCode];
    if (!room || room.phase !== 'playing') return;
    const killer = room.players[socket.id];
    const target = room.players[targetId];
    if (!killer || !killer.alive || !target) return;
    if (killer.role !== 'impostor' && killer.role !== 'sheriff' && killer.role !== 'bounty_hunter') return;

    const now = Date.now();
    if (now - (room.kills[socket.id] || 0) < KILL_COOLDOWN) return;
    if (!canKill(killer, target)) return;

    room.kills[socket.id] = now;
    killPlayer(room, targetId, socket.id);
    io.to(room.code).emit('killAnnounce', { killer: killer.name, victim: target.name, victimRole: target.role });
  });

  socket.on('report', ({ roomCode, bodyId }) => {
    const room = ROOMS[roomCode];
    if (!room || room.phase !== 'playing') return;
    const caller = room.players[socket.id];
    if (!caller || !caller.alive) return;
    const body = room.bodies.find(b => b.id === bodyId);
    if (!body || dist(caller.x, caller.y, body.x, body.y) > 120) return;
    room.bodies = room.bodies.filter(b => b.id !== bodyId);
    callMeeting(room, socket.id, 'report');
  });

  socket.on('emergencyMeeting', ({ roomCode }) => {
    const room = ROOMS[roomCode];
    callMeeting(room, socket.id, 'emergency');
  });

  socket.on('vote', ({ roomCode, targetId }) => {
    const room = ROOMS[roomCode];
    if (!room) return;
    handleVote(room, socket.id, targetId);
  });

  socket.on('morphRole', ({ roomCode, newRole }) => {
    const room = ROOMS[roomCode];
    if (!room || room.phase !== 'playing') return;
    const p = room.players[socket.id];
    if (!p || !p.alive || p.role !== 'chameleon') return;
    if (p.morph) return; // already morphed
    if (!ROLE_TEAM[newRole]) return;
    const original = p.role;
    p.role = newRole;
    p.morph = { originalRole: original, newRole, at: Date.now() };
    if (ROLE_TEAM[newRole] === 'impostor') {
      if (!room.impostors.includes(socket.id)) room.impostors.push(socket.id);
    }
    socket.emit('roleChanged', { role: p.role, team: ROLE_TEAM[p.role] });
    io.to(room.code).emit('state', snapshotPlayers(room));
    checkWin(room);
  });

  socket.on('setCosmetics', ({ roomCode, color, hat }) => {
    const room = ROOMS[roomCode];
    if (!room || room.phase !== 'lobby') return;
    const p = room.players[socket.id];
    if (!p) return;
    if (color) p.color = color;
    if (hat !== undefined) p.hat = hat;
    io.to(roomCode).emit('lobbyUpdate', { players: snapshotPlayers(room), hostId: room.hostId });
  });

  socket.on('taskDone', ({ roomCode, taskId }) => {
    const room = ROOMS[roomCode];
    if (!room || room.phase !== 'playing') return;
    const p = room.players[socket.id];
    if (!p || !p.alive) return;
    const t = room.tasks.find(x => x.id === taskId);
    if (!t || t.doneBy.has(socket.id)) return;
    t.doneBy.add(socket.id);
    p.tasksDone = (p.tasksDone || 0) + 1;
    io.to(roomCode).emit('taskDone', { player: p.name, task: t.name, taskId: t.id });
    checkWin(room);
    broadcastState(room);
  });

  socket.on('fixSabotage', ({ roomCode, type }) => {
    const room = ROOMS[roomCode];
    if (!room || room.phase !== 'playing') return;
    const p = room.players[socket.id];
    if (!p || !p.alive) return;
    if (!room.sabotage || room.sabotage.type !== type) return;
    // must be near the sabotage panel
    const loc = SABOTAGE_LOCATIONS[type];
    if (!loc || dist(p.x, p.y, loc.x, loc.y) > 100) return;
    room.sabotage = null;
    io.to(roomCode).emit('sabotageFixed', { type, fixedBy: p.name });
    broadcastState(room);
  });

  socket.on('useVent', ({ roomCode, from, to }) => {
    const room = ROOMS[roomCode];
    if (!room || room.phase !== 'playing') return;
    const p = room.players[socket.id];
    if (!p || !p.alive || p.role !== 'impostor') return;
    const vent = VENTS.find(v => v.id === from);
    if (!vent || !vent.links.includes(to)) return;
    const dest = VENTS.find(v => v.id === to);
    if (!dest) return;
    p.x = dest.x;
    p.y = dest.y;
    io.to(roomCode).emit('ventUsed', { playerId: socket.id, playerName: p.name, x: p.x, y: p.y });
    broadcastState(room);
  });

  socket.on('triggerSabotage', ({ roomCode, type }) => {
    const room = ROOMS[roomCode];
    if (!room || room.phase !== 'playing') return;
    const p = room.players[socket.id];
    if (!p || !p.alive || p.role !== 'impostor') return;
    if (room.sabotage) return;
    const now = Date.now();
    let deadline = null;
    if (type === 'o2' || type === 'reactor') deadline = now + 45000;
    room.sabotage = { type, deadline, startedBy: socket.id };
    io.to(roomCode).emit('sabotageStarted', { type, deadline });
    broadcastState(room);
  });

  socket.on('disconnect', () => {
    removePlayer(socket.id);
    const code = SOCKET_ROOM[socket.id];
    const room = ROOMS[code];
    if (room) {
      io.to(code).emit('lobbyUpdate', { players: snapshotPlayers(room), hostId: room.hostId });
      io.to(code).emit('chatMessage', { system: true, text: 'A player left', time: Date.now() });
      io.to(code).emit('playerDisconnected', { id: socket.id });
    }
  });
});

server.listen(PORT, () => console.log(`Among Us Custom Roles server running on port ${PORT}`));
