// STARSHIP TERMINAL MK-IV // THE QUIET  --  game server
// Run: npm install && node server.js   (then open http://localhost:3000)

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const MAX_CREW = 50;
const ROLES = ['sensor', 'tactical', 'power', 'observer'];
const ROLE_NAMES = { sensor: 'SENSOR TECH', tactical: 'TACTICAL', power: 'POWER GRID', observer: 'OBSERVER' };

// ---- tuning -------------------------------------------------------------
const RADAR_DRAW = 3;      // power/sec while radar is on
const GUN_DRAW = 4;        // power/sec while gun is arming/armed
const FIRE_COST = 6;       // power per shot
const REGEN_PER_RAD = 0.95;// power per radian of clockwise valve turn (~6 per full turn)
const ARM_MS = 2000;
const DISARM_MS = 1000;
const HIT_ARC = 10;        // degrees of tolerance between last-known bearing and reality

const AMBIENT = [
  ['HULL CREAKS.', 'creak'],
  ['SOMETHING SCRAPES ALONG THE HULL.', 'scrape'],
  ['NO CONTACTS. THAT MEANS NOTHING.', null],
  ['THE SILENCE IS LOUDER THAN IT SHOULD BE.', null],
  ['IT KNOWS WE ARE HERE.', null],
  ['KEEP YOUR VOICES DOWN.', null],
  ['A SOUND, ONCE. THEN NOTHING.', 'creak'],
  ['PRESSURE SHIFT. CAUSE UNKNOWN.', 'creak'],
  ['THE LIGHTS DIM FOR A MOMENT.', 'flicker'],
  ['DID ANYONE ELSE HEAR THAT?', null],
  ['IT IS CLOSER THAN IT WAS.', null],
  ['NOTHING OUT THERE. NOTHING AT ALL.', null]
];

const lobbies = {};

// ---- helpers ------------------------------------------------------------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a, b) => a + Math.random() * (b - a);
const angDiff = (a, b) => Math.abs((((a - b + 540) % 360) + 360) % 360 - 180);
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>&"'`]/g, '').trim().slice(0, n);

function sys(l, text, type) { io.to(l.id).emit('comms', { type: type || 'sys', text }); }

function crewList(l) { return Object.values(l.players).map(p => ({ n: p.name, r: p.role })); }

function lobbyList() {
  return Object.values(lobbies).map(l => {
    const roles = { sensor: 0, tactical: 0, power: 0, observer: 0 };
    Object.values(l.players).forEach(p => roles[p.role]++);
    return { id: l.id, name: l.name, count: Object.keys(l.players).length, roles };
  });
}
function broadcastLobbies() { io.emit('lobbies', lobbyList()); }

// ---- lobby / game state -------------------------------------------------
function newEnemy(l, far) {
  return {
    id: ++l.eid,
    b: rnd(0, 360),
    r: far ? rnd(92, 100) : rnd(70, 100),
    hp: 100,
    mv: rnd(2, 5),     // seconds left of moving
    hold: 0,           // seconds left of holding still (stalking)
    sp: rnd(1.3, 2.4), // units/sec while moving
    drift: rnd(-6, 6)  // deg/sec bearing drift
  };
}

function resetLobby(l, first) {
  l.gs = {
    power: 70, hull: 100, alloc: 'none', radarOn: false,
    gun: 'safe', gunEnd: 0, gunTotal: 0,
    target: null, over: false, kills: 0, regen: 0, t0: Date.now(), endSecs: 0
  };
  l.enemies = [];
  for (let i = 0; i < 2; i++) l.enemies.push(newEnemy(l));
  const now = Date.now();
  l.nextSpawn = now + 8000;
  l.nextAmb = now + rnd(15000, 30000);
  l.blackout = false;
  l.regenAdded = 0;
  l.draw = 0;
  l.last = now;
  if (!first) {
    io.to(l.id).emit('reset');
    sys(l, 'SYSTEMS REBOOTED. THE QUIET RETURNS.');
  }
}

function newLobby(id, name) {
  const l = { id, name, players: {}, enemies: [], eid: 0, gs: null, lastFire: 0, lastChat: {}, lastValve: {}, timer: null };
  resetLobby(l, true);
  l.timer = setInterval(() => tick(l), 100);
  return l;
}

function pub(l) {
  const g = l.gs, now = Date.now();
  return {
    power: +g.power.toFixed(1), hull: Math.round(g.hull), alloc: g.alloc,
    radarOn: g.radarOn, gun: g.gun, gunLeft: Math.max(0, g.gunEnd - now), gunTotal: g.gunTotal,
    target: g.target, over: g.over, kills: g.kills, draw: +l.draw.toFixed(1), regen: +g.regen.toFixed(1),
    crew: Object.keys(l.players).length,
    secs: g.over ? g.endSecs : Math.floor((now - g.t0) / 1000)
  };
}

function strike(l, e) {
  const g = l.gs;
  g.hull = Math.max(0, g.hull - rnd(10, 16));
  e.r = rnd(55, 70);
  io.to(l.id).emit('strike', { hull: Math.round(g.hull) });
  sys(l, 'SOMETHING STRUCK THE HULL.', 'alert');
  if (g.hull <= 0) {
    g.over = true;
    g.radarOn = false;
    g.gun = 'safe';
    g.endSecs = Math.floor((Date.now() - g.t0) / 1000);
    l.resetAt = Date.now() + 10000;
    io.to(l.id).emit('comms', { type: 'alert', text: 'HULL BREACH. VESSEL LOST.' });
  }
}

function tick(l) {
  const now = Date.now();
  const dt = Math.min(0.5, (now - l.last) / 1000);
  l.last = now;
  const g = l.gs;

  if (g.over) {
    if (now >= l.resetAt) resetLobby(l, false);
    io.to(l.id).emit('state', pub(l));
    return;
  }

  // power routing: systems only work on the line that is powered
  if (g.alloc !== 'sensor') g.radarOn = false;
  if (g.alloc !== 'tactical' && g.gun !== 'safe') g.gun = 'safe';

  if (g.gun === 'arming' && now >= g.gunEnd) { g.gun = 'armed'; g.gunEnd = 0; }
  if (g.gun === 'disarming' && now >= g.gunEnd) { g.gun = 'safe'; g.gunEnd = 0; }

  // power drain / regen
  let draw = 0;
  if (g.radarOn) draw += RADAR_DRAW;
  if (g.gun === 'armed' || g.gun === 'arming') draw += GUN_DRAW;
  l.draw = draw;
  g.power = clamp(g.power - draw * dt, 0, 100);
  g.regen = g.regen * 0.8 + (l.regenAdded / Math.max(dt, 0.05)) * 0.2;
  l.regenAdded = 0;

  if (g.power <= 0) {
    g.radarOn = false;
    g.gun = 'safe';
    if (!l.blackout) { l.blackout = true; sys(l, 'POWER RESERVE DEPLETED. ALL SYSTEMS DARK.', 'alert'); }
  } else if (g.power > 8) l.blackout = false;

  // enemies stalk: creep closer, stop, creep again
  for (const e of l.enemies) {
    if (e.hold > 0) {
      e.hold -= dt;
      e.b = (e.b + e.drift * 0.15 * dt + 360) % 360;
      continue;
    }
    e.mv -= dt;
    if (e.mv <= 0) { e.hold = rnd(2, 5); e.mv = rnd(3, 6); e.drift = rnd(-6, 6); }
    e.r -= e.sp * dt;
    e.b = (e.b + e.drift * dt + 360) % 360;
    if (e.r <= 9) { strike(l, e); if (g.over) break; }
  }
  if (g.over) { io.to(l.id).emit('state', pub(l)); return; }

  // spawn
  const crew = Object.keys(l.players).length;
  const want = clamp(2 + Math.floor(crew / 5), 2, 8);
  if (l.enemies.length < want && now >= l.nextSpawn) {
    l.enemies.push(newEnemy(l, true));
    l.nextSpawn = now + rnd(6000, 14000);
  }

  // target tracking: only live while radar is on
  if (g.target) {
    const e = l.enemies.find(x => x.id === g.target.id);
    if (!e) g.target = null;
    else if (g.radarOn) { g.target.b = e.b; g.target.r = e.r; g.target.hp = e.hp; g.target.stale = false; }
    else g.target.stale = true;
  }

  // ambient dread
  if (now >= l.nextAmb) {
    const [text, snd] = AMBIENT[Math.floor(Math.random() * AMBIENT.length)];
    io.to(l.id).emit('comms', { type: 'amb', text, snd });
    l.nextAmb = now + rnd(20000, 45000);
  }

  io.to(l.id).emit('state', pub(l));
  io.to(l.id + ':sensor').emit('radar', g.radarOn
    ? l.enemies.map(e => ({ id: e.id, b: +e.b.toFixed(1), r: +e.r.toFixed(1) }))
    : []);
}

// ---- membership ---------------------------------------------------------
function leave(socket) {
  const id = socket.data && socket.data.lobbyId;
  if (!id) return;
  const name = socket.data.name;
  socket.leave(id);
  socket.leave(id + ':sensor');
  socket.data = {};
  const l = lobbies[id];
  if (!l) return;
  delete l.players[socket.id];
  if (!Object.keys(l.players).length) {
    clearInterval(l.timer);
    delete lobbies[id];
  } else {
    sys(l, `${name} LEFT THE VESSEL.`);
    io.to(id).emit('crew', crewList(l));
  }
  broadcastLobbies();
}

function addPlayer(socket, l, name, role) {
  leave(socket);
  l.players[socket.id] = { name, role };
  socket.join(l.id);
  if (role === 'sensor') socket.join(l.id + ':sensor');
  socket.data = { lobbyId: l.id, name, role };
  socket.emit('joined', { id: l.id, name: l.name, role, crew: crewList(l), gs: pub(l) });
  io.to(l.id).emit('crew', crewList(l));
  sys(l, `${name} BOARDED AS ${ROLE_NAMES[role]}.`);
  broadcastLobbies();
}

function genId() {
  let id;
  do { id = Math.random().toString(36).slice(2, 6).toUpperCase(); } while (lobbies[id]);
  return id;
}

// ---- sockets ------------------------------------------------------------
io.on('connection', (socket) => {
  socket.data = {};
  socket.emit('lobbies', lobbyList());
  socket.on('get_lobbies', () => socket.emit('lobbies', lobbyList()));

  socket.on('create_lobby', (d) => {
    d = d || {};
    const role = ROLES.includes(d.role) ? d.role : null;
    const name = clean(d.name, 20) || 'UNNAMED';
    const player = clean(d.player, 16) || 'ANON';
    if (!role) return socket.emit('toast', 'SELECT A STATION.');
    const l = newLobby(genId(), name);
    lobbies[l.id] = l;
    addPlayer(socket, l, player, role);
  });

  socket.on('join_lobby', (d) => {
    d = d || {};
    const l = lobbies[d.id];
    const role = ROLES.includes(d.role) ? d.role : null;
    if (!l) return socket.emit('toast', 'VESSEL NOT FOUND.');
    if (!role) return socket.emit('toast', 'SELECT A STATION.');
    if (Object.keys(l.players).length >= MAX_CREW) return socket.emit('toast', 'VESSEL AT CAPACITY (50).');
    addPlayer(socket, l, clean(d.player, 16) || 'ANON', role);
  });

  socket.on('leave', () => leave(socket));
  socket.on('disconnect', () => leave(socket));

  // helper: lobby + role gate
  const ctx = (role) => {
    const l = lobbies[socket.data.lobbyId];
    if (!l || l.gs.over) return null;
    if (role && socket.data.role !== role) return null;
    return l;
  };
  const toast = (m) => socket.emit('toast', m);

  socket.on('chat', (text) => {
    const l = lobbies[socket.data.lobbyId];
    if (!l) return;
    const now = Date.now();
    if (now - (l.lastChat[socket.id] || 0) < 400) return;
    l.lastChat[socket.id] = now;
    text = clean(text, 80);
    if (!text) return;
    io.to(l.id).emit('comms', { type: 'chat', who: socket.data.name, role: ROLE_NAMES[socket.data.role], text });
  });

  // SENSOR
  socket.on('radar', () => {
    const l = ctx('sensor'); if (!l) return;
    const g = l.gs;
    if (g.radarOn) { g.radarOn = false; return; }
    if (g.alloc !== 'sensor') return toast('NO POWER ROUTED TO SENSOR ARRAY. ASK POWER GRID.');
    if (g.power <= 2) return toast('POWER RESERVE TOO LOW.');
    g.radarOn = true;
  });

  socket.on('report', (id) => {
    const l = ctx('sensor'); if (!l) return;
    const g = l.gs;
    if (!g.radarOn) return toast('RADAR OFFLINE.');
    const e = l.enemies.find(x => x.id === id);
    if (!e) return toast('CONTACT LOST.');
    g.target = { id: e.id, b: e.b, r: e.r, hp: e.hp, stale: false };
    sys(l, `${socket.data.name}: CONTACT E${e.id} BRG ${Math.round(e.b)} RNG ${Math.round(e.r)} -> TACTICAL.`, 'alert');
  });

  // TACTICAL
  socket.on('arm', () => {
    const l = ctx('tactical'); if (!l) return;
    const g = l.gs;
    if (g.gun !== 'safe') return;
    if (g.alloc !== 'tactical') return toast('NO POWER ROUTED TO WEAPONS. ASK POWER GRID.');
    if (g.power <= 5) return toast('POWER RESERVE TOO LOW.');
    g.gun = 'arming'; g.gunTotal = ARM_MS; g.gunEnd = Date.now() + ARM_MS;
  });

  socket.on('disarm', () => {
    const l = ctx('tactical'); if (!l) return;
    const g = l.gs;
    if (g.gun !== 'armed' && g.gun !== 'arming') return;
    g.gun = 'disarming'; g.gunTotal = DISARM_MS; g.gunEnd = Date.now() + DISARM_MS;
  });

  socket.on('fire', () => {
    const l = ctx('tactical'); if (!l) return;
    const g = l.gs, now = Date.now();
    if (now - l.lastFire < 800) return;
    if (g.gun !== 'armed') return toast('WEAPON NOT ARMED.');
    if (!g.target) return toast('NO TARGET DATA.');
    if (g.power < FIRE_COST) return toast('INSUFFICIENT POWER TO FIRE.');
    l.lastFire = now;
    g.power -= FIRE_COST;
    const e = l.enemies.find(x => x.id === g.target.id);
    const hit = !!e && angDiff(e.b, g.target.b) <= HIT_ARC;
    io.to(l.id).emit('beam', { hit });
    const who = socket.data.name;
    if (hit) {
      e.hp -= 34;
      if (e.hp <= 0) {
        l.enemies = l.enemies.filter(x => x !== e);
        g.kills++;
        g.target = null;
        sys(l, `${who}: CONTACT E${e.id} DESTROYED.`, 'fire');
      } else {
        e.r = Math.min(100, e.r + 16);
        sys(l, `${who}: DIRECT HIT ON E${e.id}. IT BACKS AWAY. FOR NOW.`, 'fire');
      }
    } else {
      sys(l, `${who}: SHOT MISSED. NOTHING AT THAT BEARING.`, 'fire');
    }
  });

  // POWER GRID
  socket.on('alloc', (to) => {
    const l = ctx('power'); if (!l) return;
    if (!['sensor', 'tactical', 'none'].includes(to)) return;
    if (l.gs.alloc === to) return;
    l.gs.alloc = to;
    sys(l, `${socket.data.name}: POWER ROUTED -> ${to === 'none' ? 'NOTHING' : to.toUpperCase()}.`);
  });

  socket.on('valve', (rad) => {
    const l = ctx('power'); if (!l) return;
    const now = Date.now();
    if (now - (l.lastValve[socket.id] || 0) < 60) return;
    l.lastValve[socket.id] = now;
    rad = clamp(Number(rad) || 0, 0, 1.6);
    const add = rad * REGEN_PER_RAD;
    l.gs.power = clamp(l.gs.power + add, 0, 100);
    l.regenAdded += add;
  });
});

server.listen(PORT, () => {
  console.log(`STARSHIP TERMINAL MK-IV // THE QUIET  --  http://localhost:${PORT}`);
});
