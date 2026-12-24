import { memo } from 'react';
import type { CoverPresetPaletteSpec } from '@/lib/coverPresets';

interface ArtworkProps {
  palette: CoverPresetPaletteSpec;
}

/**
 * Interlocking dual-tone geometric circular arcs (inspired by Agile Strategy Guide).
 */
export const OrbitArtwork = memo(function OrbitArtwork({
  palette,
}: ArtworkProps) {
  const primary = palette.isLight ? '#182b49' : palette.ink;
  const secondary = palette.accent;
  return (
    <svg
      viewBox="0 0 160 120"
      aria-hidden="true"
      className="h-full w-full overflow-visible"
    >
      {/* Outer left accent arc */}
      <path
        d="M 80 12 A 48 48 0 0 0 32 60 A 48 48 0 0 0 80 108 L 80 86 A 26 26 0 0 1 54 60 A 26 26 0 0 1 80 34 Z"
        fill={secondary}
      />
      {/* Outer right ink arc */}
      <path
        d="M 80 12 A 48 48 0 0 1 128 60 A 48 48 0 0 1 80 108 L 80 86 A 26 26 0 0 0 106 60 A 26 26 0 0 0 80 34 Z"
        fill={primary}
      />
      {/* Interlocking top-left ink bridge */}
      <path
        d="M 80 12 A 48 48 0 0 0 38 36 L 57 47 A 26 26 0 0 1 80 34 Z"
        fill={primary}
      />
      {/* Interlocking bottom-right accent bridge */}
      <path
        d="M 122 84 A 48 48 0 0 1 80 108 L 80 86 A 26 26 0 0 0 103 73 Z"
        fill={secondary}
      />
      {/* Dynamic center split cutouts */}
      <path
        d="M 62 54 L 84 54 L 84 44 L 101 60 L 84 76 L 84 66 L 62 66 Z"
        fill={palette.bg}
      />
      <circle cx="80" cy="60" r="10" fill={primary} />
      <circle cx="80" cy="60" r="4.5" fill={palette.bg} />
    </svg>
  );
});

/**
 * Framed mid-century abstract geometric collage (inspired by The Artist's Struggle for Integrity).
 */
export const CollageArtwork = memo(function CollageArtwork({
  palette,
}: ArtworkProps) {
  const plateBg = palette.isLight ? '#181414' : '#0f0e13';
  const warmAccent = palette.accent;
  const goldTone = palette.isLight ? '#e8a838' : '#f0b849';
  const hillTone = palette.isLight ? '#8c3b20' : palette.surface;
  const pillarBg = palette.isLight ? '#f5f1e8' : palette.ink;
  const dotTone = palette.isLight ? '#c23616' : palette.accent;

  return (
    <svg
      viewBox="0 0 160 112"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      className="h-full w-full"
    >
      <rect width="160" height="112" fill={plateBg} />
      {/* Subtle diagonal warm sweep */}
      <path d="M 0 38 Q 48 18 96 64 L 0 92 Z" fill={hillTone} opacity="0.92" />
      {/* Glowing golden sun orb */}
      <circle cx="116" cy="48" r="32" fill={goldTone} />
      {/* Deep foreground organic hill */}
      <path d="M 0 88 Q 52 54 160 74 L 160 112 L 0 112 Z" fill="#1b1514" />
      {/* Warm secondary wedge */}
      <path d="M 96 70 Q 134 56 160 80 L 160 112 L 108 112 Z" fill={warmAccent} opacity="0.88" />
      {/* Crisp vertical monolith with emblem dot */}
      <rect
        x="67"
        y="24"
        width="26"
        height="64"
        rx="2"
        fill={pillarBg}
      />
      <circle cx="80" cy="58" r="7.5" fill={dotTone} />
      <rect x="74" y="32" width="12" height="2" rx="1" fill={plateBg} opacity="0.35" />
    </svg>
  );
});

/**
 * Centered celestial compass star inside dotted constellation (inspired by Effectual Entrepreneurship).
 */
export const CompassArtwork = memo(function CompassArtwork({
  palette,
}: ArtworkProps) {
  const starColor = palette.accent;
  const lineColor = palette.muted;
  return (
    <svg
      viewBox="0 0 160 126"
      aria-hidden="true"
      className="h-full w-full"
    >
      {/* Faint constellation octagon */}
      <polygon
        points="80,12 117,27 132,63 117,99 80,114 43,99 28,63 43,27"
        fill="none"
        stroke={lineColor}
        strokeWidth="0.9"
        strokeDasharray="2 3"
        opacity="0.55"
      />
      {/* Concentric astrolabe rings */}
      <circle
        cx="80"
        cy="63"
        r="34"
        fill="none"
        stroke={starColor}
        strokeWidth="0.8"
        opacity="0.35"
      />
      <circle
        cx="80"
        cy="63"
        r="19"
        fill="none"
        stroke={lineColor}
        strokeWidth="0.7"
        strokeDasharray="1.5 2.5"
        opacity="0.45"
      />
      {/* Subtle diagonal rays */}
      <line x1="56" y1="39" x2="104" y2="87" stroke={starColor} strokeWidth="0.8" opacity="0.35" />
      <line x1="104" y1="39" x2="56" y2="87" stroke={starColor} strokeWidth="0.8" opacity="0.35" />
      {/* Vertex star dots */}
      {[
        [80, 12],
        [117, 27],
        [132, 63],
        [117, 99],
        [80, 114],
        [43, 99],
        [28, 63],
        [43, 27],
      ].map(([cx, cy]) => (
        <circle
          key={`${cx}-${cy}`}
          cx={cx}
          cy={cy}
          r="2"
          fill={starColor}
          opacity="0.75"
        />
      ))}
      {/* Main 4-point compass star */}
      <polygon
        points="80,26 88,55 117,63 88,71 80,100 72,71 43,63 72,55"
        fill={starColor}
      />
      {/* Inner faceted highlight */}
      <polygon
        points="80,26 88,55 80,63"
        fill={palette.ink}
        opacity="0.28"
      />
      <polygon
        points="80,100 72,71 80,63"
        fill={palette.bg}
        opacity="0.28"
      />
      <circle cx="80" cy="63" r="4.2" fill={palette.bg} />
      <circle cx="80" cy="63" r="2" fill={starColor} />
    </svg>
  );
});

/**
 * Ascending minimalist architectural staircase + rising sun (inspired by Strategic Independent).
 */
export const HorizonArtwork = memo(function HorizonArtwork({
  palette,
}: ArtworkProps) {
  const sun = palette.accent;
  const stepLight = palette.isLight ? '#ffffff' : '#ede6d1';
  const stepMid = palette.isLight ? palette.surface : '#cfc5a7';
  const ground = palette.isLight ? palette.ink : '#0b2218';

  return (
    <svg
      viewBox="0 0 160 108"
      preserveAspectRatio="xMidYMax slice"
      aria-hidden="true"
      className="h-full w-full"
    >
      {/* Rising warm sun */}
      <circle cx="110" cy="40" r="23" fill={sun} opacity="0.92" />
      {/* Subtle sun glow ring */}
      <circle cx="110" cy="40" r="32" fill={sun} opacity="0.14" />
      {/* Stepped ascending monoliths */}
      <polygon
        points="14,82 44,82 44,68 74,68 74,54 104,54 104,38 130,38 130,82 14,82"
        fill={stepLight}
      />
      {/* Side depth shadow planes */}
      <polygon
        points="130,38 142,46 142,82 130,82"
        fill={stepMid}
        opacity="0.88"
      />
      <rect x="44" y="68" width="4" height="14" fill={stepMid} opacity="0.55" />
      <rect x="74" y="54" width="4" height="28" fill={stepMid} opacity="0.55" />
      <rect x="104" y="38" width="4" height="44" fill={stepMid} opacity="0.55" />
      {/* Horizon ground band */}
      <rect x="0" y="82" width="160" height="26" fill={ground} opacity="0.65" />
      <line x1="0" y1="82" x2="160" y2="82" stroke={sun} strokeWidth="1" opacity="0.5" />
    </svg>
  );
});

/**
 * Crossing theatrical spotlight beams + glowing narrative curve (inspired by Storyteller Tactics).
 */
export const ArcBeamsArtwork = memo(function ArcBeamsArtwork({
  palette,
}: ArtworkProps) {
  const accent = palette.accent;
  return (
    <svg
      viewBox="0 0 180 120"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="h-full w-full"
    >
      {/* Left warm spotlight beam */}
      <polygon
        points="18,0 64,0 132,120 52,120"
        fill={accent}
        opacity="0.55"
      />
      {/* Right cool prism beam */}
      <polygon
        points="132,0 176,0 96,120 42,120"
        fill="#a78bfa"
        opacity="0.3"
      />
      {/* Narrative story arc spline */}
      <path
        d="M 14 96 C 48 92, 62 34, 96 34 C 126 34, 136 74, 166 72"
        fill="none"
        stroke={accent}
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      {/* Story nodes */}
      {[
        [14, 96],
        [62, 54],
        [96, 34],
        [136, 62],
        [166, 72],
      ].map(([cx, cy]) => (
        <g key={`${cx}-${cy}`}>
          <circle cx={cx} cy={cy} r="5" fill={accent} opacity="0.22" />
          <circle cx={cx} cy={cy} r="2.6" fill="#ffffff" stroke={accent} strokeWidth="1.2" />
        </g>
      ))}
    </svg>
  );
});

/**
 * Modernist Bauhaus 2x2 geometric modular tile block (inspired by Brand Tactics).
 */
export const BauhausArtwork = memo(function BauhausArtwork({
  palette,
}: ArtworkProps) {
  const red = palette.accent;
  const dark = palette.isLight ? '#151518' : '#0c0d11';
  const gold = '#f5b82e';
  const blue = '#2554b0';
  const cream = '#f6f3eb';

  return (
    <svg
      viewBox="0 0 160 112"
      aria-hidden="true"
      className="h-full w-full"
    >
      {/* Top-left tile: accent square + target circle */}
      <rect x="0" y="0" width="76" height="52" rx="1.5" fill={red} />
      <circle cx="38" cy="26" r="17" fill={cream} />
      <circle cx="38" cy="26" r="7" fill={dark} />

      {/* Top-right tile: dark square + bold gold triangle */}
      <rect x="82" y="0" width="78" height="52" rx="1.5" fill={dark} />
      <polygon points="121,8 148,45 94,45" fill={gold} />

      {/* Bottom-left tile: cobalt quarter-circle */}
      <rect x="0" y="58" width="52" height="54" rx="1.5" fill={cream} stroke={dark} strokeWidth="0.6" strokeOpacity="0.15" />
      <path d="M 0 112 L 0 58 L 52 58 A 54 54 0 0 0 0 112 Z" fill={blue} />

      {/* Bottom-right tile: dark block + geometric bars & dot */}
      <rect x="58" y="58" width="102" height="54" rx="1.5" fill={dark} />
      <rect x="70" y="70" width="52" height="8" rx="1" fill={red} />
      <rect x="70" y="84" width="76" height="6" rx="1" fill={cream} />
      <rect x="70" y="95" width="38" height="5" rx="1" fill={blue} />
      <circle cx="139" cy="74" r="7" fill={gold} />
    </svg>
  );
});

/**
 * Clean decentralized mesh node graph (inspired by Local-First Software).
 */
export const NetworkArtwork = memo(function NetworkArtwork({
  palette,
}: ArtworkProps) {
  const edge = palette.muted;
  const nodes: Array<{ cx: number; cy: number; color: string }> = [
    { cx: 80, cy: 18, color: palette.accent },
    { cx: 126, cy: 48, color: '#10b981' },
    { cx: 108, cy: 98, color: '#0f172a' },
    { cx: 52, cy: 98, color: '#f59e0b' },
    { cx: 34, cy: 48, color: '#06b6d4' },
  ];

  const center = { cx: 80, cy: 60 };

  return (
    <svg
      viewBox="0 0 160 116"
      aria-hidden="true"
      className="h-full w-full"
    >
      {/* Subtle outer orbit */}
      <circle
        cx={center.cx}
        cy={center.cy}
        r="43"
        fill="none"
        stroke={edge}
        strokeWidth="0.75"
        strokeDasharray="2 3"
        opacity="0.35"
      />
      {/* Mesh edges between outer nodes */}
      {nodes.map((n, i) => {
        const next = nodes[(i + 1) % nodes.length];
        const opp = nodes[(i + 2) % nodes.length];
        if (!next || !opp) return null;
        return (
          <g key={`e-${n.cx}-${n.cy}`}>
            <line
              x1={n.cx}
              y1={n.cy}
              x2={next.cx}
              y2={next.cy}
              stroke={edge}
              strokeWidth="1.1"
              opacity="0.55"
            />
            <line
              x1={n.cx}
              y1={n.cy}
              x2={opp.cx}
              y2={opp.cy}
              stroke={edge}
              strokeWidth="0.8"
              strokeDasharray="2.5 2.5"
              opacity="0.32"
            />
            <line
              x1={n.cx}
              y1={n.cy}
              x2={center.cx}
              y2={center.cy}
              stroke={edge}
              strokeWidth="0.9"
              opacity="0.4"
            />
          </g>
        );
      })}
      {/* Center sync hub */}
      <circle
        cx={center.cx}
        cy={center.cy}
        r="10"
        fill={palette.bg}
        stroke={palette.accent}
        strokeWidth="1.4"
      />
      <circle cx={center.cx} cy={center.cy} r="3.5" fill={palette.accent} />
      {/* Colored peer nodes */}
      {nodes.map((n) => (
        <g key={`n-${n.cx}-${n.cy}`}>
          <circle cx={n.cx} cy={n.cy} r="7.5" fill={palette.bg} />
          <circle cx={n.cx} cy={n.cy} r="5.4" fill={n.color} />
        </g>
      ))}
    </svg>
  );
});
