/**
 * Instrument icons.
 *
 * Each mark draws the instrument's characteristic gesture on a shared 16-unit grid
 * rather than depicting the object, which is what keeps it legible at 14px. They are
 * tinted with the track colour: colour alone stops scaling past a handful of tracks,
 * and it is the one channel a colour-blind user may not have at all, so the icon
 * carries the meaning and the colour reinforces it.
 *
 * Paths are inline rather than sprited — there are few enough that a sprite would add
 * a build step and an indirection for no gain.
 */

/** Keyed by instrument preset id, plus `recorded` for audio tracks. */
const PATHS: Record<string, React.JSX.Element> = {
  'drum-kit': (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <circle cx="8" cy="8" r="1.9" fill="currentColor" stroke="none" />
    </>
  ),
  'analog-bass': <path d="M1.5 8C2.8 3.6 5.2 3.6 6.5 8s3.7 4.4 5 0 2.2-2.7 3-1" />,
  rhodes: (
    <>
      <rect x="2" y="3.5" width="12" height="9" rx="0.6" />
      <path d="M6 3.5v9M10 3.5v9" />
      <rect x="5" y="3.5" width="2" height="5.2" fill="currentColor" stroke="none" />
      <rect x="9" y="3.5" width="2" height="5.2" fill="currentColor" stroke="none" />
    </>
  ),
  'warm-pad': <path d="M1.5 13Q8 8 14.5 13M1.5 10Q8 5 14.5 10M1.5 7Q8 2 14.5 7" />,
  'pluck-lead': <path d="M1.5 13.5L3.5 3c2.5 0 3 10.5 11 10.5" />,
  'noise-sweep': <path d="M2 13.5v-1.6M5 13.5v-3.4M8 13.5v-5.2M11 13.5v-7M14 13.5v-8.8" />,
  recorded: (
    <>
      <rect x="6" y="1.8" width="4" height="7.4" rx="2" />
      <path d="M3.6 8.2a4.4 4.4 0 0 0 8.8 0M8 12.6v1.9M5.6 14.5h4.8" />
    </>
  ),
}

const FALLBACK = PATHS['warm-pad']

export interface IconProps {
  /** Instrument preset id, or `recorded` for an audio track. */
  name: string
  size?: number
  className?: string
  /** Any CSS colour. Defaults to inheriting from the parent. */
  color?: string
}

export function Icon({ name, size = 14, className, color }: IconProps): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      className={className}
      // Decorative: the track name beside it already carries the meaning.
      aria-hidden="true"
      focusable="false"
      style={{
        display: 'block',
        flex: 'none',
        color,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }}
    >
      {PATHS[name] ?? FALLBACK}
    </svg>
  )
}

/** Number of colours in the track palette, matching `--trk-*` in tokens.css. */
export const TRACK_PALETTE_SIZE = 6

/** CSS value for a track's colour index. Wraps, so a project can hold more tracks
 *  than the palette has entries without any of them ending up uncoloured. */
export function trackColor(index: number): string {
  return `var(--trk-${((index % TRACK_PALETTE_SIZE) + TRACK_PALETTE_SIZE) % TRACK_PALETTE_SIZE})`
}
