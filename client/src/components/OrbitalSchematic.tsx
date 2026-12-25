import type { BreakerState } from '../App';

interface OrbitalSchematicProps {
  bulkheadSealed: boolean;
  airlockUnlocked: boolean;
  breakers: BreakerState;
  oxygenPct: number;
  outcome: 'ACTIVE' | 'RESCUED' | 'LOST';
}

export function OrbitalSchematic({
  bulkheadSealed,
  airlockUnlocked,
  breakers,
  oxygenPct,
  outcome,
}: OrbitalSchematicProps) {
  const bayColor =
    outcome === 'RESCUED'
      ? '#10b981'
      : oxygenPct < 12
        ? '#f43f5e'
        : bulkheadSealed
          ? '#22d3ee'
          : '#f59e0b';

  return (
    <div
      style={{
        background: 'rgba(5, 10, 20, 0.85)',
        border: '1px solid rgba(148, 163, 184, 0.14)',
        borderRadius: 12,
        padding: '10px 12px',
        marginBottom: 14,
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 10.5,
          fontFamily: 'var(--mono)',
          color: '#94a3b8',
          marginBottom: 6,
        }}
      >
        <span>STATION BAY 4 SCHEMATIC</span>
        <span style={{ color: bayColor, fontWeight: 700 }}>
          {outcome === 'RESCUED' ? 'POD EXTRACTED' : bulkheadSealed ? 'PRESSURE HOLD' : 'HULL BREACH'}
        </span>
      </div>
      <svg viewBox="0 0 360 112" width="100%" style={{ display: 'block' }}>
        <defs>
          <pattern id="grid" width="18" height="18" patternUnits="userSpaceOnUse">
            <path d="M 18 0 L 0 0 0 18" fill="none" stroke="rgba(148,163,184,0.08)" strokeWidth="0.7" />
          </pattern>
        </defs>
        <rect width="360" height="112" rx="8" fill="url(#grid)" />

        {/* Power Rail Lines */}
        <path
          d="M 55 86 H 165"
          stroke={breakers.cryoCoolant ? '#22d3ee' : '#334155'}
          strokeWidth="2.5"
          strokeDasharray={breakers.cryoCoolant ? 'none' : '4 3'}
        />
        <path
          d="M 165 86 H 275"
          stroke={breakers.auxPower ? '#10b981' : '#334155'}
          strokeWidth="2.5"
          strokeDasharray={breakers.auxPower ? 'none' : '4 3'}
        />
        <path
          d="M 275 52 H 322"
          stroke={breakers.beaconRelay ? '#a78bfa' : '#334155'}
          strokeWidth="2.5"
        />

        {/* Cryo Pod Node */}
        <rect
          x="16"
          y="22"
          width="74"
          height="52"
          rx="7"
          fill={breakers.cryoCoolant ? 'rgba(34,211,238,0.12)' : 'rgba(15,23,42,0.9)'}
          stroke={breakers.cryoCoolant ? '#22d3ee' : '#475569'}
          strokeWidth="1.4"
        />
        <text x="53" y="45" textAnchor="middle" fill="#e2e8f0" fontSize="9.5" fontWeight="700" fontFamily="monospace">
          CRYO LOOP
        </text>
        <text
          x="53"
          y="60"
          textAnchor="middle"
          fill={breakers.cryoCoolant ? '#67e8f9' : '#64748b'}
          fontSize="8.5"
          fontFamily="monospace"
        >
          {breakers.cryoCoolant ? 'ACTIVE' : 'OFFLINE'}
        </text>

        {/* Bulkhead Gate */}
        <rect
          x="105"
          y="16"
          width="16"
          height="64"
          rx="3"
          fill={bulkheadSealed ? '#10b981' : '#f43f5e'}
          opacity="0.88"
        />
        <text x="113" y="96" textAnchor="middle" fill={bulkheadSealed ? '#6ee7b7' : '#fda4af'} fontSize="8" fontFamily="monospace">
          {bulkheadSealed ? 'SEALED' : 'OPEN'}
        </text>

        {/* Habitat Bay 4 Core */}
        <rect
          x="136"
          y="20"
          width="94"
          height="56"
          rx="8"
          fill="rgba(15,23,42,0.92)"
          stroke={bayColor}
          strokeWidth="1.8"
        />
        <text x="183" y="43" textAnchor="middle" fill="#f8fafc" fontSize="10" fontWeight="800" fontFamily="monospace">
          BAY 4 HAB
        </text>
        <text x="183" y="59" textAnchor="middle" fill={bayColor} fontSize="9" fontFamily="monospace">
          MAYA RAO · O₂ {oxygenPct.toFixed(1)}%
        </text>

        {/* Airlock Hatch */}
        <rect
          x="244"
          y="24"
          width="48"
          height="48"
          rx="7"
          fill={airlockUnlocked ? 'rgba(16,185,129,0.16)' : 'rgba(245,158,11,0.1)'}
          stroke={airlockUnlocked ? '#10b981' : '#f59e0b'}
          strokeWidth="1.5"
        />
        <text x="268" y="46" textAnchor="middle" fill="#f8fafc" fontSize="8.5" fontWeight="700" fontFamily="monospace">
          HATCH
        </text>
        <text
          x="268"
          y="60"
          textAnchor="middle"
          fill={airlockUnlocked ? '#6ee7b7' : '#fcd34d'}
          fontSize="8"
          fontFamily="monospace"
        >
          {airlockUnlocked ? 'OPEN' : 'LOCKED'}
        </text>

        {/* Escape Pod Beacon */}
        <circle
          cx="334"
          cy="48"
          r="16"
          fill={outcome === 'RESCUED' ? 'rgba(16,185,129,0.28)' : breakers.beaconRelay ? 'rgba(167,139,250,0.2)' : 'rgba(15,23,42,0.9)'}
          stroke={outcome === 'RESCUED' ? '#10b981' : breakers.beaconRelay ? '#a78bfa' : '#475569'}
          strokeWidth="1.6"
        />
        <text x="334" y="51" textAnchor="middle" fill="#f8fafc" fontSize="8" fontWeight="800" fontFamily="monospace">
          {outcome === 'RESCUED' ? 'SAFE' : 'POD'}
        </text>
      </svg>
    </div>
  );
}
