# AIRLOCK-9 — Live Voice-First Orbital Crisis NPC

Built for the **Twilio Voice AI Hackathon** (**Track 2: The Voice-First NPC**).

**Live App & Mission Control HUD:** [https://airlock-9.onrender.com](https://airlock-9.onrender.com) *(hosted on Render free tier — allow ~45s if waking from idle)*

Commander **Maya Rao (`VANGUARD-7`)** is trapped inside flooded Orbital Station **Bay 4** as oxygen drops and CO₂ climbs. Callers act as **Mission Control** over a live phone call (or Browser Voice Link), coordinating in real time across voice interruptions, cross-media telemetry clues, keypad DTMF overrides, and stateful tool execution to rescue her before oxygen runs out.

---

## Architecture

```text
Caller Phone / Twilio Voice JS SDK (@twilio/voice-sdk)
        │  PSTN / WebRTC Voice
        ▼
Twilio Voice Webhook (POST /twiml) ──▶ <Connect><ConversationRelay url="wss://.../ws/conversation-relay"/></Connect>
        │  Bi-directional JSON Stream (setup · prompt · interrupt · dtmf · text tokens)
        ▼
Node.js + Express + WebSocket Server (server/twilioHandler.ts)
        │  Streams tokens & aborts mid-sentence on caller barge-in
        ▼
Google Gemini Function-Calling Engine (server/agent.ts)
        ├── Tools: inspect_telemetry · seal_bulkhead · toggle_breaker · enter_airlock_override · activate_rescue_beacon
        └── SSE /api/stream ──▶ Mission Control React HUD (Oxygen · CO2 · Breakers · Secret PIN Clue 4729 · Transcript)
```

---

## Key Features
1. **Twilio ConversationRelay Token Streaming & Barge-In (`server/twilioHandler.ts`):** Streams Gemini tokens straight to Twilio TTS (`en-US-Journey-F`) and aborts in-flight generation immediately on `interrupt` events while preserving `utteranceUntilInterrupt` context so Maya knows where you cut her off.
2. **Cross-Media Phone + Live Web HUD Puzzle (`server/mission.ts`):** Maya cannot see the 4-digit override code (`4729`) shown exclusively on the Mission Control HUD—callers read it aloud or punch `4729` directly on their phone keypad (`dtmf` events) after enabling `cryoCoolant` and `auxPower`.
3. **Cross-Call Persistent Memory (`data/sessions.json`):** Keyed by Caller ID; if you hang up mid-crisis and call back later, Maya remembers your previous progress, remaining oxygen, and trust score.
4. **3-Way Judge Access:** Dial-in Twilio phone number, rate-limited Outbound Call Trigger (`POST /api/call-me`), and Browser Softphone / ConversationRelay Radio Link directly on the hosted UI.

---

## Quick Start

```bash
npm install
npm --prefix client install
cp .env.example .env
# Fill GEMINI_API_KEY and Twilio credentials in .env
npm run build
npm start
```

Run the automated 6-turn ConversationRelay + Interruption + DTMF + Anti-Character-Break evaluation suite:
```bash
npm run test:sim
```

---

## License

MIT — see [LICENSE](./LICENSE).
