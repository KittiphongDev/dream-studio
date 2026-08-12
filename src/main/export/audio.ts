import { execFile } from 'node:child_process'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/**
 * Writing a bounce to disk.
 *
 * The renderer produces WAV, which needs no encoder. Everything else goes through
 * FFmpeg, bundled so the user never installs anything — but resolved carefully,
 * because a packaged app keeps its binaries outside the asar archive.
 */

export const AUDIO_FILTERS = [
  { name: 'WAV', extensions: ['wav'] },
  { name: 'MP3', extensions: ['mp3'] },
  { name: 'FLAC', extensions: ['flac'] },
  { name: 'Ogg Vorbis', extensions: ['ogg'] },
  { name: 'AAC', extensions: ['m4a'] },
]

/**
 * Path to the bundled FFmpeg.
 *
 * `ffmpeg-static` resolves to a path inside `app.asar` once packaged, and nothing can
 * execute a file inside an archive — the build config unpacks it, so the path has to
 * be rewritten to match. Getting this wrong is the classic way FFmpeg works perfectly
 * in development and fails only for shipped users.
 */
function ffmpegPath(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const resolved = require('ffmpeg-static') as string | null
    if (!resolved) return null
    return resolved.replace('app.asar', 'app.asar.unpacked')
  } catch {
    return null
  }
}

export function canConvertAudio(): boolean {
  return ffmpegPath() !== null
}

export async function writeAudio(
  path: string,
  wav: Uint8Array,
): Promise<{ ok: boolean; error?: string }> {
  const isWav = path.toLowerCase().endsWith('.wav')

  if (isWav) {
    try {
      await writeFile(path, wav)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  const ffmpeg = ffmpegPath()
  if (!ffmpeg) {
    return {
      ok: false,
      error: 'Only WAV export is available — the bundled converter could not be found.',
    }
  }

  // FFmpeg reads from a file rather than a pipe here: piping raw WAV through stdin
  // needs the exact input format declared up front, and a temp file avoids a whole
  // class of format-negotiation failures for a file that lives for a second.
  const temp = join(tmpdir(), `dreamstudio-${Date.now()}.wav`)

  try {
    await writeFile(temp, wav)
    await run(ffmpeg, ['-y', '-i', temp, ...encoderArgs(path), path])
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      error: `Could not convert to ${extensionOf(path)}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    }
  } finally {
    await rm(temp, { force: true })
  }
}

function extensionOf(path: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(path)
  return match ? match[1].toLowerCase() : ''
}

/** Quality settings a musician would consider acceptable for a master, not defaults. */
function encoderArgs(path: string): string[] {
  switch (extensionOf(path)) {
    case 'mp3':
      // V0 variable bitrate: transparent for most material, smaller than 320 CBR.
      return ['-codec:a', 'libmp3lame', '-q:a', '0']
    case 'flac':
      return ['-codec:a', 'flac', '-compression_level', '5']
    case 'ogg':
      return ['-codec:a', 'libvorbis', '-q:a', '7']
    case 'm4a':
      return ['-codec:a', 'aac', '-b:a', '256k']
    default:
      return []
  }
}
