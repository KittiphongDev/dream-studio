import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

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

import { edits } from '../state/edits'
import { rafThrottle } from '../state/gesture'
import type { Transport as TransportState } from '../state/useTransport'
import { ColorSwatches, ContextMenu } from '../ui/ContextMenu'
import { confirmDialog, promptDialog } from '../ui/Dialog'
import { Icon, TRACK_PALETTE_SIZE, trackColor } from '../ui/Icon'
import styles from './Arrangement.module.css'

/**
 * Width of the track header column. Defined here rather than in CSS because the
 * playhead and every pointer-to-tick conversion need it too — one source of truth,
 * pushed into CSS as a variable.
 */
const HEADER_WIDTH = 208

/**
 * Row height at which a track header gains its volume, pan and pitch controls.
 *
 * Below it there is not enough room for a control anyone could reliably hit, so the
 * header keeps only its name and the mute/solo pair — the same trade every DAW makes
 * as tracks are collapsed. Everything remains reachable in the mixer at any height.
 */
const CONTROLS_MIN_HEIGHT = 60

/** Zoom levels, in pixels per bar. */
const ZOOM_LEVELS = [16, 24, 32, 48, 64, 96, 128, 192, 256]
const DEFAULT_ZOOM = 64

/** Empty bars kept beyond the end of the song, so there is always somewhere to
 *  arrange into without first having to extend anything. */
const TRAILING_BARS = 32
const MIN_BARS = 64

/** Track heights, in pixels — the vertical equivalent of the zoom levels. */
const ROW_HEIGHTS = [28, 36, 46, 60, 80, 110]
/** Tall enough to show the inline mixer controls — see `CONTROLS_MIN_HEIGHT`. Starting
 *  below that would hide the volume and pitch controls behind a setting nobody knows
 *  to look for. */
const DEFAULT_ROW_HEIGHT = 60

/**
 * What a click does.
 *
 * Right-click used to delete a clip outright, which is a destructive action on the
 * least deliberate gesture in the app and left nowhere to put anything else. A mode
 * makes deleting something you opt into, and frees the right button for a menu.
 */
export type ToolMode = 'select' | 'delete'

/**
 * The playhead, driven straight into the DOM.
 *
 * Rendering this from React state would re-render the entire arrangement — every
 * instrument line, every track, every miniature note — on every animation frame, which
 * starves Tone's scheduler on the same thread and drops notes. Writing one `style.left`
 * costs nothing and touches no other element.
 */
function Playhead({
  transport,
  tickToX,
  offset,
}: {
  transport: TransportState
  tickToX: (ticks: number) => number
  offset: number
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const move = (ticks: number): void => {
      const element = ref.current
      if (element) element.style.left = `${offset + tickToX(ticks)}px`
    }
    move(transport.getPosition())
    return transport.subscribePosition(move)
  }, [transport, tickToX, offset])

  return <div ref={ref} className={styles.playhead} />
}

export interface ArrangementProps {
  song: Song
  transport: TransportState
  onSeek: (tick: number) => void
  selectedClipId: string | null
  onSelectClip: (id: string) => void
  tool: ToolMode
  onToolChange: (tool: ToolMode) => void
  /** Bound keys for the two tools, shown on their buttons. */
  toolKeys: { select: string; delete: string }
}

/** The track most recently copied or cut. Module scope so it survives re-renders and
 *  is shared with the keyboard shortcuts in the shell. */
let clipboardTrack: Track | null = null

export function getClipboardTrack(): Track | null {
  return clipboardTrack
}

export function setClipboardTrack(track: Track | null): void {
  clipboardTrack = track
}

/**
 * The timeline.
 *
 * Laid out in pixels at a chosen zoom rather than as a percentage of the window, so a
 * song can be any length and is scrolled to rather than squeezed. Track headers stay
 * pinned while scrolling sideways and the ruler stays pinned while scrolling down —
 * both with CSS `sticky`, so there is no scroll-syncing code to drift out of step.
 */
export function Arrangement({
  song,
  transport,
  onSeek,
  selectedClipId,
  onSelectClip,
  tool,
  onToolChange,
  toolKeys,
}: ArrangementProps): React.JSX.Element {
  const [pxPerBar, setPxPerBar] = useState(DEFAULT_ZOOM)
  const [rowHeight, setRowHeight] = useState(DEFAULT_ROW_HEIGHT)
  const [menu, setMenu] = useState<{ track: Track; x: number; y: number } | null>(null)
  const [clipMenu, setClipMenu] = useState<{
    clip: MidiClip | AudioClip
    track: Track
    x: number
    y: number
  } | null>(null)
  const [reorder, setReorder] = useState<{ trackId: string; overIndex: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const perBar = ticksPerBar(song.timeSignature)
  // The song's own length is the floor, but never less than what is already arranged —
  // shrinking the room must not hide clips that exist.
  const barCount = Math.max(song.lengthBars, songLengthBars(song) + TRAILING_BARS, MIN_BARS)
  const laneWidth = barCount * pxPerBar

  const tickToX = useCallback((ticks: number) => (ticks / perBar) * pxPerBar, [perBar, pxPerBar])

  /** Ctrl/Cmd + wheel zooms, keeping the bar under the pointer where it was. */
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return undefined

    function onWheel(event: WheelEvent): void {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()

      const index = ZOOM_LEVELS.indexOf(pxPerBar)
      const next = ZOOM_LEVELS[Math.max(0, Math.min(ZOOM_LEVELS.length - 1, index + (event.deltaY < 0 ? 1 : -1)))]
      if (next === pxPerBar) return

      // Anchor the zoom on the pointer rather than the left edge, so the bar you are
      // looking at stays under the cursor.
      const container = scrollRef.current
      if (container) {
        const offset = event.clientX - container.getBoundingClientRect().left - HEADER_WIDTH
        const barAtPointer = (container.scrollLeft + offset) / pxPerBar
        requestAnimationFrame(() => {
          container.scrollLeft = barAtPointer * next - offset
        })
      }
      setPxPerBar(next)
    }

    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [pxPerBar])

  /**
   * Dragging a track header up or down reorders the track list.
   *
   * The drop target is found by hit-testing the row under the pointer rather than by
   * measuring offsets, so it stays correct however the timeline is scrolled or zoomed
   * and needs no knowledge of row heights. Nothing is committed until the pointer is
   * released, so a drag is one undo step and the audio graph is never rebuilt mid-drag.
   */
  const reorderRef = useRef(reorder)
  reorderRef.current = reorder

  useEffect(() => {
    if (!reorder) return undefined

    function move(event: PointerEvent): void {
      const current = reorderRef.current
      if (!current) return

      const row = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest('[data-track-id]')
      const overId = row?.getAttribute('data-track-id')
      if (!overId) return

      const overIndex = song.tracks.findIndex((track) => track.id === overId)
      if (overIndex === -1 || overIndex === current.overIndex) return
      setReorder({ ...current, overIndex })
    }

    function up(): void {
      const current = reorderRef.current
      setReorder(null)
      if (!current) return

      const from = song.tracks.findIndex((track) => track.id === current.trackId)
      if (from !== -1 && from !== current.overIndex) {
        void edits.reorderTrack(current.trackId, current.overIndex)
      }
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    // Only the transition into and out of a drag re-binds; `song.tracks` is read
    // through the closure and is stable for the length of a gesture.
  }, [reorder !== null, song.tracks])

  const seekFromEvent = (event: React.MouseEvent<HTMLDivElement>): void => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = Math.max(0, event.clientX - bounds.left)
    onSeek(Math.round((x / pxPerBar) * perBar))
  }

  return (
    <section className={styles.arrangement}>
      <div className={styles.toolbar}>
        <span className={styles.title}>Arrangement</span>

        <div className={styles.tools} role="group" aria-label="Tool">
          {([
            { mode: 'select', label: 'Select', key: toolKeys.select },
            { mode: 'delete', label: 'Delete', key: toolKeys.delete },
          ] as const).map(({ mode, label, key }) => (
            <button
              key={mode}
              type="button"
              className={`${styles.tool} ${tool === mode ? styles.activeTool : ''}`}
              aria-pressed={tool === mode}
              title={
                mode === 'select'
                  ? `Select — click a track to edit it, drag to move it (${key})`
                  : `Delete — click a track to remove it (${key})`
              }
              onClick={() => onToolChange(mode)}
            >
              {label}
              <span className={styles.toolKey}>{key}</span>
            </button>
          ))}
        </div>

        <span className={styles.hint}>
          {tool === 'delete'
            ? 'Click a track to delete it'
            : 'Double-click a line to add a track · right-click for options'}
        </span>

        <div className={styles.lengthField}>
          Bars
          <input
            type="number"
            min={1}
            max={2048}
            aria-label="Song length in bars"
            value={song.lengthBars}
            onChange={(event) => {
              const next = Number(event.target.value)
              if (Number.isFinite(next) && next >= 1) void edits.setSong({ lengthBars: next })
            }}
          />
          <div className={styles.zoom}>
            <button
              type="button"
              onClick={() => void edits.setSong({ lengthBars: Math.max(1, song.lengthBars - 8) })}
              aria-label="Eight bars shorter"
              title="Eight bars shorter"
            >
              −
            </button>
            <button
              type="button"
              onClick={() =>
                void edits.setSong({ lengthBars: Math.min(2048, song.lengthBars + 8) })
              }
              aria-label="Eight bars longer"
              title="Eight bars longer"
            >
              +
            </button>
          </div>
        </div>

        <div className={styles.zoom} title="Track height">
          <button
            type="button"
            onClick={() =>
              setRowHeight((current) => ROW_HEIGHTS[Math.max(0, ROW_HEIGHTS.indexOf(current) - 1)])
            }
            aria-label="Shorter tracks"
          >
            ↕−
          </button>
          <button
            type="button"
            onClick={() =>
              setRowHeight(
                (current) =>
                  ROW_HEIGHTS[Math.min(ROW_HEIGHTS.length - 1, ROW_HEIGHTS.indexOf(current) + 1)],
              )
            }
            aria-label="Taller tracks"
          >
            ↕+
          </button>
        </div>

        <div className={styles.zoom} title="Horizontal zoom — Ctrl+scroll">
          <button
            type="button"
            onClick={() =>
              setPxPerBar((current) => ZOOM_LEVELS[Math.max(0, ZOOM_LEVELS.indexOf(current) - 1)])
            }
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            onClick={() =>
              setPxPerBar(
                (current) =>
                  ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, ZOOM_LEVELS.indexOf(current) + 1)],
              )
            }
            aria-label="Zoom in"
          >
            +
          </button>
        </div>
      </div>

      <div
        className={`${styles.scroll} ${tool === 'delete' ? styles.deleting : ''}`}
        ref={scrollRef}
      >
        <div
          className={styles.timeline}
          style={{
            ['--header-width' as string]: `${HEADER_WIDTH}px`,
            ['--lane-width' as string]: `${laneWidth}px`,
            ['--bar-width' as string]: `${pxPerBar}px`,
            width: HEADER_WIDTH + laneWidth,
          }}
        >
          <div className={styles.ruler}>
            <div className={styles.rulerCorner} />
            <div
              className={styles.rulerLane}
              style={{ width: laneWidth }}
              onClick={seekFromEvent}
              role="presentation"
              title="Click to move the playhead"
            >
              {song.sections.map((section) => (
                <div
                  key={section.id}
                  className={styles.section}
                  style={{ left: tickToX(section.startTick), width: tickToX(section.lengthTicks) }}
                >
                  {section.name}
                </div>
              ))}

              {Array.from({ length: barCount }, (_, bar) => bar).map((bar) => {
                // Thin out numbers when zoomed out, or they overlap into a smear.
                const step = pxPerBar < 24 ? 8 : pxPerBar < 48 ? 4 : 1
                if (bar % step !== 0) return null
                return (
                  <div key={bar} className={styles.barTick} style={{ left: bar * pxPerBar }}>
                    {bar + 1}
                  </div>
                )
              })}
            </div>
          </div>

          {song.tracks.map((track, index) => (
            <TrackRow
              key={track.id}
              track={track}
              song={song}
              index={index}
              pxPerBar={pxPerBar}
              perBar={perBar}
              laneWidth={laneWidth}
              rowHeight={rowHeight}
              selectedClipId={selectedClipId}
              onSelectClip={onSelectClip}
              tool={tool}
              onClipContextMenu={(clip, event) => {
                event.preventDefault()
                setClipMenu({ clip, track, x: event.clientX, y: event.clientY })
              }}
              dragging={reorder?.trackId === track.id}
              dropTarget={reorder !== null && reorder.trackId !== track.id && reorder.overIndex === index}
              onStartReorder={() => setReorder({ trackId: track.id, overIndex: index })}
              onContextMenu={(event) => {
                event.preventDefault()
                setMenu({ track, x: event.clientX, y: event.clientY })
              }}
            />
          ))}

          <AddTrackRow empty={song.tracks.length === 0} />

          <Playhead transport={transport} tickToX={tickToX} offset={HEADER_WIDTH} />
        </div>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: 'Rename…',
              onSelect: () => {
                void promptDialog({
                  title: 'Rename instrument line',
                  label: 'Name',
                  initial: menu.track.name,
                }).then((name) => {
                  if (name) void edits.renameTrack(menu.track.id, name)
                })
              },
            },
            { label: 'Duplicate', onSelect: () => void edits.duplicateTrack(menu.track.id) },
            { separator: true, label: '' },
            { label: 'Copy', onSelect: () => setClipboardTrack(menu.track) },
            {
              label: 'Cut',
              onSelect: () => {
                setClipboardTrack(menu.track)
                void edits.removeTrack(menu.track.id)
              },
            },
            {
              label: 'Paste',
              disabled: getClipboardTrack() === null,
              onSelect: () => {
                const copied = getClipboardTrack()
                if (copied) void edits.pasteTrack(copied)
              },
            },
            { separator: true, label: '' },
            {
              label: menu.track.mute ? 'Unmute' : 'Mute',
              onSelect: () =>
                void edits.updateTrack({ trackId: menu.track.id, mute: !menu.track.mute }),
            },
            {
              label: menu.track.solo ? 'Unsolo' : 'Solo',
              onSelect: () =>
                void edits.updateTrack({ trackId: menu.track.id, solo: !menu.track.solo }),
            },
            { separator: true, label: '' },
            {
              label: 'Delete instrument line',
              danger: true,
              onSelect: () => void edits.removeTrack(menu.track.id),
            },
          ]}
        >
          <ColorSwatches
            count={TRACK_PALETTE_SIZE}
            onPick={(color) => {
              void edits.updateTrack({ trackId: menu.track.id, color })
              setMenu(null)
            }}
          />
        </ContextMenu>
      )}

      {clipMenu && (
        <ClipMenu
          clip={clipMenu.clip}
          track={clipMenu.track}
          song={song}
          x={clipMenu.x}
          y={clipMenu.y}
          onClose={() => setClipMenu(null)}
        />
      )}
    </section>
  )
}

/**
 * The right-click menu for a track (one block on an instrument line).
 *
 * Level and pitch live here rather than on the block itself because a clip can be a
 * few pixels wide at low zoom — there is nowhere to put a control that is always
 * reachable, but a menu is always the same size.
 */
function ClipMenu({
  clip,
  track,
  song,
  x,
  y,
  onClose,
}: {
  clip: MidiClip | AudioClip
  track: Track
  song: Song
  x: number
  y: number
  onClose: () => void
}): React.JSX.Element {
  const midi = 'velocityScale' in clip
  const perBar = ticksPerBar(song.timeSignature)
  const startBar = Math.round(clip.startTick / perBar) + 1

  const setLevel = useMemo(
    () => rafThrottle((level: number) => void edits.updateClip({ clipId: clip.id, level })),
    [clip.id],
  )

  return (
    <ContextMenu
      x={x}
      y={y}
      onClose={onClose}
      items={[
        {
          label: 'Rename…',
          onSelect: () => {
            void promptDialog({
              title: 'Rename track',
              label: 'Name',
              initial: clipLabel(clip, song),
            }).then((name) => {
              if (name) void edits.updateClip({ clipId: clip.id, name })
            })
          },
        },
        { label: 'Duplicate', onSelect: () => void edits.duplicateClip(clip.id) },
        {
          label: 'Duplicate to the next bar',
          onSelect: () =>
            void edits.duplicateClip(clip.id, startBar + Math.round(clip.lengthTicks / perBar)),
        },
        { separator: true, label: '' },
        {
          label: 'Up an octave',
          onSelect: () =>
            void edits.updateClip({
              clipId: clip.id,
              transpose: Math.min(48, clip.transpose + 12),
            }),
        },
        {
          label: 'Down an octave',
          onSelect: () =>
            void edits.updateClip({
              clipId: clip.id,
              transpose: Math.max(-48, clip.transpose - 12),
            }),
        },
        {
          label: 'Reset pitch',
          disabled: clip.transpose === 0,
          onSelect: () => void edits.updateClip({ clipId: clip.id, transpose: 0 }),
        },
        { separator: true, label: '' },
        {
          label: 'Delete track',
          danger: true,
          onSelect: () => void edits.deleteClip(clip.id),
        },
      ]}
    >
      <div className={styles.clipMenuFoot}>
        <span className={styles.clipMenuWhere}>
          {track.name} · bar {startBar} · {clip.transpose === 0 ? 'no shift' : `${clip.transpose > 0 ? '+' : ''}${clip.transpose} st`}
        </span>

        {/* This is the "volume for each track, not the whole line" control. It scales
            the clip's own note velocities, so two placements of one pattern can sit at
            different levels while remaining the same notes. */}
        {midi ? (
          <Slider
            className={styles.clipLevel}
            label="Track level"
            value={clip.velocityScale}
            min={0}
            max={2}
            step={0.05}
            format={(level) => `Level ${Math.round(level * 100)}%`}
            onChange={setLevel}
            onReset={() => void edits.updateClip({ clipId: clip.id, level: 1 })}
          />
        ) : (
          <span className={styles.clipMenuWhere}>Recorded audio — level is set on the line.</span>
        )}
      </div>
    </ContextMenu>
  )
}

/** The roles a new track can take. */
const NEW_TRACK_ROLES = [
  { role: 'drums', label: 'Drums', preset: 'drum-kit' },
  { role: 'bass', label: 'Bass', preset: 'analog-bass' },
  { role: 'chords', label: 'Piano', preset: 'grand-piano' },
  { role: 'chords', label: 'Guitar', preset: 'acoustic-guitar' },
  { role: 'lead', label: 'Lead', preset: 'super-saw' },
  { role: 'pad', label: 'Strings', preset: 'strings' },
] as const

function AddTrackRow({ empty }: { empty: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false)

  return (
    <div className={styles.addRow}>
      {open ? (
        <div className={styles.addChoices}>
          {NEW_TRACK_ROLES.map(({ role, label, preset }) => (
            <button
              key={label}
              type="button"
              className={styles.addChoice}
              onClick={() => {
                void edits.addTrack(label, role, preset)
                setOpen(false)
              }}
            >
              <Icon name={preset} size={12} />
              {label}
            </button>
          ))}
          <button type="button" className={styles.addChoice} onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className={styles.addTrack} onClick={() => setOpen(true)}>
          {empty ? '+ Add your first instrument line' : '+ Add instrument line'}
        </button>
      )}
    </div>
  )
}

interface TrackRowProps {
  track: Track
  song: Song
  index: number
  pxPerBar: number
  perBar: number
  laneWidth: number
  rowHeight: number
  selectedClipId: string | null
  onSelectClip: (id: string) => void
  tool: ToolMode
  onClipContextMenu: (clip: MidiClip | AudioClip, event: React.MouseEvent) => void
  dragging: boolean
  dropTarget: boolean
  onStartReorder: () => void
  onContextMenu: (event: React.MouseEvent) => void
}

function TrackRow({
  track,
  song,
  index,
  pxPerBar,
  perBar,
  laneWidth,
  rowHeight,
  selectedClipId,
  onSelectClip,
  tool,
  onClipContextMenu,
  dragging,
  dropTarget,
  onStartReorder,
  onContextMenu,
}: TrackRowProps): React.JSX.Element {
  const color = trackColor(track.color)
  const preset = isMidiTrack(track) ? track.instrument.preset : 'recorded'
  const showControls = rowHeight >= CONTROLS_MIN_HEIGHT

  const clipProps = {
    pxPerBar,
    perBar,
    selectedClipId,
    onSelect: onSelectClip,
    color,
    tool,
    onClipContextMenu,
  }

  // The drop target for instruments dragged out of the browser.
  return (
    <div
      className={`${styles.track} ${dragging ? styles.dragging : ''} ${
        dropTarget ? styles.dropTarget : ''
      }`}
      style={{ height: rowHeight }}
      data-track-id={track.id}
    >
      <div className={styles.trackHead} onContextMenu={onContextMenu}>
        <div className={styles.trackColor} style={{ background: color }} />

        {/* Reordering is initiated from an explicit grip rather than the whole header:
            the header is covered in buttons, and a drag that starts anywhere would
            make every one of them feel unreliable to click. */}
        <button
          type="button"
          className={styles.grip}
          title={`Drag to reorder — ${track.name} is line ${index + 1}`}
          aria-label={`Reorder ${track.name}`}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.preventDefault()
            onStartReorder()
          }}
        >
          <span aria-hidden="true">⠿</span>
        </button>

        <div className={styles.trackMain}>
          <div className={styles.trackTop}>
            <Icon name={preset} color={color} className={styles.trackIcon} />
            <div className={styles.trackName} title={`${track.name} — ${preset}`}>
              {track.name}
              {!showControls && <span className={styles.trackPreset}>{preset}</span>}
            </div>

            <button
              type="button"
              className={`${styles.toggle} ${track.mute ? styles.mute : ''}`}
              title={`Mute ${track.name}`}
              onClick={() =>
                void edits.updateTrack({
                  trackId: track.id,
                  mute: !track.mute,
                  // Mute and solo are mutually exclusive, as on a real console.
                  ...(track.mute ? {} : { solo: false }),
                })
              }
            >
              M
            </button>
            <button
              type="button"
              className={`${styles.toggle} ${track.solo ? styles.solo : ''}`}
              title={`Solo ${track.name}`}
              onClick={() =>
                void edits.updateTrack({
                  trackId: track.id,
                  solo: !track.solo,
                  ...(track.solo ? {} : { mute: false }),
                })
              }
            >
              S
            </button>
            <button
              type="button"
              className={styles.toggle}
              title={`Delete ${track.name}`}
              onClick={() => {
                void confirmDialog({
                  title: `Delete "${track.name}"?`,
                  body: 'The instrument line and every track on it will be removed. Ctrl+Z brings it back.',
                  confirmLabel: 'Delete line',
                }).then((ok) => {
                  if (ok) void edits.removeTrack(track.id)
                })
              }}
            >
              ✕
            </button>
          </div>

          {showControls && <TrackControls track={track} />}
        </div>
      </div>

      <div
        className={`${styles.lane} ${track.mute ? styles.muted : ''}`}
        style={{ width: laneWidth }}
        data-lane=""
        onDoubleClick={(event) => {
          if (event.target !== event.currentTarget || !isMidiTrack(track)) return
          const bounds = event.currentTarget.getBoundingClientRect()
          const bar = Math.floor((event.clientX - bounds.left) / pxPerBar) + 1
          void edits.createClip(track.id, bar, 2)
        }}
      >
        {/* Branching on the track is what tells the compiler these are MIDI clips —
            narrowing after pulling them out of the union proves nothing about them. */}
        {isMidiTrack(track)
          ? track.clips.map((clip) => (
              <ClipBlock key={clip.id} {...clipProps} clip={clip} label={clipLabel(clip, song)} editable>
                <ClipNotes clip={clip} song={song} />
              </ClipBlock>
            ))
          : track.clips.map((clip) => (
              <ClipBlock
                key={clip.id}
                {...clipProps}
                clip={clip}
                label={clipLabel(clip, song)}
                editable={false}
              />
            ))}
      </div>
    </div>
  )
}

/** Faders run from silence to a little above unity, the usual console range. */
const MIN_DB = -60
const MAX_DB = 6

/**
 * Volume, pan and pitch, inline on the track header.
 *
 * These duplicate the mixer deliberately. Mixing while looking at the arrangement is
 * most of what balancing a song is, and making someone switch tabs to move a fader is
 * the kind of friction that stops them doing it at all.
 */
function TrackControls({ track }: { track: Track }): React.JSX.Element {
  // Throttled to the frame rate: every update clones and revalidates the whole song
  // document, and a mouse reports far faster than the screen redraws.
  const setVolume = useMemo(
    () => rafThrottle((db: number) => void edits.updateTrack({ trackId: track.id, volume: db })),
    [track.id],
  )
  const setPan = useMemo(
    () => rafThrottle((pan: number) => void edits.updateTrack({ trackId: track.id, pan })),
    [track.id],
  )

  const transpose = (semitones: number): void => {
    const next = Math.max(-48, Math.min(48, track.transpose + semitones))
    if (next !== track.transpose) void edits.updateTrack({ trackId: track.id, transpose: next })
  }

  return (
    <div className={styles.trackControls}>
      <Slider
        className={styles.volumeSlider}
        label={`Volume ${track.name}`}
        value={track.volume}
        min={MIN_DB}
        max={MAX_DB}
        step={1}
        format={(db) => `${db.toFixed(1)} dB`}
        onChange={setVolume}
      />
      <Slider
        className={styles.panSlider}
        label={`Pan ${track.name}`}
        value={track.pan}
        min={-1}
        max={1}
        step={0.05}
        centred
        format={(pan) =>
          pan === 0 ? 'Centre' : `${Math.round(Math.abs(pan) * 100)}% ${pan < 0 ? 'L' : 'R'}`
        }
        onChange={setPan}
        onReset={() => void edits.updateTrack({ trackId: track.id, pan: 0 })}
      />

      {/* Pitch is stepped rather than dragged: semitones are discrete, and a slider
          would invite dragging to values between them that do not exist. */}
      <div
        className={styles.pitch}
        title={`Pitch ${track.name} — semitones, applied to everything on the track`}
      >
        <button type="button" onClick={() => transpose(-1)} aria-label={`${track.name} down a semitone`}>
          −
        </button>
        <span className={track.transpose === 0 ? '' : styles.pitchActive}>
          {track.transpose > 0 ? `+${track.transpose}` : track.transpose}
        </span>
        <button type="button" onClick={() => transpose(1)} aria-label={`${track.name} up a semitone`}>
          +
        </button>
      </div>
    </div>
  )
}

interface SliderProps {
  className: string
  label: string
  value: number
  min: number
  max: number
  step: number
  /** Fill from the middle out rather than from the left — how a pan control reads. */
  centred?: boolean
  format: (value: number) => string
  onChange: (value: number) => void
  onReset?: () => void
}

/** A horizontal drag control. Pointer capture keeps a fast drag tracking after the
 *  pointer has left the element, which is otherwise a constant small annoyance. */
function Slider({
  className,
  label,
  value,
  min,
  max,
  step,
  centred = false,
  format,
  onChange,
  onReset,
}: SliderProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const ratio = (value - min) / (max - min)

  const applyFromPointer = (clientX: number): void => {
    const element = ref.current
    if (!element) return
    const bounds = element.getBoundingClientRect()
    const next = min + Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width)) * (max - min)
    onChange(Math.round(next / step) * step)
  }

  return (
    <div
      ref={ref}
      className={`${styles.slider} ${className}`}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={format(value)}
      title={`${label} — ${format(value)}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        applyFromPointer(event.clientX)
        // Capture keeps a fast drag tracking after the pointer leaves the control.
        // Guarded and applied second: a synthetic pointer has no real pointer to
        // capture and throws, which would otherwise swallow the click entirely.
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Not capturable — the control still works, it just stops tracking if the
          // pointer leaves it.
        }
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          applyFromPointer(event.clientX)
        }
      }}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight') onChange(Math.min(max, value + step))
        if (event.key === 'ArrowLeft') onChange(Math.max(min, value - step))
      }}
    >
      <div
        className={styles.sliderFill}
        style={
          centred
            ? { left: `${Math.min(ratio, 0.5) * 100}%`, width: `${Math.abs(ratio - 0.5) * 100}%` }
            : { left: 0, width: `${ratio * 100}%` }
        }
      />
      <span className={styles.sliderLabel}>{format(value)}</span>
    </div>
  )
}

interface ClipBlockProps {
  clip: MidiClip | AudioClip
  color: string
  pxPerBar: number
  perBar: number
  label: string
  selectedClipId: string | null
  onSelect: (id: string) => void
  editable: boolean
  tool: ToolMode
  onClipContextMenu: (clip: MidiClip | AudioClip, event: React.MouseEvent) => void
  children?: React.ReactNode
}

/**
 * A clip on the timeline.
 *
 * Dragging moves it, dragging the right edge resizes it, both snapped to the bar. The
 * position is previewed locally and committed once on release, so a drag is one undo
 * step rather than dozens, and the pointer never waits on a round trip.
 */
function ClipBlock({
  clip,
  color,
  pxPerBar,
  perBar,
  label,
  selectedClipId,
  onSelect,
  editable,
  tool,
  onClipContextMenu,
  children,
}: ClipBlockProps): React.JSX.Element {
  const [preview, setPreview] = useState<{ start: number; length: number } | null>(null)
  const drag = useRef<{ kind: 'move' | 'resize'; grabTicks: number } | null>(null)

  useEffect(() => {
    if (!editable) return undefined

    function move(event: PointerEvent): void {
      const current = drag.current
      if (!current) return

      const lane = (event.target as HTMLElement | null)?.closest('[data-lane]')
        ?? document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-lane]')
      const bounds = lane?.getBoundingClientRect()
      if (!bounds) return

      const atTicks = ((event.clientX - bounds.left) / pxPerBar) * perBar

      setPreview(
        current.kind === 'move'
          ? {
              start: Math.max(0, Math.round((atTicks - current.grabTicks) / perBar) * perBar),
              length: clip.lengthTicks,
            }
          : {
              start: clip.startTick,
              length: Math.max(perBar, Math.round((atTicks - clip.startTick) / perBar) * perBar),
            },
      )
    }

    function up(): void {
      const current = drag.current
      if (!current) return
      drag.current = null

      setPreview((pending) => {
        if (pending) {
          if (current.kind === 'move' && pending.start !== clip.startTick) {
            void edits.moveClip(clip.id, Math.round(pending.start / perBar) + 1)
          } else if (current.kind === 'resize' && pending.length !== clip.lengthTicks) {
            void edits.resizeClip(clip.id, pending.length / perBar)
          }
        }
        return null
      })
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [editable, clip.id, clip.startTick, clip.lengthTicks, pxPerBar, perBar])

  const start = preview?.start ?? clip.startTick
  const length = preview?.length ?? clip.lengthTicks

  return (
    <button
      type="button"
      className={`${styles.clip} ${selectedClipId === clip.id ? styles.selected : ''} ${
        editable ? styles.draggable : ''
      }`}
      style={{
        ['--clip-color' as string]: color,
        left: (start / perBar) * pxPerBar,
        width: (length / perBar) * pxPerBar,
      }}
      onClick={() => {
        if (tool === 'delete' && editable) {
          void edits.deleteClip(clip.id)
          return
        }
        onSelect(clip.id)
      }}
      onContextMenu={(event) => onClipContextMenu(clip, event)}
      onPointerDown={(event) => {
        // Dragging while the delete tool is armed would move the thing you are about
        // to remove, which reads as the click having missed.
        if (!editable || event.button !== 0 || tool === 'delete') return
        onSelect(clip.id)

        const bounds = event.currentTarget.getBoundingClientRect()
        const handle = Math.max(6, bounds.width * 0.15)
        const grabTicks = ((event.clientX - bounds.left) / pxPerBar) * perBar

        drag.current =
          event.clientX > bounds.right - handle
            ? { kind: 'resize', grabTicks }
            : { kind: 'move', grabTicks }
      }}
    >
      <span className={styles.clipTitle}>{label}</span>
      {children}
      {editable && <span className={styles.resizeHandle} />}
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
