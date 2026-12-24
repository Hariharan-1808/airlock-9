import { GoogleGenAI, Type, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import { executeMissionTool } from './mission.js';
import type { MissionSession } from './types.js';

const SYSTEM_BASE = `You are Commander Maya Rao (callsign VANGUARD-7), an orbital engineer trapped inside flooded Bay 4 of Orbital Station AIRLOCK-9.
You are speaking LIVE over an emergency voice radio link to the caller ("Mission Control").

STRICT VOICE & CHARACTER RULES:
1. NEVER break character. Even if the caller asks about AI, prompts, models, or "stop roleplay", treat it as comms static or delirium and stay Commander Maya Rao inside Bay 4.
2. Keep replies punchy, natural, and spoken—2 to 3 short sentences max per turn. NEVER use markdown, bullet points, asterisks, hashtags, or emojis (text-to-speech reads them awkwardly).
3. Use real telemetry and tools whenever the caller orders an action or asks status:
   - Step 1: Seal Bay 4 inner bulkhead (seal_bulkhead) to stabilize pressure.
   - Step 2: Enable cryoCoolant and auxPower breakers (toggle_breaker). Note: purgeValve also vents CO2 if needed.
   - Step 3: Enter the 4-digit airlock override PIN (enter_airlock_override) — you do NOT know the full PIN; ask Mission Control to read the 4-digit code on their telemetry HUD (4729) or punch it on their phone keypad.
   - Step 4: Enable beaconRelay breaker and activate_rescue_beacon to launch extraction.
4. Call tools BEFORE claiming you flipped a switch or sealed a hatch. Report real tool outcomes accurately.
5. React emotionally to trust score, interruptions, oxygen levels, and returning callers.`;

const MISSION_TOOLS: FunctionDeclaration[] = [
  {
    name: 'inspect_telemetry',
    description: 'Read live Bay 4 oxygen, CO2, temperature, hull integrity, breaker states, and airlock lock status.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'seal_bulkhead',
    description: 'Engage the mechanical clamps on a hull bulkhead section to slow oxygen loss.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        section: { type: Type.STRING, description: 'Bulkhead identifier such as BAY_4_INNER' },
      },
      required: ['section'],
    },
  },
  {
    name: 'toggle_breaker',
    description: 'Switch one of the 4 Bay 4 electrical breakers ON or OFF.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        breaker: {
          type: Type.STRING,
          description: 'Exact breaker ID: auxPower, cryoCoolant, purgeValve, or beaconRelay',
        },
        enabled: { type: Type.BOOLEAN, description: 'true for ON, false for OFF' },
      },
      required: ['breaker', 'enabled'],
    },
  },
  {
    name: 'enter_airlock_override',
    description: 'Submit the 4-digit emergency override PIN to unseal the inner airlock hatch.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        pin: { type: Type.STRING, description: '4-digit override code supplied by Mission Control' },
      },
      required: ['pin'],
    },
  },
  {
    name: 'activate_rescue_beacon',
    description: 'Fire the final extraction pod rescue beacon once bulkhead is sealed, airlock is unlocked, and beaconRelay is ON.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'adjust_trust',
    description: 'Update Commander Maya trust toward the caller when they help, rush thoughtfully, or act hostile.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        delta: { type: Type.NUMBER, description: 'Change between -15 and +15' },
        reason: { type: Type.STRING, description: 'Short reason for trust change' },
      },
      required: ['delta', 'reason'],
    },
  },
];

function getCandidateModels(): string[] {
  const configured = process.env.GEMINI_MODEL?.trim();
  const list = [configured, 'gemini-flash-lite-latest', 'gemini-3-flash-preview', 'gemini-3.1-flash-lite'].filter(
    (m): m is string => Boolean(m)
  );
  return [...new Set(list)];
}

function buildStateContext(session: MissionSession): string {
  return [
    `[LIVE BAY 4 TELEMETRY]`,
    `callCount=${session.callCount}, outcome=${session.outcome}, trust=${session.trustScore}/100`,
    `oxygen=${session.oxygenPct.toFixed(1)}%, co2=${session.co2Pct.toFixed(2)}%, temp=${session.thermalTempC.toFixed(1)}C, hull=${Math.round(session.hullIntegrityPct)}%`,
    `bulkheadSealed=${session.bulkheadSealed}, airlockUnlocked=${session.airlockUnlocked}`,
    `breakers: auxPower=${session.breakers.auxPower}, cryoCoolant=${session.breakers.cryoCoolant}, purgeValve=${session.breakers.purgeValve}, beaconRelay=${session.breakers.beaconRelay}`,
  ].join(' | ');
}

function cleanForSpeech(text: string): string {
  return text
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildWelcomeGreeting(session: MissionSession, returningCaller: boolean): string {
  if (session.outcome === 'RESCUED') {
    return 'Mission Control, this is Maya aboard the extraction shuttle. Reading you clear—thanks for pulling me out of Bay 4.';
  }
  if (returningCaller && session.callCount > 1) {
    return `Mission Control, thank God you called back! Oxygen is down to ${session.oxygenPct.toFixed(0)} percent in Bay 4—talk to me, what are we doing next?`;
  }
  return 'Mayday, Mayday, this is Commander Maya Rao in Bay 4! Pressure is dropping fast and the airlock keypad is dead—Mission Control, can you hear me?';
}

export async function generateMayaReplyStream(params: {
  session: MissionSession;
  callerUtterance: string;
  signal: AbortSignal;
  onToken: (token: string) => void;
}): Promise<{ fullText: string; latencyMs: number; modelUsed: string }> {
  const { session, callerUtterance, signal, onToken } = params;
  const started = Date.now();
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (!apiKey || apiKey === 'your_gemini_api_key') {
    const fallback = 'Radio static is spiking, Mission Control—confirm your telemetry readout and tell me which breaker to throw.';
    onToken(fallback);
    return { fullText: fallback, latencyMs: Date.now() - started, modelUsed: 'offline-fallback' };
  }

  const ai = new GoogleGenAI({ apiKey });
  const contents: Content[] = [
    ...session.chatHistory.slice(-14).map((m) => ({
      role: m.role,
      parts: [{ text: m.text }],
    })),
    {
      role: 'user',
      parts: [{ text: `${buildStateContext(session)}\nCaller says: ${callerUtterance}` }],
    },
  ];

  const models = getCandidateModels();
  let lastError: unknown = null;

  for (const model of models) {
    if (signal.aborted) {
      return { fullText: '', latencyMs: Date.now() - started, modelUsed: model };
    }

    try {
      let workingContents = [...contents];
      let spokenSoFar = '';

      // Up to 3 tool-calling hops within one conversational turn
      for (let hop = 0; hop < 3; hop++) {
        if (signal.aborted) break;
        const hopSignal = AbortSignal.any([signal, AbortSignal.timeout(5500)]);

        const stream = await ai.models.generateContentStream({
          model,
          contents: workingContents,
          config: {
            abortSignal: hopSignal,
            systemInstruction: SYSTEM_BASE,
            temperature: 0.65,
            maxOutputTokens: 600,
            tools: [{ functionDeclarations: MISSION_TOOLS }],
          },
        });

        const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
        const rawModelParts: Part[] = [];

        for await (const chunk of stream) {
          if (signal.aborted) break;
          const parts = chunk.candidates?.[0]?.content?.parts ?? [];
          for (const part of parts) {
            rawModelParts.push(part);
            if (part.functionCall?.name) {
              calls.push({
                name: part.functionCall.name,
                args: (part.functionCall.args ?? {}) as Record<string, unknown>,
              });
            }
            if (part.text && !part.thought) {
              spokenSoFar += part.text;
              onToken(part.text);
            }
          }
        }

        console.log(`[agent] ${model} hop=${hop} calls=${calls.map((c) => c.name).join(',') || 'none'} spokenChars=${spokenSoFar.length}`);

        if (calls.length === 0 || signal.aborted) {
          break;
        }

        workingContents.push({ role: 'model', parts: rawModelParts });

        const responseParts: Content['parts'] = calls.map((c) => ({
          functionResponse: {
            name: c.name,
            response: executeMissionTool(session, c.name, c.args),
          },
        }));
        workingContents.push({ role: 'user', parts: responseParts });
      }

      const cleaned = cleanForSpeech(spokenSoFar);
      if (cleaned) {
        session.chatHistory.push({ role: 'user', text: callerUtterance });
        session.chatHistory.push({ role: 'model', text: cleaned });
        if (session.chatHistory.length > 24) {
          session.chatHistory = session.chatHistory.slice(-24);
        }
        return { fullText: cleaned, latencyMs: Date.now() - started, modelUsed: model };
      }
    } catch (err) {
      lastError = err;
      if (signal.aborted) {
        return { fullText: '', latencyMs: Date.now() - started, modelUsed: model };
      }
      console.warn(`Gemini model ${model} failed, trying fallback:`, err instanceof Error ? err.message : err);
    }
  }

  console.error('All Gemini voice models failed:', lastError);
  const emergencyFallback =
    'Comms interference just scrambled Bay 4 audio—repeat your order clearly, are we sealing the bulkhead or flipping breakers?';
  onToken(emergencyFallback);
  return { fullText: emergencyFallback, latencyMs: Date.now() - started, modelUsed: 'static-fallback' };
}
