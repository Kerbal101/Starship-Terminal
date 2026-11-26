# STARSHIP TERMINAL MK-IV
### Real-time multiplayer WebSocket game

---

## QUICK START (Local)

```bash
# 1. Install dependencies
npm install

# 2. Start the server
node server.js

# 3. Open your browser
http://localhost:3000
```

Players on your **local network** can connect at:
`http://YOUR_LOCAL_IP:3000`

Find your local IP:
- Windows: `ipconfig` → look for IPv4 Address
- Mac/Linux: `ifconfig` or `ip addr`

---

## PLAY OVER THE INTERNET (Free Hosting Options)

To let players from **anywhere in the world** connect, deploy to one of these:

---

### Option A — Railway (Easiest, Free Tier)
1. Go to https://railway.app and sign up
2. Click **New Project → Deploy from GitHub**
3. Push this folder to a GitHub repo first, then connect it
4. Railway auto-detects Node.js and runs `npm start`
5. It gives you a public URL like `https://starship-terminal.up.railway.app`

---

### Option B — Render (Free Tier)
1. Go to https://render.com and sign up
2. Click **New → Web Service**
3. Connect your GitHub repo
4. Set:
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
5. Deploy — you get a public URL automatically

---

### Option C — Fly.io (Free Tier)
```bash
# Install flyctl
curl -L https://fly.io/install.sh | sh

# Login and deploy
fly auth login
fly launch
fly deploy
```

---

### Option D — Run locally, expose with ngrok (instant, no deploy)
```bash
# Install ngrok: https://ngrok.com
ngrok http 3000
```
ngrok gives you a public HTTPS URL instantly. Share it with anyone.
**No account needed for short sessions.**

---

## HOW TO PLAY

### Roles:
| Role | Duty |
|------|------|
| **SENSOR TECH** | Toggle radar on/off. Spots red triangle enemies on sweep. Reports contacts to crew. |
| **TACTICAL OPS** | Receives reported targets. Arms weapon (2s), fires blue beams, then unarms (1s). |
| **POWER GRID** | Routes power to Sensor or Tactical (one at a time). Turns valve to regenerate power. |
| **OBSERVER** | Command overview. Sees all comms. No direct controls. |

### The Chain:
```
POWER GRID → allocates power to SENSOR
SENSOR TECH → turns radar on, spots enemy, broadcasts contact
POWER GRID → switches power to TACTICAL
TACTICAL OPS → arms gun, fires, unarms
Repeat.
```

### Power Rules:
- Radar ON = drains power continuously
- Gun ARMED = drains power continuously  
- Only ONE system can receive power at a time
- Power Grid person must valve-spin to regenerate
- If power hits 0 → everything goes offline

---

## DEPLOYMENT NOTES

- The server handles all game logic (enemies, power, tick)
- Up to 50 players per lobby
- Lobbies auto-clean when all players leave
- No database needed — all state is in memory

## PORT

Default: `3000`  
Change with environment variable: `PORT=8080 node server.js`
