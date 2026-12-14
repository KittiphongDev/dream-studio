import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMidiTrack, createSong } from '../shared/song'
import { demoSong } from '../shared/song/demo'
import { createWebApi } from './api'

const SONG_KEY = 'dreamstudio.web.song'

/** A plain in-memory stand-in for the browser's localStorage. */
function fakeStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  }
}

describe('web demo start', () => {
  beforeEach(() => vi.stubGlobal('localStorage', fakeStorage()))
  afterEach(() => vi.unstubAllGlobals())

  it('opens on the demo without its bass line on a first visit', async () => {
    const { api } = createWebApi()
    const names = (await api.song.get()).song.tracks.map((track) => track.name)
    expect(names).toEqual(['Drums', 'Rhodes', 'Pad'])
  })

  it('swaps an untouched full demo left by an older version for the one without bass', async () => {
    localStorage.setItem(SONG_KEY, JSON.stringify(demoSong()))
    const { api } = createWebApi()
    const names = (await api.song.get()).song.tracks.map((track) => track.name)
    expect(names).toEqual(['Drums', 'Rhodes', 'Pad'])
  })

  it('keeps the visitor’s own autosaved work', async () => {
    const own = createSong({ title: 'Mine', tracks: [createMidiTrack({ name: 'Keys', role: 'chords' })] })
    localStorage.setItem(SONG_KEY, JSON.stringify(own))
    const { api } = createWebApi()
    const { song } = await api.song.get()
    expect(song.title).toBe('Mine')
    expect(song.tracks).toHaveLength(1)
  })
})
