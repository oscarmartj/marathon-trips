import type { CSSProperties } from 'react';
import { brand } from '@mt/shared/brand';

const SIZES = { '4:3': [400, 300], '16:9': [800, 450], '5:4': [500, 400], '1:1': [400, 400] } as const;
export type ArtRatio = keyof typeof SIZES;

/** A small stable number from a string, so the same race always gets the same composition. */
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/**
 * A stand-in for a photo that still looks designed (task 17.1): brand colours and three simple compositions (ice and sun,
 * the chevron mark, diagonal bands), picked from `seed` so every race keeps its own. No file, no request, hidden from
 * assistive technology (it says nothing about the race). It fills its parent's width at the given ratio; put it inside a
 * frame with a fixed `aspect-ratio` and it fills that too. `tone="night"` for cards on dark blocks, `tint` for light ones.
 */
export function ArtPlaceholder({ ratio = '4:3', seed = '', tone = 'night', className }: { ratio?: ArtRatio; seed?: string; tone?: 'night' | 'tint'; className?: string }) {
  const [w, h] = SIZES[ratio];
  const c = brand.colours;
  const night = tone === 'night';
  const bg = night ? c.night : c.surfaceTint;
  const a = night ? c.primary : c.hairline;
  const b = night ? c.accent : c.border;
  const raised = night ? c.nightRaised : c.hairline;
  const variant = hash(seed) % 3;
  return (
    <svg
      className={['art', className ?? ''].filter(Boolean).join(' ')}
      style={{ '--art-ratio': `${w} / ${h}` } as CSSProperties}
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
      data-art={variant}
    >
      <rect width={w} height={h} fill={bg} />
      {variant === 0 ? (
        <>
          <circle cx={w * 0.72} cy={h * 0.3} r={h * 0.16} fill={b} />
          <path d={`M0 ${h * 0.78} L${w} ${h * 0.5} V${h} H0Z`} fill={a} />
          <path d={`M0 ${h * 0.9} L${w} ${h * 0.66} V${h} H0Z`} fill={raised} />
        </>
      ) : null}
      {variant === 1 ? (
        <g transform={`translate(${w * 0.18} ${h * 0.14}) scale(${(h * 0.72) / 32})`}>
          <path d={brand.logo.markPath} fill={a} />
          <path d="M0 29h40" stroke={b} strokeWidth="2" />
        </g>
      ) : null}
      {variant === 2 ? (
        <>
          <path d={`M0 ${h} L${w * 0.45} 0 H${w * 0.7} L${w * 0.25} ${h}Z`} fill={raised} />
          <path d={`M${w * 0.35} ${h} L${w * 0.8} 0 H${w * 0.9} L${w * 0.45} ${h}Z`} fill={a} />
          <path d={`M${w * 0.55} ${h} L${w} 0 V${h * 0.35} L${w * 0.7} ${h}Z`} fill={b} />
        </>
      ) : null}
    </svg>
  );
}
