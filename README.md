# STARSHIP TERMINAL MK-IV // THE QUIET

Multiplayer terminal crew game. Node + Socket.io. Up to 50 crew per vessel.

## Run
```
npm install
node server.js
# open http://localhost:3000
```
Play with friends worldwide: `ngrok http 3000`, or deploy to Render / Railway / Fly.io
(start command: `node server.js`, it reads the PORT env var).

## Roles
- SENSOR TECH: radar is the only window outside. Radar draws power. Click a blip, transmit it to Tactical (one target at a time).
- TACTICAL: arm (2s), fire, disarm (1s). Armed gun drains power. Shoots at the reported bearing; if radar is off the target goes LAST KNOWN and can be missed.
- POWER GRID: routes power to ONE line (sensor or weapons) and spins the valve clockwise to regenerate.
- OBSERVER: read-only diagnostics.

Systems only work on the powered line. Switch power and the other system goes dark.
Press M to mute.
