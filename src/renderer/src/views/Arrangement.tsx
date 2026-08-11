import { useState } from 'react'

import {
  isMidiTrack,
  resolveClipNotes,
  songLengthBars,
  ticksPerBar,
  type AudioClip,
  type MidiClip,
  type Song,
  type Track,
} from '@shared/song'

import { Icon, trackColor } from '../ui/Icon'
import styles from './Arrangement.module.css'

/** At least this many bars are always shown, so an empty project still has a grid. */
const MIN_BARS = 8

export interface ArrangementProps {
  song: Song
  positionTicks: number
  onSeek: (tick: number) => void
}

/**
 * The timeline.
 *
 * Everything is positioned as a percentage of the song's total length rather than in
 * pixels, so the view reflows with the window without recomputing anything. Zooming
 * and horizontal scrolling arrive with the editing milestone; until then the whole
 * song is always in view, which is the right default for the eight-bar loops this
 * currently produces.
 */
export function Arrangement({ song, positionTicks, onSeek }: ArrangementProps): React.JSX.Element {
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)

  const barCount = Math.max(MIN_BARS, songLengthBars(song))
  const perBar = ticksPerBar(song.timeSignature)
  const totalTicks = barCount * perBar

  const percent = (ticks: number): string => `${(ticks / totalTicks) * 100}%`

  /** Turn a click anywhere on the ruler into a playhead position. */
  const seekFromEvent = (event: React.MouseEvent<HTMLDivElement>): void => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientX - bounds.left) / bounds.width
    onSeek(Math.round(Math.max(0, Math.min(1, ratio)) * totalTicks))
  }

  return (
    <section className={styles.arrangement}>
      <div className={styles.ruler}>
        <div className={styles.rulerCorner}>Arrangement</div>
        <div
          className={styles.rulerLane}
          onClick={seekFromEvent}
          role="presentation"
          title="Click to move the playhead"
        >
          {song.sections.map((section) => (
            <div
              key={section.id}
              className={styles.section}
              style={{ left: percent(section.startTick), width: percent(section.lengthTicks) }}
            >
              {section.name}
            </div>
          ))}

          {Array.from({ length: barCount }, (_, bar) => (
            <div key={bar} className={styles.barTick} style={{ left: percent(bar * perBar) }}>
              {bar + 1}
            </div>
          ))}
        </div>
      </div>

      <div className={styles.scroll}>
        {song.tracks.length === 0 ? (
          <p className={styles.empty}>No tracks yet.</p>
        ) : (
          song.tracks.map((track) => (
            <TrackRow
              key={track.id}
              track={track}
              song={song}
              totalTicks={totalTicks}
              barCount={barCount}
              selectedClipId={selectedClipId}
              onSelectClip={setSelectedClipId}
            />
          ))
        )}

        <div
          className={styles.playhead}
          style={{
            left: `calc(var(--track-header-w) + (100% - var(--track-header-w)) * ${
              totalTicks === 0 ? 0 : positionTicks / totalTicks
            })`,
          }}
        />
      </div>
    </section>
  )
}

interface TrackRowProps {
  track: Track
  song: Song
  totalTicks: number
  barCount: number
  selectedClipId: string | null
  onSelectClip: (id: string) => void
}

function TrackRow({
  track,
  song,
  totalTicks,
  barCount,
  selectedClipId,
  onSelectClip,
}: TrackRowProps): React.JSX.Element {
  const color = trackColor(track.color)
  const preset = isMidiTrack(track) ? track.instrument.preset : 'recorded'

  return (
    <div className={styles.track}>
      <div className={styles.trackHead}>
        <div className={styles.trackColor} style={{ background: color }} />
        <Icon name={preset} color={color} className={styles.trackIcon} />

        <div className={styles.trackName}>
          {track.name}
          <span className={styles.trackPreset}>{preset}</span>
        </div>

        {/* Not yet wired: mute and solo need a document mutation, which arrives with
            the tool layer. Shown because the row is meaningless without them. */}
        <button
          type="button"
          className={`${styles.toggle} ${track.mute ? styles.mute : ''}`}
          title={`Mute ${track.name}`}
          disabled
        >
          M
        </button>
        <button
          type="button"
          className={`${styles.toggle} ${track.solo ? styles.solo : ''}`}
          title={`Solo ${track.name}`}
          disabled
        >
          S
        </button>
      </div>

      <div
        className={`${styles.lane} ${track.mute ? styles.muted : ''}`}
        style={{ ['--bar-width' as string]: `${100 / barCount}%` }}
      >
        {/* Branching on the track rather than on each clip is what lets the compiler
            know a MIDI track holds MIDI clips — narrowing the track after the clips
            have been pulled out of it proves nothing about them. */}
        {isMidiTrack(track)
          ? track.clips.map((clip) => (
              <ClipBlock
                key={clip.id}
                clip={clip}
                color={color}
                totalTicks={totalTicks}
                label={clipLabel(clip, song)}
                selected={selectedClipId === clip.id}
                onSelect={onSelectClip}
              >
                <ClipNotes clip={clip} song={song} />
              </ClipBlock>
            ))
          : track.clips.map((clip) => (
              <ClipBlock
                key={clip.id}
                clip={clip}
                color={color}
                totalTicks={totalTicks}
                label={clipLabel(clip, song)}
                selected={selectedClipId === clip.id}
                onSelect={onSelectClip}
              />
            ))}
      </div>
    </div>
  )
}

interface ClipBlockProps {
  clip: MidiClip | AudioClip
  color: string
  totalTicks: number
  label: string
  selected: boolean
  onSelect: (id: string) => void
  children?: React.ReactNode
}

function ClipBlock({
  clip,
  color,
  totalTicks,
  label,
  selected,
  onSelect,
  children,
}: ClipBlockProps): React.JSX.Element {
  return (
    <button
      type="button"
      className={`${styles.clip} ${selected ? styles.selected : ''}`}
      style={{
        ['--clip-color' as string]: color,
        left: `${(clip.startTick / totalTicks) * 100}%`,
        width: `${(clip.lengthTicks / totalTicks) * 100}%`,
      }}
      onClick={() => onSelect(clip.id)}
    >
      <span className={styles.clipTitle}>{label}</span>
      {children}
    </button>
  )
}

function clipLabel(clip: MidiClip | AudioClip, song: Song): string {
  if (clip.name) return clip.name
  if ('patternId' in clip && clip.patternId) {
    return song.patterns.find((pattern) => pattern.id === clip.patternId)?.name ?? 'Pattern'
  }
  if ('assetId' in clip) {
    return song.assets.find((asset) => asset.id === clip.assetId)?.name ?? 'Audio'
  }
  return 'Clip'
}

/** A miniature of the clip's notes, scaled to whatever pitch range it happens to use
 *  so a bass line and a hi-hat pattern are both legible in a 30px tall block. */
function ClipNotes({ clip, song }: { clip: MidiClip; song: Song }): React.JSX.Element | null {
  const notes = resolveClipNotes(clip, song.patterns)
  if (notes.length === 0) return null

  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (const note of notes) {
    if (note.pitch < low) low = note.pitch
    if (note.pitch > high) high = note.pitch
  }
  const range = Math.max(1, high - low)

  return (
    <span className={styles.clipNotes}>
      {notes.map((note, index) => (
        <span
          key={index}
          className={styles.note}
          style={{
            left: `${(note.start / clip.lengthTicks) * 100}%`,
            width: `${Math.max(1.2, (note.duration / clip.lengthTicks) * 100)}%`,
            bottom: `${((note.pitch - low) / range) * 82}%`,
            opacity: 0.45 + note.velocity * 0.55,
          }}
        />
      ))}
    </span>
  )
}
