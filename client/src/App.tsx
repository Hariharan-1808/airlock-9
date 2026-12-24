import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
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
} from 'lucide-react';

interface BreakerState {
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

const KEYPAD = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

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
    utter.pitch = 1.05;
    utter.onstart = () => setSpeaking(true);
    utter.onend = () => setSpeaking(false);
    utter.onerror = () => setSpeaking(false);
    window.speechSynthesis.speak(utter);
  }

  function connectLocalRelay() {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.close();
      setWsConnected(false);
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
      setStatusBanner('Click "Open Live Radio Link" first to stream over ConversationRelay.');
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
      setStatusBanner('Open Live Radio Link to send keypad DTMF overrides.');
    }
  }

  function toggleMic() {
    const SpeechRec = (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    if (!SpeechRec) {
      setStatusBanner('Use Chrome/Edge for live browser microphone speech recognition, or type below.');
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
      setStatusBanner('Connected via Twilio Voice JS SDK directly into ConversationRelay!');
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
    setStatusBanner(`Dialing ${phoneInput} via Twilio Voice (${data.callSid})!`);
  }

  async function handleReset() {
    window.speechSynthesis?.cancel();
    setSpeaking(false);
    await fetch('/api/mission/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: mission?.sessionId }),
    });
    setStatusBanner('Bay 4 telemetry reset to fresh emergency state.');
  }

  const o2 = mission?.oxygenPct ?? 24.5;
  const co2 = mission?.co2Pct ?? 3.4;
  const hull = mission?.hullIntegrityPct ?? 68;
  const trust = mission?.trustScore ?? 55;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <h1>
            <Radio size={26} color="#14b8a6" />
            AIRLOCK-9 · MISSION CONTROL HUD
          </h1>
          <p>
            Track 2 Voice-First NPC · Commander Maya Rao trapped in Bay 4 · Synced live with Twilio ConversationRelay
          </p>
        </div>
        <div className="pills">
          <span className={`pill ${health?.geminiConfigured ? 'ok' : 'warn'}`}>
            Gemini: {health?.geminiConfigured ? health.geminiModel : 'Key Needed'}
          </span>
          <span className={`pill ${health?.twilioConfigured ? 'ok' : 'warn'}`}>
            Twilio Phone: {health?.twilioPhoneDisplay || 'Upgrade Pending ($25 Promo)'}
          </span>
          <span className={`pill ${mission?.outcome === 'RESCUED' ? 'ok' : mission?.outcome === 'LOST' ? 'danger' : 'warn'}`}>
            Mission: {mission?.outcome ?? 'ACTIVE'} (Call #{mission?.callCount ?? 1})
          </span>
          <button className="btn btn-ghost" onClick={handleReset}>
            <RotateCcw size={14} /> Reset Mission
          </button>
        </div>
      </header>

      {statusBanner && (
        <div className="card" style={{ marginBottom: 16, borderColor: '#f59e0b', padding: '10px 14px', fontSize: 13 }}>
          <strong>Status:</strong> {statusBanner}
        </div>
      )}

      <div className="grid-main">
        {/* LEFT COLUMN: TELEMETRY & CROSS-MEDIA CLUE */}
        <section className="card">
          <div className="card-title">
            <span><Activity size={14} style={{ verticalAlign: 'middle' }} /> Bay 4 Live Telemetry</span>
            <span>{mission?.thermalTempC?.toFixed(1) ?? '47.2'} °C</span>
          </div>

          <div className="metric-row">
            <div className="metric-head"><span>Oxygen Level (O₂)</span><span>{o2.toFixed(1)}%</span></div>
            <div className="bar-bg"><div className="bar-fill" style={{ width: `${Math.min(100, o2 * 3.5)}%`, background: o2 < 14 ? '#ef4444' : '#14b8a6' }} /></div>
          </div>

          <div className="metric-row">
            <div className="metric-head"><span>CO₂ Concentration</span><span>{co2.toFixed(2)}%</span></div>
            <div className="bar-bg"><div className="bar-fill" style={{ width: `${Math.min(100, co2 * 10)}%`, background: co2 > 4 ? '#f59e0b' : '#38bdf8' }} /></div>
          </div>

          <div className="metric-row">
            <div className="metric-head"><span>Hull Integrity</span><span>{Math.round(hull)}%</span></div>
            <div className="bar-bg"><div className="bar-fill" style={{ width: `${hull}%`, background: '#22c55e' }} /></div>
          </div>

          <div className="metric-row">
            <div className="metric-head"><span>Maya Trust Score</span><span>{trust}/100</span></div>
            <div className="bar-bg"><div className="bar-fill" style={{ width: `${trust}%`, background: '#a78bfa' }} /></div>
          </div>

          <div className="card-title" style={{ marginTop: 18 }}>
            <span>Subsystems &amp; Breakers</span>
            <span>{mission?.bulkheadSealed ? 'SEALED' : 'LEAK ACTIVE'}</span>
          </div>
          <div className="breaker-grid">
            <div className={`breaker ${mission?.bulkheadSealed ? 'on' : ''}`}>
              <span>Bulkhead</span><strong>{mission?.bulkheadSealed ? 'SEALED' : 'OPEN'}</strong>
            </div>
            <div className={`breaker ${mission?.airlockUnlocked ? 'on' : ''}`}>
              <span>Airlock Hatch</span><strong>{mission?.airlockUnlocked ? 'UNLOCKED' : 'LOCKED'}</strong>
            </div>
            <div className={`breaker ${mission?.breakers.cryoCoolant ? 'on' : ''}`}>
              <span>cryoCoolant</span><strong>{mission?.breakers.cryoCoolant ? 'ON' : 'OFF'}</strong>
            </div>
            <div className={`breaker ${mission?.breakers.auxPower ? 'on' : ''}`}>
              <span>auxPower</span><strong>{mission?.breakers.auxPower ? 'ON' : 'OFF'}</strong>
            </div>
            <div className={`breaker ${mission?.breakers.purgeValve ? 'on' : ''}`}>
              <span>purgeValve</span><strong>{mission?.breakers.purgeValve ? 'ON' : 'OFF'}</strong>
            </div>
            <div className={`breaker ${mission?.breakers.beaconRelay ? 'on' : ''}`}>
              <span>beaconRelay</span><strong>{mission?.breakers.beaconRelay ? 'ON' : 'OFF'}</strong>
            </div>
          </div>

          <div className="placard">
            <div style={{ fontSize: 11, fontWeight: 800, color: '#fcd34d', textTransform: 'uppercase' }}>
              <ShieldAlert size={13} style={{ verticalAlign: 'middle' }} /> Mission Control Schematic Clue (Maya Cannot See This)
            </div>
            <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 4 }}>
              Read or punch this PIN on your keypad after enabling <code>cryoCoolant</code> + <code>auxPower</code>:
            </div>
            <div className="pin-code">{mission?.requiredPin ?? '4729'}</div>
          </div>
        </section>

        {/* CENTER COLUMN: LIVE RADIO LINK & VOICE TRANSCRIPT */}
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card-title">
            <span><PhoneCall size={14} style={{ verticalAlign: 'middle' }} /> Live ConversationRelay Stream</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className={`btn ${wsConnected ? 'btn-danger' : 'btn-primary'}`} onClick={connectLocalRelay}>
                {wsConnected ? <PhoneOff size={14} /> : <Phone size={14} />}
                {wsConnected ? 'Disconnect Radio' : 'Open Live Radio Link'}
              </button>
              <button className="btn btn-danger" onClick={sendInterrupt} disabled={!speaking}>
                <AlertTriangle size={14} /> Interrupt Maya
              </button>
            </div>
          </div>

          <div className="transcript">
            {(!mission || mission.transcript.length === 0) && (
              <div style={{ color: '#64748b', textAlign: 'center', marginTop: 80, fontSize: 13 }}>
                Click <strong>Open Live Radio Link</strong> (or dial your Twilio number once active) to hear Commander Maya Rao’s distress call.
              </div>
            )}
            {mission?.transcript.map((item) => (
              <div key={item.id} className={`msg ${item.speaker}`}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#94a3b8', marginBottom: 3 }}>
                  <strong>{item.speaker}</strong>
                  <span>{item.latencyMs !== undefined ? `${item.latencyMs}ms stream` : ''}</span>
                </div>
                <div>{item.text}</div>
              </div>
            ))}
            <div ref={transcriptEndRef} />
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button className={`btn ${micListening ? 'btn-danger' : 'btn-ghost'}`} onClick={toggleMic} title="Speak via Microphone">
              {micListening ? <MicOff size={16} /> : <Mic size={16} />}
            </button>
            <input
              className="input"
              placeholder='Speak or type an order (e.g. "Maya, seal Bay 4 bulkhead and enable cryoCoolant!")'
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') sendVoicePrompt(promptInput);
              }}
            />
            <button className="btn btn-primary" onClick={() => sendVoicePrompt(promptInput)}>
              <Send size={15} /> Send
            </button>
          </div>
        </section>

        {/* RIGHT COLUMN: TWILIO PHONE / VOICE SDK & TOOL TRACE */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="card">
            <div className="card-title">
              <span>Twilio Voice Access &amp; DTMF Keypad</span>
            </div>

            {health?.voiceSdkConfigured && (
              <div style={{ marginBottom: 12 }}>
                <button
                  className={`btn ${sdkActive ? 'btn-danger' : 'btn-primary'}`}
                  style={{ width: '100%' }}
                  onClick={sdkActive ? hangupTwilioBrowserCall : startTwilioBrowserCall}
                >
                  <PhoneCall size={14} /> {sdkActive ? 'End Twilio Browser Call' : 'Talk via Twilio Voice SDK'}
                </button>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input
                className="input"
                placeholder="Outbound Phone (+14155551234)"
                value={phoneInput}
                onChange={(e) => setPhoneInput(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="input"
                  placeholder="Access PIN"
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                />
                <button className="btn btn-primary" style={{ whiteSpace: 'nowrap' }} onClick={triggerPhoneCall}>
                  Call My Phone
                </button>
              </div>
            </div>

            <div className="keypad">
              {KEYPAD.map((d) => (
                <button key={d} className="keybtn" onClick={() => sendDtmf(d)}>
                  {d}
                </button>
              ))}
            </div>
          </div>

          <div className="card" style={{ flex: 1 }}>
            <div className="card-title">
              <span><Terminal size={14} style={{ verticalAlign: 'middle' }} /> Live Agent Tool Execution Log</span>
              <span>{mission?.toolEvents.length ?? 0}</span>
            </div>
            <div className="tool-feed">
              {(!mission || mission.toolEvents.length === 0) && (
                <div style={{ color: '#64748b', fontSize: 12 }}>No tool calls executed yet.</div>
              )}
              {mission?.toolEvents
                .slice()
                .reverse()
                .map((ev) => (
                  <div key={ev.id} className="tool-item">
                    <div style={{ color: ev.ok ? '#86efac' : '#fca5a5', fontWeight: 700 }}>
                      {ev.tool}({JSON.stringify(ev.args)})
                    </div>
                    <div style={{ color: '#94a3b8', marginTop: 3 }}>
                      → {JSON.stringify(ev.result)}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
