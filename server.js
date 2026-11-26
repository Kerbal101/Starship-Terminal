// ═══════════════════════════════════════════════════════════════
//  STARSHIP TERMINAL MK-IV — WebSocket Server
//  Node.js + Socket.io
//  Run: node server.js
//  Then open: http://localhost:3000
// ═══════════════════════════════════════════════════════════════

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;

// ── Static files (serves index.html from /public)
app.use(express.static(path.join(__dirname, 'public')));

// ══════════════════════════════════════════
//  GAME STATE PER LOBBY
// ══════════════════════════════════════════
const lobbies = {};
// lobbies[id] = {
//   id, name, players: { socketId: {name, role} },
//   gs: { power, powerAlloc, radarOn, gunArmed, gunArming, gunUnarming, enemies, reportedTarget, beams },
//   tickInterval, started
// }

function makeEnemy(id) {
  return {
    id,
    x: 30 + Math.random() * 240,
    y: 30 + Math.random() * 240,
    angle: Math.random() * Math.PI * 2,
    speed: 20 + Math.random() * 30,
    rotSpeed: (Math.random() - 0.5) * 1.5,
    hp: 100
  };
}

function freshGS() {
  return {
    power: 100,
    powerAlloc: 'none',
    radarOn: false,
    gunArmed: false,
    gunArming: false,
    gunUnarming: false,
    enemies: [],
    reportedTarget: null,
    beams: []
  };
}

let enemyCounter = 0;

function spawnEnemies(gs) {
  gs.enemies = [];
  for (let i = 0; i < 3; i++) gs.enemies.push(makeEnemy(++enemyCounter));
}

// ── HOST TICK (runs server-side for each active lobby)
function startLobbyTick(lobbyId) {
  const lobby = lobbies[lobbyId];
  if (!lobby) return;
  if (lobby.tickInterval) clearInterval(lobby.tickInterval);

  let last = Date.now();

  lobby.tickInterval = setInterval(() => {
    const lobby = lobbies[lobbyId];
    if (!lobby) return;
    const gs = lobby.gs;
    const now = Date.now();
    const dt = (now - last) / 1000;
    last = now;

    // Power drain
    if (gs.radarOn)  gs.power = Math.max(0, gs.power - 4 * dt);
    if (gs.gunArmed) gs.power = Math.max(0, gs.power - 5 * dt);

    // Power floor — cut systems
    if (gs.power <= 0) {
      gs.radarOn = false;
      gs.gunArmed = false;
    }

    // Move enemies
    gs.enemies.forEach(en => {
      en.angle += en.rotSpeed * dt;
      en.x += Math.cos(en.angle) * en.speed * dt;
      en.y += Math.sin(en.angle) * en.speed * dt;
      if (en.x < 0 || en.x > 300) { en.rotSpeed *= -1; en.x = Math.max(0, Math.min(300, en.x)); }
      if (en.y < 0 || en.y > 300) { en.rotSpeed *= -0.7; en.y = Math.max(0, Math.min(300, en.y)); }
      // Keep reported target position updated
      if (gs.reportedTarget && gs.reportedTarget.id === en.id) {
        gs.reportedTarget.x = en.x;
        gs.reportedTarget.y = en.y;
        gs.reportedTarget.hp = en.hp;
      }
    });

    // Respawn enemies if needed
    if (gs.enemies.length < 5 && Math.random() < 0.005) {
      gs.enemies.push(makeEnemy(++enemyCounter));
    }

    // Clean expired beams (600ms lifetime)
    gs.beams = gs.beams.filter(b => now - b.t < 600);

    // Broadcast state to all in lobby
    io.to(lobbyId).emit('state_update', {
      gs,
      players: lobby.players
    });

  }, 100); // 10Hz tick
}

// ══════════════════════════════════════════
//  SOCKET.IO EVENTS
// ══════════════════════════════════════════
io.on('connection', (socket) => {
  console.log(`[CONNECT] ${socket.id}`);

  // ── Get lobby list
  socket.on('get_lobbies', () => {
    const list = Object.values(lobbies).map(l => ({
      id: l.id,
      name: l.name,
      playerCount: Object.keys(l.players).length
    }));
    socket.emit('lobby_list', list);
  });

  // ── Create lobby
  socket.on('create_lobby', ({ lobbyName, playerName, role }) => {
    const id = 'SHIP-' + Math.random().toString(36).slice(2, 6).toUpperCase();
    const gs = freshGS();
    spawnEnemies(gs);

    lobbies[id] = {
      id,
      name: lobbyName,
      players: { [socket.id]: { name: playerName, role } },
      gs,
      started: Date.now()
    };

    socket.join(id);
    socket.data.lobbyId = id;
    socket.data.name = playerName;
    socket.data.role = role;

    startLobbyTick(id);

    socket.emit('joined_lobby', { lobbyId: id, lobbyName, players: lobbies[id].players, gs });
    console.log(`[LOBBY] Created: ${id} "${lobbyName}" by ${playerName}`);

    // Broadcast updated lobby list to everyone in main menu
    broadcastLobbyList();
  });

  // ── Join lobby
  socket.on('join_lobby', ({ lobbyId, playerName, role }) => {
    const lobby = lobbies[lobbyId];
    if (!lobby) { socket.emit('error_msg', 'LOBBY NOT FOUND'); return; }
    if (Object.keys(lobby.players).length >= 50) { socket.emit('error_msg', 'VESSEL AT CAPACITY'); return; }

    lobby.players[socket.id] = { name: playerName, role };
    socket.join(lobbyId);
    socket.data.lobbyId = lobbyId;
    socket.data.name = playerName;
    socket.data.role = role;

    socket.emit('joined_lobby', { lobbyId, lobbyName: lobby.name, players: lobby.players, gs: lobby.gs });

    // Notify crew
    io.to(lobbyId).emit('comms_msg', {
      type: 'sys',
      text: `${playerName} boarded as ${roleLabel(role)}`
    });

    // Push updated player list to whole lobby
    io.to(lobbyId).emit('players_update', lobby.players);
    broadcastLobbyList();
    console.log(`[LOBBY] ${playerName} joined ${lobbyId} as ${role}`);
  });

  // ── Player action (forwarded to server game logic)
  socket.on('player_action', (action) => {
    const lobbyId = socket.data.lobbyId;
    const lobby = lobbies[lobbyId];
    if (!lobby) return;
    const gs = lobby.gs;

    switch (action.type) {
      case 'RADAR_TOGGLE':
        gs.radarOn = !gs.radarOn;
        break;

      case 'REPORT_TARGET':
        gs.reportedTarget = action.target;
        break;

      case 'ARM_GUN':
        if (!gs.gunArmed && !gs.gunArming) {
          gs.gunArming = true;
          setTimeout(() => {
            if (lobbies[lobbyId]) {
              lobbies[lobbyId].gs.gunArmed = true;
              lobbies[lobbyId].gs.gunArming = false;
            }
          }, 2000);
        }
        break;

      case 'FIRE':
        if (gs.gunArmed && gs.reportedTarget && gs.power > 5) {
          const en = gs.enemies.find(e => e.id === gs.reportedTarget.id);
          if (en) {
            en.hp = Math.max(0, en.hp - 30);
            if (en.hp <= 0) {
              gs.enemies = gs.enemies.filter(e => e.id !== en.id);
              const destroyed = gs.reportedTarget.id;
              gs.reportedTarget = null;
              io.to(lobbyId).emit('comms_msg', { type: 'sys', text: `ENEMY E${destroyed} NEUTRALIZED — TARGET DESTROYED` });
            }
          }
          gs.beams.push({ t: Date.now() });
          gs.power = Math.max(0, gs.power - 8);
        }
        break;

      case 'UNARM_GUN':
        if (gs.gunArmed && !gs.gunUnarming) {
          gs.gunUnarming = true;
          setTimeout(() => {
            if (lobbies[lobbyId]) {
              lobbies[lobbyId].gs.gunArmed = false;
              lobbies[lobbyId].gs.gunUnarming = false;
            }
          }, 1000);
        }
        break;

      case 'ALLOC_POWER':
        gs.powerAlloc = action.to;
        break;

      case 'VALVE_TURN':
        if (action.speed > 0.3) {
          gs.power = Math.min(100, gs.power + action.speed * 0.3);
        }
        break;
    }
  });

  // ── Chat / comms broadcast
  socket.on('comms_msg', (payload) => {
    const lobbyId = socket.data.lobbyId;
    if (!lobbyId) return;
    io.to(lobbyId).emit('comms_msg', payload);
  });

  // ── Disconnect
  socket.on('disconnect', () => {
    const lobbyId = socket.data.lobbyId;
    const name = socket.data.name || socket.id;
    if (lobbyId && lobbies[lobbyId]) {
      delete lobbies[lobbyId].players[socket.id];
      io.to(lobbyId).emit('comms_msg', { type: 'sys', text: `${name} has left the vessel` });
      io.to(lobbyId).emit('players_update', lobbies[lobbyId].players);

      // Clean up empty lobbies
      if (Object.keys(lobbies[lobbyId].players).length === 0) {
        clearInterval(lobbies[lobbyId].tickInterval);
        delete lobbies[lobbyId];
        console.log(`[LOBBY] ${lobbyId} disbanded — no crew remaining`);
      }
      broadcastLobbyList();
    }
    console.log(`[DISCONNECT] ${socket.id} (${name})`);
  });
});

function broadcastLobbyList() {
  const list = Object.values(lobbies).map(l => ({
    id: l.id,
    name: l.name,
    playerCount: Object.keys(l.players).length
  }));
  io.emit('lobby_list', list);
}

function roleLabel(role) {
  const map = { sensor: 'SENSOR TECH', tactical: 'TACTICAL OPS', power: 'POWER GRID', observer: 'OBSERVER' };
  return map[role] || role;
}

server.listen(PORT, () => {
  console.log(`\n╔══════════════════════════════════════╗`);
  console.log(`║  STARSHIP TERMINAL MK-IV — SERVER    ║`);
  console.log(`║  Running on http://localhost:${PORT}    ║`);
  console.log(`║  Share your IP:${PORT} with crew       ║`);
  console.log(`╚══════════════════════════════════════╝\n`);
});
