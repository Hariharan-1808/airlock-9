import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  KeyRound,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneOff,
  Radio,
  RotateCcw,
  Send,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import { OrbitalSchematic } from './components/OrbitalSchematic';

export interface BreakerState {
  auxPower: boolean;
  cryoCoolant: boolean;
  purgeValve: boolean;
  beaconRelay: boolean;
}

interface TranscriptEntry {
  id: string;
  ts: string;
  speaker: 'CALLER' | 'MAYA' | 'SYSTEM' | 'DTMF';
  text: string;
  interrupted?: boolean;
  latencyMs?: number;
}

interface ToolEvent {
  id: string;
  ts: string;
  tool: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  ok: boolean;
}

interface MissionSession {
  sessionId: string;
  callerId: string;
  callCount: number;
  outcome: 'ACTIVE' | 'RESCUED' | 'LOST';
  oxygenPct: number;
  co2Pct: number;
  hullIntegrityPct: number;
  thermalTempC: number;
  trustScore: number;
  breakers: BreakerState;
  bulkheadSealed: boolean;
  airlockUnlocked: boolean;
  requiredPin: string;
  transcript: TranscriptEntry[];
  toolEvents: ToolEvent[];
}

interface HealthStatus {
  geminiConfigured: boolean;
  geminiModel: string;
  twilioConfigured: boolean;
  voiceSdkConfigured: boolean;
  twilioPhoneDisplay: string | null;
}

const KEYPAD_KEYS = [
  { digit: '1', sub: '' },
  { digit: '2', sub: 'ABC' },
  { digit: '3', sub: 'DEF' },
  { digit: '4', sub: 'GHI' },
  { digit: '5', sub: 'JKL' },
  { digit: '6', sub: 'MNO' },
  { digit: '7', sub: 'PQRS' },
  { digit: '8', sub: 'TUV' },
  { digit: '9', sub: 'WXYZ' },
  { digit: '*', sub: 'CLR' },
  { digit: '0', sub: 'OPER' },
  { digit: '#', sub: 'ENT' },
];

const QUICK_ORDERS = [
  'Maya, seal the Bay 4 inner bulkhead right now!',
  'Flip cryoCoolant and auxPower breakers ON!',
  'Override PIN is 4729 — unlock the hatch!',
  'Turn on beaconRelay and launch the rescue beacon!',
];

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

export default function App() {
  const [mission, setMission] = useState<MissionSession | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [micListening, setMicListening] = useState(false);
  const [promptInput, setPromptInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [accessCode, setAccessCode] = useState('AIRLOCK2027');
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [sdkActive, setSdkActive] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const sdkDeviceRef = useRef<unknown>(null);
  const speechBufRef = useRef('');
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => {});

    const es = new EventSource('/api/stream');
    es.onmessage = (ev) => {
      try {
        setMission(JSON.parse(ev.data) as MissionSession);
      } catch {}
    };
    return () => es.close();
  }, []);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [mission?.transcript.length]);

  function speakText(text: string) {
    if (!('speechSynthesis' in window) || !text.trim()) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.06;
    utter.pitch = 1.04;
    utter.onstart = () => setSpeaking(true);
    utter.onend = () => setSpeaking(false);
    utter.onerror = () => setSpeaking(false);
    window.speechSynthesis.speak(utter);
  }

  function connectLocalRelay() {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.close();
      setWsConnected(false);
      window.speechSynthesis?.cancel();
      setSpeaking(false);
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/conversation-relay?sessionId=demo-local`);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      ws.send(
        JSON.stringify({
          type: 'setup',
          sessionId: mission?.sessionId ?? 'demo-local',
          from: 'mission-control-browser',
        })
      );
      speakText(
        'Mayday, Mayday, this is Commander Maya Rao in Bay 4! Pressure is dropping fast and the keypad is dead—Mission Control, do you copy?'
      );
    };

    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data as string) as { type: string; token?: string; last?: boolean };
      if (msg.type === 'text') {
        if (msg.token) speechBufRef.current += msg.token;
        if (msg.last) {
          const full = speechBufRef.current.trim();
          speechBufRef.current = '';
          if (full) speakText(full);
        }
      }
    };

    ws.onclose = () => {
      setWsConnected(false);
    };
  }

  function sendVoicePrompt(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setStatusBanner('Click "Connect Live Radio" in the center console first to open the ConversationRelay stream.');
      return;
    }
    if (speaking) {
      window.speechSynthesis?.cancel();
      setSpeaking(false);
      wsRef.current.send(
        JSON.stringify({
          type: 'interrupt',
          utteranceUntilInterrupt: speechBufRef.current || 'Interrupted by Mission Control',
          durationUntilInterruptMs: 300,
        })
      );
      speechBufRef.current = '';
    }
    wsRef.current.send(JSON.stringify({ type: 'prompt', voicePrompt: trimmed }));
    setPromptInput('');
  }

  function sendInterrupt() {
    window.speechSynthesis?.cancel();
    setSpeaking(false);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'interrupt',
          utteranceUntilInterrupt: speechBufRef.current || 'Cut off mid-transmission',
          durationUntilInterruptMs: 250,
        })
      );
      speechBufRef.current = '';
    }
  }

  function sendDtmf(digit: string) {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'dtmf', digit }));
    } else {
      setStatusBanner('Click "Connect Live Radio" first to transmit DTMF keypad tones.');
    }
  }

  function toggleMic() {
    const SpeechRec =
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    if (!SpeechRec) {
      setStatusBanner('Live microphone speech capture requires Chrome or Edge—or type/click a voice order below.');
      return;
    }
    if (micListening) {
      setMicListening(false);
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rec = new (SpeechRec as any)();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onstart = () => setMicListening(true);
    rec.onend = () => setMicListening(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rec.onresult = (event: any) => {
      const spoken = event.results?.[0]?.[0]?.transcript;
      if (spoken) sendVoicePrompt(spoken);
    };
    rec.start();
  }

  async function startTwilioBrowserCall() {
    try {
      const res = await fetch('/api/voice/token', { method: 'POST' });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setStatusBanner(data.error || 'Voice SDK not configured.');
        return;
      }
      const { Device } = await import('@twilio/voice-sdk');
      const device = new Device(data.token);
      sdkDeviceRef.current = device;
      await device.connect();
      setSdkActive(true);
      setStatusBanner('Connected via Twilio Voice JS SDK directly into ConversationRelay.');
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : 'Browser softphone connection failed.');
    }
  }

  async function hangupTwilioBrowserCall() {
    try {
      const dev = sdkDeviceRef.current as { disconnectAll?: () => void } | null;
      dev?.disconnectAll?.();
      setSdkActive(false);
    } catch {}
  }

  async function triggerPhoneCall() {
    setStatusBanner(null);
    const res = await fetch('/api/call-me', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: phoneInput, accessCode }),
    });
    const data = (await res.json()) as { ok?: boolean; callSid?: string; error?: string };
    if (!res.ok) {
      setStatusBanner(data.error || 'Outbound call failed.');
      return;
    }
    setStatusBanner(`Dialing ${phoneInput} via Twilio Voice (${data.callSid}).`);
  }

  async function handleReset() {
    window.speechSynthesis?.cancel();
    setSpeaking(false);
    await fetch('/api/mission/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: mission?.sessionId }),
    });
    setStatusBanner('Bay 4 simulation reset to initial emergency state.');
  }

  const o2 = mission?.oxygenPct ?? 24.5;
  const co2 = mission?.co2Pct ?? 3.4;
  const hull = mission?.hullIntegrityPct ?? 68;
  const trust = mission?.trustScore ?? 55;
  const breakers = mission?.breakers ?? {
    auxPower: false,
    cryoCoolant: false,
    purgeValve: false,
    beaconRelay: false,
  };

  const step1Done = Boolean(mission?.bulkheadSealed);
  const step2Done = Boolean(breakers.cryoCoolant && breakers.auxPower);
  const step3Done = Boolean(mission?.airlockUnlocked);
  const step4Done = mission?.outcome === 'RESCUED';

  return (
    <div className="app-shell">
      <header className="console-header">
        <div className="brand-wrap">
          <div className="brand-emblem">
            <Radio size={22} />
          </div>
          <div>
            <h1 className="brand-title">
              AIRLOCK-9 TELEMETRY
              <span className="callsign-chip">CALLSIGN: VANGUARD-7</span>
            </h1>
            <p className="brand-sub">
              Voice-First Orbital Crisis NPC · Commander Maya Rao trapped in Bay 4 · Synced over Twilio ConversationRelay
            </p>
          </div>
        </div>

        <div className="header-controls">
          <span className={`status-chip ${health?.geminiConfigured ? 'ok' : 'warn'}`}>
            <span className="dot" />
            {health?.geminiConfigured ? `LLM READY · ${health.geminiModel}` : 'GEMINI KEY NEEDED'}
          </span>
          <span className={`status-chip ${health?.twilioConfigured ? 'ok' : 'warn'}`}>
            <span className="dot" />
            {health?.twilioPhoneDisplay ? `TWILIO ${health.twilioPhoneDisplay}` : 'CONVERSATION RELAY READY'}
          </span>
          <span
            className={`status-chip live ${
              mission?.outcome === 'RESCUED' ? 'ok' : mission?.outcome === 'LOST' ? 'danger' : 'warn'
            }`}
          >
            <span className="dot" />
            {mission?.outcome ?? 'ACTIVE'} · CALL #{mission?.callCount ?? 1}
          </span>
          <button className="btn btn-ghost" onClick={() => setShowGuide(true)}>
            <HelpCircle size={14} /> Mission Brief
          </button>
          <button className="btn btn-ghost" onClick={handleReset}>
            <RotateCcw size={14} /> Reset
          </button>
        </div>
      </header>

      {/* 4-STAGE RESCUE PROTOCOL PROGRESS */}
      <div className="protocol-strip">
        <div className={`proto-step ${step1Done ? 'done' : 'active'}`}>
          <div className="proto-num">{step1Done ? <CheckCircle2 size={15} /> : '01'}</div>
          <div>
            <div className="proto-label">Seal Bay 4 Bulkhead</div>
            <div className="proto-sub">Stabilizes O₂ breach &amp; hull integrity</div>
          </div>
        </div>
        <div className={`proto-step ${step2Done ? 'done' : step1Done ? 'active' : ''}`}>
          <div className="proto-num">{step2Done ? <CheckCircle2 size={15} /> : '02'}</div>
          <div>
            <div className="proto-label">Cryo Coolant + Aux Power</div>
            <div className="proto-sub">Powers &amp; cools the airlock keypad</div>
          </div>
        </div>
        <div className={`proto-step ${step3Done ? 'done' : step2Done ? 'active' : ''}`}>
          <div className="proto-num">{step3Done ? <CheckCircle2 size={15} /> : '03'}</div>
          <div>
            <div className="proto-label">DTMF / Voice PIN: 4729</div>
            <div className="proto-sub">Relay HUD code to unseal inner hatch</div>
          </div>
        </div>
        <div className={`proto-step ${step4Done ? 'done' : step3Done ? 'active' : ''}`}>
          <div className="proto-num">{step4Done ? <CheckCircle2 size={15} /> : '04'}</div>
          <div>
            <div className="proto-label">Beacon Relay Extraction</div>
            <div className="proto-sub">Launch rescue pod &amp; extract Maya</div>
          </div>
        </div>
      </div>

      {statusBanner && (
        <div className="banner-toast">
          <span>{statusBanner}</span>
          <button
            className="btn btn-ghost"
            style={{ padding: '4px 8px', fontSize: 11 }}
            onClick={() => setStatusBanner(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="console-grid">
        {/* LEFT COLUMN: SCHEMATIC, TELEMETRY & HUD CLUE */}
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">
              <Activity size={15} /> Live Telemetry
            </span>
            <span className="panel-meta">{mission?.thermalTempC?.toFixed(1) ?? '47.2'} °C CORE</span>
          </div>

          <OrbitalSchematic
            bulkheadSealed={step1Done}
            airlockUnlocked={step3Done}
            breakers={breakers}
            oxygenPct={o2}
            outcome={mission?.outcome ?? 'ACTIVE'}
          />

          <div className="vitals-grid">
            <div className="vital-tile">
              <div className="vital-label">Oxygen (O₂)</div>
              <div className="vital-val" style={{ color: o2 < 14 ? '#be123c' : '#0f766e' }}>
                {o2.toFixed(1)}%
              </div>
              <div className="vital-bar">
                <div
                  className="vital-fill"
                  style={{ width: `${Math.min(100, o2 * 3.5)}%`, background: o2 < 14 ? '#e11d48' : '#0f766e' }}
                />
              </div>
            </div>

            <div className="vital-tile">
              <div className="vital-label">CO₂ Buildup</div>
              <div className="vital-val" style={{ color: co2 > 4 ? '#b45309' : '#0369a1' }}>
                {co2.toFixed(2)}%
              </div>
              <div className="vital-bar">
                <div
                  className="vital-fill"
                  style={{ width: `${Math.min(100, co2 * 10)}%`, background: co2 > 4 ? '#d97706' : '#0284c7' }}
                />
              </div>
            </div>

            <div className="vital-tile">
              <div className="vital-label">Hull Integrity</div>
              <div className="vital-val" style={{ color: '#047857' }}>
                {Math.round(hull)}%
              </div>
              <div className="vital-bar">
                <div className="vital-fill" style={{ width: `${hull}%`, background: '#059669' }} />
              </div>
            </div>

            <div className="vital-tile">
              <div className="vital-label">Crew Trust</div>
              <div className="vital-val" style={{ color: '#6d28d9' }}>
                {trust}/100
              </div>
              <div className="vital-bar">
                <div className="vital-fill" style={{ width: `${trust}%`, background: '#7c3aed' }} />
              </div>
            </div>
          </div>

          <div className="panel-head" style={{ marginTop: 6, marginBottom: 8 }}>
            <span className="panel-title">Subsystems Matrix</span>
            <span className="panel-meta">{step1Done ? 'SEALED' : 'LEAK ACTIVE'}</span>
          </div>

          <div className="breakers-grid">
            <div className={`breaker-tile ${breakers.cryoCoolant ? 'on' : ''}`}>
              <span className="breaker-name">cryoCoolant</span>
              <span className="breaker-pill">{breakers.cryoCoolant ? 'ON' : 'OFF'}</span>
            </div>
            <div className={`breaker-tile ${breakers.auxPower ? 'on' : ''}`}>
              <span className="breaker-name">auxPower</span>
              <span className="breaker-pill">{breakers.auxPower ? 'ON' : 'OFF'}</span>
            </div>
            <div className={`breaker-tile ${breakers.purgeValve ? 'on' : ''}`}>
              <span className="breaker-name">purgeValve</span>
              <span className="breaker-pill">{breakers.purgeValve ? 'ON' : 'OFF'}</span>
            </div>
            <div className={`breaker-tile ${breakers.beaconRelay ? 'on' : ''}`}>
              <span className="breaker-name">beaconRelay</span>
              <span className="breaker-pill">{breakers.beaconRelay ? 'ON' : 'OFF'}</span>
            </div>
          </div>

          <div className="pin-vault">
            <div>
              <div style={{ fontSize: 11, fontWeight: 800, color: '#b45309', display: 'flex', alignItems: 'center', gap: 5 }}>
                <KeyRound size={13} /> HUD OVERRIDE PLACARD
              </div>
              <div style={{ fontSize: 11.5, color: '#475569', marginTop: 3 }}>
                Maya cannot see this code—read aloud or punch DTMF keypad:
              </div>
            </div>
            <div className="pin-digits">{mission?.requiredPin ?? '4729'}</div>
          </div>
        </section>

        {/* CENTER COLUMN: LIVE VOICE CHANNEL & TRANSCRIPT */}
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">
              <PhoneCall size={15} /> Live Voice Channel
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className={`btn ${wsConnected ? 'btn-danger' : 'btn-primary'}`} onClick={connectLocalRelay}>
                {wsConnected ? <PhoneOff size={14} /> : <Phone size={14} />}
                {wsConnected ? 'End Radio Link' : 'Connect Live Radio'}
              </button>
              <button className="btn btn-danger" onClick={sendInterrupt} disabled={!speaking}>
                <AlertTriangle size={14} /> Barge-In
              </button>
            </div>
          </div>

          <div className="comms-visualizer">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div className={`eq-bars ${speaking ? 'speaking' : wsConnected ? 'connected' : ''}`}>
                {[0.1, 0.25, 0.4, 0.18, 0.32, 0.05, 0.28, 0.15, 0.38, 0.2].map((delay, idx) => (
                  <span key={idx} className="eq-bar" style={{ animationDelay: `${delay}s` }} />
                ))}
              </div>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                  {speaking
                    ? 'Commander Maya Rao transmitting…'
                    : wsConnected
                      ? 'ConversationRelay WebSocket active — awaiting order'
                      : 'Channel standby — click Connect Live Radio'}
                </div>
                <div style={{ fontSize: 11, color: '#475569', fontFamily: 'var(--mono)' }}>
                  Protocol: wss://.../ws/conversation-relay · Interruption-aware streaming
                </div>
              </div>
            </div>
          </div>

          <div className="transcript-box">
            {(!mission || mission.transcript.length === 0) && (
              <div style={{ textAlign: 'center', marginTop: 95, color: '#64748b', fontSize: 13 }}>
                Click <strong style={{ color: '#0f766e' }}>Connect Live Radio</strong> above (or call your Twilio line) to open emergency comms with Commander Maya Rao.
              </div>
            )}
            {mission?.transcript.map((item) => (
              <div key={item.id} className={`msg-card ${item.speaker}`}>
                <div className="msg-meta">
                  <strong style={{ color: item.speaker === 'MAYA' ? '#0f766e' : item.speaker === 'CALLER' ? '#1d4ed8' : '#b45309' }}>
                    {item.speaker === 'MAYA' ? 'CMDR. MAYA RAO' : item.speaker === 'CALLER' ? 'MISSION CONTROL (YOU)' : item.speaker}
                  </strong>
                  <span>
                    {formatTime(item.ts)}
                    {item.latencyMs !== undefined ? ` · ${item.latencyMs}ms` : ''}
                  </span>
                </div>
                <div>{item.text}</div>
              </div>
            ))}
            <div ref={transcriptEndRef} />
          </div>

          <div className="quick-chips">
            {QUICK_ORDERS.map((order) => (
              <button key={order} className="chip-btn" onClick={() => sendVoicePrompt(order)}>
                {order}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button
              className={`btn ${micListening ? 'btn-danger' : 'btn-ghost'}`}
              onClick={toggleMic}
              title="Voice Microphone Input"
            >
              {micListening ? <MicOff size={16} /> : <Mic size={16} />}
            </button>
            <input
              className="field-input"
              placeholder='Speak into mic or type command (e.g. "Seal the bulkhead!")'
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') sendVoicePrompt(promptInput);
              }}
            />
            <button className="btn btn-primary" onClick={() => sendVoicePrompt(promptInput)}>
              <Send size={14} /> Transmit
            </button>
          </div>
        </section>

        {/* RIGHT COLUMN: TWILIO TELEPHONY, DTMF & TOOL TRACE */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">Telephony &amp; Keypad</span>
              <span className="panel-meta">DTMF + PSTN</span>
            </div>

            {health?.voiceSdkConfigured && (
              <button
                className={`btn ${sdkActive ? 'btn-danger' : 'btn-primary'}`}
                style={{ width: '100%', marginBottom: 10 }}
                onClick={sdkActive ? hangupTwilioBrowserCall : startTwilioBrowserCall}
              >
                <PhoneCall size={14} /> {sdkActive ? 'Disconnect Twilio WebRTC' : 'Call via Twilio Voice SDK'}
              </button>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input
                className="field-input"
                placeholder="Outbound Phone (+14155551234)"
                value={phoneInput}
                onChange={(e) => setPhoneInput(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="field-input"
                  placeholder="Access Code"
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                />
                <button className="btn btn-primary" style={{ whiteSpace: 'nowrap' }} onClick={triggerPhoneCall}>
                  Dial Phone
                </button>
              </div>
            </div>

            <div className="dtmf-pad">
              {KEYPAD_KEYS.map((k) => (
                <button key={k.digit} className="dtmf-key" onClick={() => sendDtmf(k.digit)}>
                  <span>{k.digit}</span>
                  <small>{k.sub || '\u00A0'}</small>
                </button>
              ))}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <span className="panel-title">
                <Terminal size={15} /> Agent Tool Trace
              </span>
              <span className="panel-meta">{mission?.toolEvents.length ?? 0} CALLS</span>
            </div>
            <div className="tool-list">
              {(!mission || mission.toolEvents.length === 0) && (
                <div style={{ color: '#64748b', fontSize: 12, padding: '12px 0' }}>
                  No backend state tools executed yet.
                </div>
              )}
              {mission?.toolEvents
                .slice()
                .reverse()
                .map((ev) => (
                  <div key={ev.id} className="tool-card">
                    <div className="tool-card-head">
                      <span style={{ color: ev.ok ? '#047857' : '#be123c' }}>
                        {ev.ok ? '✓' : '✕'} {ev.tool}
                      </span>
                      <span style={{ color: '#64748b', fontWeight: 400 }}>{formatTime(ev.ts)}</span>
                    </div>
                    <div className="tool-card-body">
                      Args: {JSON.stringify(ev.args)}
                      <br />
                      Result: {String(ev.result.message || ev.result.error || JSON.stringify(ev.result))}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </section>
      </div>

      {showGuide && (
        <div className="modal-backdrop" onClick={() => setShowGuide(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h2 style={{ margin: 0, fontSize: 18, fontFamily: 'var(--display)', display: 'flex', alignItems: 'center', gap: 8, color: '#0f172a' }}>
                <ShieldAlert size={18} color="#0f766e" /> Judge &amp; Caller Testing Guide
              </h2>
              <button className="btn btn-ghost" style={{ padding: 6 }} onClick={() => setShowGuide(false)}>
                <X size={16} />
              </button>
            </div>
            <p style={{ fontSize: 13.5, color: '#334155', lineHeight: 1.55 }}>
              <strong>AIRLOCK-9</strong> is a real-time Track 2 Voice-First NPC powered by{' '}
              <strong>Twilio ConversationRelay</strong> and <strong>Google Gemini streaming function calling</strong>.
            </p>
            <ol style={{ fontSize: 13, color: '#334155', lineHeight: 1.65, paddingLeft: 18 }}>
              <li>Click <strong>Connect Live Radio</strong> (or dial the live Twilio number once upgraded).</li>
              <li>Order Maya to <strong>seal Bay 4 inner bulkhead</strong> to halt rapid oxygen decay.</li>
              <li>Tell her to enable <strong>cryoCoolant</strong> and <strong>auxPower</strong> breakers.</li>
              <li>Notice Maya cannot see the <strong>HUD Override Code (4729)</strong>—read it aloud or punch <strong>4-7-2-9</strong> on the DTMF keypad!</li>
              <li>Click <strong>Barge-In</strong> while she speaks to test instant stream interruption recovery, then enable <strong>beaconRelay</strong> to finish rescue.</li>
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
