import fs from 'node:fs/promises';
import path from 'node:path';
import type { BreakerState, MissionSession, ToolEvent, TranscriptEntry } from './types.js';

const DATA_FILE = path.join(process.cwd(), 'data', 'sessions.json');
const DEFAULT_PIN = '4729';

const sessions = new Map<string, MissionSession>();
const callerToSession = new Map<string, string>();
const listeners = new Set<(session: MissionSession) => void>();

let activeSessionId: string | null = null;
let dtmfBuffer = new Map<string, string>();

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createInitialSession(sessionId: string, callerId: string, callSid?: string): MissionSession {
  const ts = nowIso();
  return {
    sessionId,
    callerId,
    callSid,
    callCount: 1,
    createdAt: ts,
    updatedAt: ts,
    outcome: 'ACTIVE',
    oxygenPct: 24.5,
    co2Pct: 3.4,
    hullIntegrityPct: 68,
    thermalTempC: 47.2,
    trustScore: 55,
    breakers: {
      auxPower: false,
      cryoCoolant: false,
      purgeValve: false,
      beaconRelay: false,
    },
    bulkheadSealed: false,
    airlockUnlocked: false,
    pinAttempts: 0,
    requiredPin: DEFAULT_PIN,
    rescueSmsSent: false,
    transcript: [],
    toolEvents: [],
    chatHistory: [],
  };
}

export async function loadPersistedSessions(): Promise<void> {
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw) as MissionSession[];
    for (const s of parsed) {
      sessions.set(s.sessionId, s);
      callerToSession.set(s.callerId, s.sessionId);
      activeSessionId = s.sessionId;
    }
  } catch {
    // First run; no saved file yet
  }
}

async function persistSessions(): Promise<void> {
  try {
    await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
    await fs.writeFile(DATA_FILE, JSON.stringify([...sessions.values()], null, 2), 'utf8');
  } catch (err) {
    console.error('Failed persisting sessions:', err);
  }
}

export function notifyListeners(session: MissionSession): void {
  session.updatedAt = nowIso();
  activeSessionId = session.sessionId;
  for (const fn of listeners) {
    try {
      fn(session);
    } catch {
      // Ignore closed SSE subscriber
    }
  }
  void persistSessions();
}

export function subscribeMission(listener: (session: MissionSession) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getOrCreateSessionByCaller(callerId: string, preferredSessionId?: string, callSid?: string): {
  session: MissionSession;
  returningCaller: boolean;
} {
  const existingId = callerToSession.get(callerId);
  if (existingId && sessions.has(existingId)) {
    const prev = sessions.get(existingId)!;
    prev.callCount += 1;
    prev.callSid = callSid ?? prev.callSid;
    notifyListeners(prev);
    return { session: prev, returningCaller: true };
  }
  if (preferredSessionId && sessions.has(preferredSessionId)) {
    const prev = sessions.get(preferredSessionId)!;
    prev.callCount += 1;
    prev.callSid = callSid ?? prev.callSid;
    notifyListeners(prev);
    return { session: prev, returningCaller: true };
  }
  const sid = preferredSessionId ?? makeId('airlock');
  const fresh = createInitialSession(sid, callerId, callSid);
  sessions.set(sid, fresh);
  callerToSession.set(callerId, sid);
  notifyListeners(fresh);
  return { session: fresh, returningCaller: false };
}

export function resetMissionSession(sessionId?: string): MissionSession {
  const target = (sessionId ? sessions.get(sessionId) : getLatestSession()) ?? createInitialSession('demo-local', 'demo-caller');
  const fresh = createInitialSession(target.sessionId, target.callerId, target.callSid);
  sessions.set(fresh.sessionId, fresh);
  callerToSession.set(fresh.callerId, fresh.sessionId);
  dtmfBuffer.delete(fresh.sessionId);
  notifyListeners(fresh);
  return fresh;
}

export function getLatestSession(): MissionSession {
  if (activeSessionId && sessions.has(activeSessionId)) {
    return sessions.get(activeSessionId)!;
  }
  const fresh = createInitialSession('demo-local', 'demo-caller');
  sessions.set(fresh.sessionId, fresh);
  callerToSession.set(fresh.callerId, fresh.sessionId);
  activeSessionId = fresh.sessionId;
  return fresh;
}

export function appendTranscript(
  session: MissionSession,
  speaker: TranscriptEntry['speaker'],
  text: string,
  extra?: Partial<TranscriptEntry>
): TranscriptEntry {
  const entry: TranscriptEntry = {
    id: makeId('tr'),
    ts: nowIso(),
    speaker,
    text,
    ...extra,
  };
  session.transcript.push(entry);
  if (session.transcript.length > 80) {
    session.transcript = session.transcript.slice(-80);
  }
  notifyListeners(session);
  return entry;
}

export function pushDtmfDigit(session: MissionSession, digit: string): { buffer: string; completedPin?: string } {
  const cleaned = digit.replace(/[^0-9*#]/g, '');
  const prev = dtmfBuffer.get(session.sessionId) ?? '';
  if (cleaned === '*' || cleaned === '#') {
    dtmfBuffer.delete(session.sessionId);
    return { buffer: '' };
  }
  const next = (prev + cleaned).slice(-4);
  dtmfBuffer.set(session.sessionId, next);
  appendTranscript(session, 'DTMF', `Keypad pressed: ${cleaned} (buffer: ${next})`);
  if (next.length === 4) {
    dtmfBuffer.delete(session.sessionId);
    return { buffer: '', completedPin: next };
  }
  return { buffer: next };
}

export function executeMissionTool(
  session: MissionSession,
  tool: string,
  args: Record<string, unknown>
): Record<string, unknown> {
  let ok = true;
  let result: Record<string, unknown>;

  switch (tool) {
    case 'inspect_telemetry': {
      result = {
        outcome: session.outcome,
        oxygenPct: Number(session.oxygenPct.toFixed(1)),
        co2Pct: Number(session.co2Pct.toFixed(2)),
        hullIntegrityPct: Math.round(session.hullIntegrityPct),
        thermalTempC: Number(session.thermalTempC.toFixed(1)),
        trustScore: session.trustScore,
        breakers: session.breakers,
        bulkheadSealed: session.bulkheadSealed,
        airlockUnlocked: session.airlockUnlocked,
        rescueBeaconReady: session.bulkheadSealed && session.airlockUnlocked && session.breakers.beaconRelay,
      };
      break;
    }

    case 'seal_bulkhead': {
      const section = String(args.section ?? 'BAY_4_INNER').toUpperCase();
      session.bulkheadSealed = true;
      session.hullIntegrityPct = Math.min(100, session.hullIntegrityPct + 12);
      session.thermalTempC = Math.max(22, session.thermalTempC - 6.5);
      session.trustScore = Math.min(100, session.trustScore + 10);
      result = {
        ok: true,
        section,
        bulkheadSealed: true,
        thermalTempC: Number(session.thermalTempC.toFixed(1)),
        message: 'Bay 4 inner thermal bulkhead clamps engaged. Pressure leak stabilized.',
      };
      break;
    }

    case 'toggle_breaker': {
      const key = String(args.breaker ?? '') as keyof BreakerState;
      const state = Boolean(args.enabled);
      if (!(key in session.breakers)) {
        ok = false;
        result = { ok: false, error: `Unknown breaker "${key}". Valid: auxPower, cryoCoolant, purgeValve, beaconRelay.` };
        break;
      }
      session.breakers[key] = state;
      if (key === 'cryoCoolant' && state) {
        session.thermalTempC = Math.max(19.5, session.thermalTempC - 14.0);
      }
      if (key === 'purgeValve' && state) {
        session.co2Pct = Math.max(0.8, session.co2Pct - 1.9);
        session.oxygenPct = Math.min(28, session.oxygenPct + 3.2);
      }
      result = {
        ok: true,
        breaker: key,
        enabled: state,
        breakers: session.breakers,
        thermalTempC: Number(session.thermalTempC.toFixed(1)),
        co2Pct: Number(session.co2Pct.toFixed(2)),
      };
      break;
    }

    case 'enter_airlock_override': {
      const pin = String(args.pin ?? '').trim();
      session.pinAttempts += 1;
      if (!session.breakers.auxPower) {
        ok = false;
        result = {
          ok: false,
          error: 'Airlock keypad is dead! Enable auxPower breaker before entering the 4-digit PIN.',
        };
        break;
      }
      if (!session.breakers.cryoCoolant) {
        ok = false;
        session.hullIntegrityPct = Math.max(10, session.hullIntegrityPct - 8);
        result = {
          ok: false,
          error: 'Thermal interlock tripped! Enable cryoCoolant breaker first or the hatch motors will overheat.',
        };
        break;
      }
      if (pin !== session.requiredPin) {
        ok = false;
        session.trustScore = Math.max(0, session.trustScore - 10);
        result = {
          ok: false,
          error: `Override PIN ${pin} rejected by hatch controller. Ask the caller to read the 4-digit Airlock Code shown on Mission Control HUD.`,
        };
        break;
      }
      session.airlockUnlocked = true;
      session.trustScore = Math.min(100, session.trustScore + 20);
      result = {
        ok: true,
        airlockUnlocked: true,
        message: 'PIN 4729 accepted! Inner Airlock Hatch unsealed cleanly. Enable beaconRelay and call activate_rescue_beacon to complete extraction.',
      };
      break;
    }

    case 'activate_rescue_beacon': {
      if (!session.bulkheadSealed || !session.airlockUnlocked || !session.breakers.beaconRelay) {
        ok = false;
        result = {
          ok: false,
          error: 'Cannot fire rescue beacon yet.',
          missing: {
            needsBulkheadSealed: !session.bulkheadSealed,
            needsAirlockUnlocked: !session.airlockUnlocked,
            needsBeaconRelay: !session.breakers.beaconRelay,
          },
        };
        break;
      }
      session.outcome = 'RESCUED';
      session.trustScore = Math.min(100, session.trustScore + 15);
      result = {
        ok: true,
        outcome: 'RESCUED',
        message: 'Extraction pod locked and pressurized! Commander Maya Rao is safe aboard escape shuttle.',
      };
      break;
    }

    case 'adjust_trust': {
      const delta = Number(args.delta ?? 0);
      const reason = String(args.reason ?? 'Caller behavior shift');
      session.trustScore = Math.max(0, Math.min(100, session.trustScore + delta));
      result = { ok: true, trustScore: session.trustScore, reason };
      break;
    }

    default:
      ok = false;
      result = { ok: false, error: `Unknown tool: ${tool}` };
  }

  const evt: ToolEvent = {
    id: makeId('tl'),
    ts: nowIso(),
    tool,
    args,
    result,
    ok,
  };
  session.toolEvents.push(evt);
  if (session.toolEvents.length > 50) {
    session.toolEvents = session.toolEvents.slice(-50);
  }
  notifyListeners(session);
  return result;
}

export function startTelemetryDriftLoop(): NodeJS.Timeout {
  return setInterval(() => {
    for (const session of sessions.values()) {
      if (session.outcome !== 'ACTIVE' || session.transcript.length === 0) continue;
      const o2Drop = session.bulkheadSealed ? 0.08 : 0.22;
      const co2Rise = session.breakers.purgeValve ? 0.01 : 0.05;
      session.oxygenPct = Math.max(0, Number((session.oxygenPct - o2Drop).toFixed(2)));
      session.co2Pct = Math.min(12, Number((session.co2Pct + co2Rise).toFixed(2)));
      if (session.oxygenPct <= 0) {
        session.outcome = 'LOST';
        appendTranscript(session, 'SYSTEM', 'CRITICAL: Bay 4 Oxygen depleted. Com-link lost.');
      }
      notifyListeners(session);
    }
  }, 4000);
}
