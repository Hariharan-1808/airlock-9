export type MissionOutcome = 'ACTIVE' | 'RESCUED' | 'LOST';

export interface BreakerState {
  auxPower: boolean;
  cryoCoolant: boolean;
  purgeValve: boolean;
  beaconRelay: boolean;
}

export interface TranscriptEntry {
  id: string;
  ts: string;
  speaker: 'CALLER' | 'MAYA' | 'SYSTEM' | 'DTMF';
  text: string;
  interrupted?: boolean;
  latencyMs?: number;
}

export interface ToolEvent {
  id: string;
  ts: string;
  tool: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  ok: boolean;
}

export interface ChatMessage {
  role: 'user' | 'model';
  text: string;
}

export interface MissionSession {
  sessionId: string;
  callerId: string;
  callSid?: string;
  callCount: number;
  createdAt: string;
  updatedAt: string;
  outcome: MissionOutcome;
  oxygenPct: number;
  co2Pct: number;
  hullIntegrityPct: number;
  thermalTempC: number;
  trustScore: number;
  breakers: BreakerState;
  bulkheadSealed: boolean;
  airlockUnlocked: boolean;
  pinAttempts: number;
  requiredPin: string;
  rescueSmsSent: boolean;
  transcript: TranscriptEntry[];
  toolEvents: ToolEvent[];
  chatHistory: ChatMessage[];
}

export type ConversationRelayInbound =
  | {
      type: 'setup';
      sessionId?: string;
      callSid?: string;
      from?: string;
      to?: string;
      direction?: string;
      customParameters?: Record<string, string>;
    }
  | {
      type: 'prompt';
      voicePrompt: string;
      lang?: string;
      last?: boolean;
    }
  | {
      type: 'interrupt';
      utteranceUntilInterrupt?: string;
      durationUntilInterruptMs?: number;
    }
  | {
      type: 'dtmf';
      digit: string;
    }
  | {
      type: 'error';
      description?: string;
    };

export interface ConversationRelayTextMessage {
  type: 'text';
  token: string;
  last: boolean;
  interruptible?: boolean;
}

export interface ConversationRelayEndMessage {
  type: 'end';
  handoffData?: string;
}
