import { isMidiTrack, resolveClipNotes, songLengthBars } from './factory'
import type { Song, Track } from './schema'
import { formatPosition, midiToPitch, pitchClassName, ticksPerBar, ticksToBar } from './time'

/**
 * Render a song as text for a language model to read.
 *
 * Not JSON. A model reads this more reliably than a nested object, and it is far
 * smaller — the outline of an eight-bar song is a few hundred tokens against several
 * thousand for the raw document. Ids are included because every editing tool needs
 * them.
 *
 * `outline` omits note data entirely. That is the default for a reason: notes dominate
 * a song document, and an assistant asking "what's in this project?" almost never needs
 * them.
 */
export function describeSong(
  song: Song,
  detail: 'outline' | 'full' = 'outline',
  trackIds?: readonly string[],
): string {
  const lines: string[] = []
  const bar = (ticks: number): number => Math.round(ticksToBar(ticks, song.timeSignature))
  const bars = (ticks: number): number => ticks / ticksPerBar(song.timeSignature)

  lines.push(
    `${song.title} — ${song.tempo} BPM, ${song.timeSignature[0]}/${song.timeSignature[1]}, ` +
      `${pitchClassName(song.key.root)} ${song.key.scale}, ${songLengthBars(song)} bars`,
  )

  if (song.sections.length > 0) {
    lines.push('', 'Sections')
    for (const section of song.sections) {
      const start = bar(section.startTick)
      lines.push(`  ${section.name}  bars ${start}-${start + bars(section.lengthTicks) - 1}`)
    }
  }

  const tracks = trackIds ? song.tracks.filter((track) => trackIds.includes(track.id)) : song.tracks

  if (song.patterns.length > 0) {
    lines.push('', 'Patterns')
    for (const pattern of song.patterns) {
      lines.push(
        `  ${pattern.id}  ${pattern.name}  ${bars(pattern.lengthTicks)} bars, ${pattern.notes.length} notes`,
      )
      if (detail === 'full') {
        for (const note of pattern.notes) {
          lines.push(
            `      ${formatPosition(note.start, song.timeSignature)}  ${midiToPitch(note.pitch)}  ` +
              `${note.duration}t  v${note.velocity.toFixed(2)}`,
          )
        }
      }
    }
  }

  lines.push('', 'Tracks')
  if (tracks.length === 0) {
    lines.push('  (none)')
  }

  for (const track of tracks) {
    lines.push(`  ${track.id}  ${track.name}  ${describeTrack(track)}`)

    if (track.clips.length === 0) {
      lines.push('      (empty)')
      continue
    }

    const clipLine = (clip: Track['clips'][number]): string => {
      const start = bar(clip.startTick)
      const length = bars(clip.lengthTicks)
      const source =
        'patternId' in clip && clip.patternId
          ? (song.patterns.find((pattern) => pattern.id === clip.patternId)?.name ?? clip.patternId)
          : 'assetId' in clip
            ? (song.assets.find((asset) => asset.id === clip.assetId)?.name ?? 'audio')
            : 'inline notes'

      const transposed =
        clip.transpose !== 0 ? `, transposed ${clip.transpose > 0 ? '+' : ''}${clip.transpose}` : ''

      return `      bar ${start} (${length} bars) ${source}${transposed}  [${clip.id}]`
    }

    // Branching on the track is what tells the compiler these are MIDI clips —
    // narrowing after pulling them out of the union proves nothing about them.
    if (isMidiTrack(track)) {
      for (const clip of track.clips) {
        lines.push(clipLine(clip))

        // Only clips carrying their own notes are expanded; a clip referencing a
        // pattern would just repeat what the Patterns section already listed.
        if (detail === 'full' && clip.notes) {
          for (const note of resolveClipNotes(clip, song.patterns)) {
            lines.push(
              `          ${formatPosition(note.start, song.timeSignature)}  ${midiToPitch(note.pitch)}  ` +
                `${note.duration}t  v${note.velocity.toFixed(2)}`,
            )
          }
        }
      }
    } else {
      for (const clip of track.clips) lines.push(clipLine(clip))
    }
  }

  return lines.join('\n')
}

function describeTrack(track: Track): string {
  const common = `${track.volume.toFixed(1)} dB · pan ${track.pan.toFixed(2)}`
  const flags = [track.mute ? 'muted' : null, track.solo ? 'solo' : null].filter(Boolean).join(' · ')
  const suffix = flags ? ` · ${flags}` : ''

  return isMidiTrack(track)
    ? `${track.role} · ${track.instrument.preset} · ${common}${suffix}`
    : `audio · ${common}${suffix}`
}
