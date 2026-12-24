import type { WebSocket } from 'ws';
import twilio from 'twilio';
import { generateMayaReplyStream, buildWelcomeGreeting } from './agent.js';
import {
  appendTranscript,
  executeMissionTool,
  getOrCreateSessionByCaller,
  notifyListeners,
  pushDtmfDigit,
} from './mission.js';
import type { ConversationRelayInbound, MissionSession } from './types.js';

function sendRelayText(ws: WebSocket, token: string, last: boolean): void {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(
    JSON.stringify({
      type: 'text',
      token,
      last,
      interruptible: true,
    })
  );
}

export function buildConversationRelayTwiml(params: {
  wsUrl: string;
  welcomeGreeting: string;
  callerId?: string;
}): string {
  const response = new twilio.twiml.VoiceResponse();
  const connect = response.connect();
  const relay = connect.conversationRelay({
    url: params.wsUrl,
    welcomeGreeting: params.welcomeGreeting,
    voice: 'en-US-Journey-F',
    ttsProvider: 'google',
    language: 'en-US',
    dtmfDetection: true,
    interruptible: 'any',
  } as Record<string, unknown>);
  if (params.callerId) {
    relay.parameter({ name: 'callerId', value: params.callerId });
  }
  return response.toString();
}

export function attachConversationRelayWs(ws: WebSocket, fallbackSessionId?: string): void {
  let activeSession: MissionSession | null = null;
  let currentAbort: AbortController | null = null;
  let currentPartialSpoken = '';

  async function processCallerPrompt(promptText: string, speakerLabel: 'CALLER' | 'SYSTEM' = 'CALLER'): Promise<void> {
    if (!activeSession) return;
    if (currentAbort) {
      currentAbort.abort();
    }
    const abort = new AbortController();
    currentAbort = abort;
    currentPartialSpoken = '';

    if (speakerLabel === 'CALLER') {
      appendTranscript(activeSession, 'CALLER', promptText);
    }

    const { fullText, latencyMs } = await generateMayaReplyStream({
      session: activeSession,
      callerUtterance: promptText,
      signal: abort.signal,
      onToken: (tok) => {
        if (abort.signal.aborted) return;
        currentPartialSpoken += tok;
        sendRelayText(ws, tok, false);
      },
    });

    if (!abort.signal.aborted) {
      sendRelayText(ws, '', true);
      if (fullText) {
        appendTranscript(activeSession, 'MAYA', fullText, { latencyMs });
      }
    }
    if (currentAbort === abort) {
      currentAbort = null;
    }
  }

  ws.on('message', async (raw) => {
    let msg: ConversationRelayInbound;
    try {
      msg = JSON.parse(raw.toString()) as ConversationRelayInbound;
    } catch {
      return;
    }

    if (msg.type === 'setup') {
      const caller = msg.customParameters?.callerId || msg.from || msg.sessionId || fallbackSessionId || 'browser-caller';
      const { session, returningCaller } = getOrCreateSessionByCaller(caller, msg.sessionId, msg.callSid);
      activeSession = session;
      const greeting = buildWelcomeGreeting(session, returningCaller);
      appendTranscript(session, 'MAYA', greeting, { latencyMs: 0 });
      return;
    }

    if (!activeSession) {
      const { session } = getOrCreateSessionByCaller(fallbackSessionId ?? 'ws-caller');
      activeSession = session;
    }

    if (msg.type === 'interrupt') {
      if (currentAbort) {
        currentAbort.abort();
        currentAbort = null;
      }
      const heard = (msg.utteranceUntilInterrupt || currentPartialSpoken || '').trim();
      if (heard) {
        activeSession.chatHistory.push({
          role: 'model',
          text: `${heard} [INTERRUPTED BY CALLER]`,
        });
        appendTranscript(activeSession, 'MAYA', `${heard} — [INTERRUPTED]`, { interrupted: true });
      }
      return;
    }

    if (msg.type === 'dtmf') {
      const { completedPin } = pushDtmfDigit(activeSession, msg.digit);
      if (completedPin) {
        const res = executeMissionTool(activeSession, 'enter_airlock_override', { pin: completedPin });
        const promptNotice = res.ok
          ? `SYSTEM EVENT: Caller dialed 4-digit keypad override PIN ${completedPin} and it SUCCEEDED (${String(res.message)}). React immediately!`
          : `SYSTEM EVENT: Caller dialed keypad PIN ${completedPin} and it FAILED: ${String(res.error)}. React urgently!`;
        await processCallerPrompt(promptNotice, 'SYSTEM');
      }
      return;
    }

    if (msg.type === 'prompt' && msg.voicePrompt?.trim()) {
      await processCallerPrompt(msg.voicePrompt.trim(), 'CALLER');
      return;
    }

    if (msg.type === 'error') {
      appendTranscript(activeSession, 'SYSTEM', `Twilio relay error: ${msg.description ?? 'unknown'}`);
      notifyListeners(activeSession);
    }
  });

  ws.on('close', () => {
    if (currentAbort) currentAbort.abort();
  });
}

export function isTwilioConfigured(): boolean {
  const sid = process.env.TWILIO_ACCOUNT_SID ?? '';
  const token = process.env.TWILIO_AUTH_TOKEN ?? '';
  const num = process.env.TWILIO_PHONE_NUMBER ?? '';
  return (
    sid.startsWith('AC') &&
    !sid.includes('xxxx') &&
    token.length > 10 &&
    !token.includes('your_') &&
    num.startsWith('+') &&
    !num.includes('xxxx')
  );
}

export function isVoiceSdkConfigured(): boolean {
  const key = process.env.TWILIO_API_KEY_SID ?? '';
  const secret = process.env.TWILIO_API_KEY_SECRET ?? '';
  const app = process.env.TWILIO_TWIML_APP_SID ?? '';
  return (
    isTwilioConfigured() &&
    key.startsWith('SK') &&
    secret.length > 10 &&
    app.startsWith('AP')
  );
}

export function generateVoiceAccessToken(identity: string): string | null {
  if (!isVoiceSdkConfigured()) return null;
  const AccessToken = twilio.jwt.AccessToken;
  const VoiceGrant = AccessToken.VoiceGrant;
  const token = new AccessToken(
    process.env.TWILIO_ACCOUNT_SID!,
    process.env.TWILIO_API_KEY_SID!,
    process.env.TWILIO_API_KEY_SECRET!,
    { identity, ttl: 3600 }
  );
  token.addGrant(
    new VoiceGrant({
      outgoingApplicationSid: process.env.TWILIO_TWIML_APP_SID!,
      incomingAllow: false,
    })
  );
  return token.toJwt();
}

export async function triggerOutboundCall(toPhone: string, webhookBaseUrl: string): Promise<{ callSid: string }> {
  const client = twilio(process.env.TWILIO_ACCOUNT_SID!, process.env.TWILIO_AUTH_TOKEN!);
  const twimlUrl = `${webhookBaseUrl}/twiml?caller=${encodeURIComponent(toPhone)}`;
  const call = await client.calls.create({
    to: toPhone,
    from: process.env.TWILIO_PHONE_NUMBER!,
    url: twimlUrl,
    method: 'POST',
  });
  return { callSid: call.sid };
}
