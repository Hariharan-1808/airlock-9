import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer } from 'ws';
import { buildWelcomeGreeting } from './agent.js';
import {
  getLatestSession,
  getOrCreateSessionByCaller,
  loadPersistedSessions,
  resetMissionSession,
  startTelemetryDriftLoop,
  subscribeMission,
} from './mission.js';
import {
  attachConversationRelayWs,
  buildConversationRelayTwiml,
  generateVoiceAccessToken,
  isTwilioConfigured,
  isVoiceSdkConfigured,
  triggerOutboundCall,
} from './twilioHandler.js';

const PORT = Number(process.env.PORT || 3002);
const app = express();
app.set('trust proxy', true);

app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// Simple IP rate limiter for /api/call-me (Anti-Fraud protection)
const callCooldownByIp = new Map<string, number>();

function resolvePublicBaseUrl(req: express.Request): string {
  const configured = process.env.PUBLIC_BASE_URL?.trim();
  if (configured && !configured.includes('localhost')) {
    return configured.replace(/\/+$/, '');
  }
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const host = req.get('host') || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

app.get('/api/health', (_req, res) => {
  const geminiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  const num = process.env.TWILIO_PHONE_NUMBER?.trim() ?? '';
  res.json({
    ok: true,
    service: 'AIRLOCK-9 Voice-First NPC',
    geminiConfigured: geminiKey.length > 10 && !geminiKey.includes('your_'),
    geminiModel: process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite',
    twilioConfigured: isTwilioConfigured(),
    voiceSdkConfigured: isVoiceSdkConfigured(),
    twilioPhoneDisplay: isTwilioConfigured() ? num : null,
  });
});

app.get('/api/mission', (_req, res) => {
  res.json(getLatestSession());
});

app.post('/api/mission/reset', (req, res) => {
  const sid = typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined;
  res.json(resetMissionSession(sid));
});

app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`data: ${JSON.stringify(getLatestSession())}\n\n`);
  const unsub = subscribeMission((session) => {
    res.write(`data: ${JSON.stringify(session)}\n\n`);
  });
  req.on('close', unsub);
});

// Twilio incoming / outbound call TwiML webhook
app.post('/twiml', (req, res) => {
  const baseUrl = resolvePublicBaseUrl(req);
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/ws/conversation-relay';
  const caller =
    String(req.query.caller || req.body?.From || req.body?.Caller || req.body?.CallSid || 'voice-caller');
  const { session, returningCaller } = getOrCreateSessionByCaller(caller, undefined, req.body?.CallSid);
  const greeting = buildWelcomeGreeting(session, returningCaller);
  const xml = buildConversationRelayTwiml({
    wsUrl,
    welcomeGreeting: greeting,
    callerId: caller,
  });
  res.type('text/xml').send(xml);
});

// Twilio Voice JS SDK Access Token for browser softphone calls
app.post('/api/voice/token', (_req, res) => {
  const identity = `mission-ctrl-${Date.now().toString(36)}`;
  const token = generateVoiceAccessToken(identity);
  if (!token) {
    res.status(400).json({
      error: 'Twilio Voice SDK not configured yet. Add TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET, and TWILIO_TWIML_APP_SID or use Simulated Live Radio Mode.',
    });
    return;
  }
  res.json({ token, identity });
});

// Protected Outbound Call Trigger so judges can test via their phone
app.post('/api/call-me', async (req, res) => {
  const phone = String(req.body?.phoneNumber ?? '').trim();
  const accessCode = String(req.body?.accessCode ?? '').trim();
  const expectedCode = process.env.CALL_TRIGGER_ACCESS_CODE || 'AIRLOCK2027';

  if (accessCode !== expectedCode) {
    res.status(403).json({ error: 'Invalid Mission Control access code.' });
    return;
  }
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    res.status(400).json({ error: 'Enter a valid E.164 phone number (e.g. +14155551234).' });
    return;
  }
  if (!isTwilioConfigured()) {
    res.status(400).json({
      error: 'Twilio Voice credentials not configured yet. Once $25 promo credits are redeemed, add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER to .env.',
    });
    return;
  }

  const ip = req.ip || 'unknown';
  const last = callCooldownByIp.get(ip) ?? 0;
  if (Date.now() - last < 45_000) {
    res.status(429).json({ error: 'Please wait 45 seconds between outbound test calls.' });
    return;
  }
  callCooldownByIp.set(ip, Date.now());

  try {
    const baseUrl = resolvePublicBaseUrl(req);
    const result = await triggerOutboundCall(phone, baseUrl);
    res.json({ ok: true, callSid: result.callSid, dialing: phone });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Outbound call failed';
    res.status(500).json({ error: msg });
  }
});

// Serve production Vite build when present
const clientDist = path.join(process.cwd(), 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/twiml') || req.path.startsWith('/ws')) {
      next();
      return;
    }
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/conversation-relay' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const sid = url.searchParams.get('sessionId') ?? undefined;
  attachConversationRelayWs(ws, sid);
});

export async function startServer(port = PORT): Promise<http.Server> {
  await loadPersistedSessions();
  startTelemetryDriftLoop();
  return new Promise((resolve) => {
    server.listen(port, () => {
      console.log(`AIRLOCK-9 Mission Control listening on http://localhost:${port}`);
      resolve(server);
    });
  });
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  void startServer();
}
