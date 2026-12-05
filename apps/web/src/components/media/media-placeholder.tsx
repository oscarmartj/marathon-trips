import { brand } from '@mt/shared/brand';

/**
 * Task 15.2c: the generated stand-in when a race has no approved image (plan 15.2, section 6). Brand colours, an inline SVG
 * (no request, no photo), the same aspect ratio as the image it replaces so nothing moves, and hidden from assistive
 * technology: it says nothing about the race.
 */
export function MediaPlaceholder({ ratio, className }: { ratio: '4:3' | '16:9'; className?: string }) {
  const [w, h] = ratio === '4:3' ? [400, 300] : [1600, 900];
  const c = brand.colours;
  return (
    <svg className={['media-placeholder', className].filter(Boolean).join(' ')} viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true" focusable="false" preserveAspectRatio="xMidYMid slice">
      <rect width={w} height={h} fill={c.night} />
      <path d={`M0 ${h * 0.77} L${w} ${h * 0.5} V${h} H0Z`} fill={c.primary} />
      <path d={`M0 ${h * 0.87} L${w} ${h * 0.63} V${h} H0Z`} fill={c.accent} />
      <circle cx={w * 0.75} cy={h * 0.27} r={h * 0.13} fill={c.accent} />
    </svg>
  );
}
