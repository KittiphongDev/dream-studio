import { app, type BrowserWindow } from 'electron'

/**
 * Boot smoke test.
 *
 * Launches the real app, waits for the renderer to mount and complete its first IPC
 * round trip, prints what the window actually displays, and exits. That covers the
 * whole path — store, IPC bridge, React — in a terminal, where nobody is looking at
 * a window. Enabled with DREAMSTUDIO_SMOKE=1 so it can never fire in normal use.
 */
export async function runSmokeTest(window: BrowserWindow): Promise<void> {
  const { webContents } = window

  if (webContents.isLoading()) {
    await new Promise<void>((resolve) => webContents.once('did-finish-load', () => resolve()))
  }

  // React needs a frame to mount and the initial song fetch has to come back.
  await new Promise((resolve) => setTimeout(resolve, 1500))

  const text: unknown = await webContents.executeJavaScript('document.body.innerText')
  const rendered = typeof text === 'string' ? text.trim() : ''

  console.log('--- renderer output ---')
  console.log(rendered || '(empty)')
  console.log('--- end renderer output ---')

  // A window still showing the loading state means IPC never delivered.
  const booted = rendered.length > 0 && !rendered.startsWith('Loading song')

  const interactions = await runInteractionChecks(webContents)
  console.log('--- interaction checks ---')
  for (const check of interactions) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name} — ${check.detail}`)
  }
  console.log('--- end interaction checks ---')

  const ok = booted && interactions.every((check) => check.ok)
  console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL')
  app.exit(ok ? 0 : 1)
}

interface Check {
  name: string
  ok: boolean
  detail: string
}

/**
 * Click things and assert something changed.
 *
 * Rendering correctly and *working* are different claims, and only the second one is
 * what a user cares about. These drive the real DOM, so a control wired to nothing
 * fails here rather than looking fine in a screenshot.
 *
 * Class names are matched by substring because CSS Modules hashes them.
 */
async function runInteractionChecks(
  webContents: Electron.WebContents,
): Promise<Check[]> {
  const script = `(async () => {
    const checks = []
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const pick = (sel) => document.querySelector(sel)

    // Selecting a clip should populate the piano roll.
    const clip = pick('button[class*="clip"]')
    if (!clip) {
      checks.push({ name: 'select clip', ok: false, detail: 'no clip found in the arrangement' })
    } else {
      // Scoped by an explicit hook: the arrangement draws its own mini-notes, and
      // matching hashed class names catches those too — passing even when the roll
      // is empty.
      const rollNotes = () => document.querySelectorAll('[data-piano-roll] [class*="note"]').length
      const before = rollNotes()
      clip.click()
      await sleep(150)
      const after = rollNotes()
      checks.push({
        name: 'select clip',
        ok: before === 0 && after > 0,
        detail: 'piano roll notes ' + before + ' -> ' + after,
      })
    }

    // Mute must round-trip through the main process and come back on the document.
    const mute = [...document.querySelectorAll('button')].find((b) => (b.title || '').startsWith('Mute'))
    if (!mute) {
      checks.push({ name: 'mute track', ok: false, detail: 'no mute button found' })
    } else {
      const before = mute.className
      mute.click()
      await sleep(250)
      const after = ([...document.querySelectorAll('button')].find((b) => (b.title || '').startsWith('Mute')) || {}).className
      checks.push({
        name: 'mute track',
        ok: before !== after,
        detail: before !== after ? 'document updated and re-rendered' : 'class unchanged — mutation never arrived',
      })
    }

    // Writing a note by clicking the grid — the thing that makes this a music tool
    // rather than a viewer.
    const grid = pick('[data-piano-roll]')
    if (!grid) {
      checks.push({ name: 'draw note', ok: false, detail: 'piano roll grid not found' })
    } else {
      const countNotes = () => document.querySelectorAll('[data-piano-roll] [class*="note"]').length
      const before = countNotes()
      const box = grid.getBoundingClientRect()

      // A real pointer sequence, not a synthetic click: the handler reads clientX/Y.
      const opts = { bubbles: true, clientX: box.left + box.width * 0.5, clientY: box.top + 30, button: 0 }
      grid.dispatchEvent(new PointerEvent('pointerdown', opts))
      await sleep(300)

      const after = countNotes()
      checks.push({
        name: 'draw note',
        ok: after === before + 1,
        detail: 'notes ' + before + ' -> ' + after,
      })
    }

    // Adding a track from the UI.
    const addTrack = [...document.querySelectorAll('button')]
      .find((b) => (b.textContent || '').startsWith('+ Add') && b.textContent.includes('instrument line'))
    if (!addTrack) {
      checks.push({ name: 'add track', ok: false, detail: 'no add-instrument-line button' })
    } else {
      const before = document.querySelectorAll('[class*="trackHead"]').length
      addTrack.click()
      await sleep(80)
      const bass = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Bass')
      if (!bass) {
        checks.push({ name: 'add track', ok: false, detail: 'role choices did not appear' })
      } else {
        bass.click()
        await sleep(300)
        const after = document.querySelectorAll('[class*="trackHead"]').length
        checks.push({
          name: 'add track',
          ok: after === before + 1,
          detail: 'tracks ' + before + ' -> ' + after,
        })
      }
    }

    // The timeline must be wider than its viewport, or long songs are unreachable.
    const scroller = document.querySelector('[class*="scroll"]')
    if (!scroller) {
      checks.push({ name: 'scrollable timeline', ok: false, detail: 'no scroll container' })
    } else {
      const h = scroller.scrollWidth > scroller.clientWidth
      const v = scroller.scrollHeight >= scroller.clientHeight
      checks.push({
        name: 'scrollable timeline',
        ok: h && v,
        detail: 'width ' + scroller.scrollWidth + ' > ' + scroller.clientWidth + (h ? ' ✓' : ' ✗'),
      })
    }

    // Switching instrument from the Instrument tab.
    const instrumentTab = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Instrument')
    if (!instrumentTab) {
      checks.push({ name: 'instrument editor', ok: false, detail: 'no Instrument tab' })
    } else {
      instrumentTab.click()
      await sleep(150)
      const presets = document.querySelectorAll('[class*="preset"]').length
      const sliders = document.querySelectorAll('input[type="range"]').length
      checks.push({
        name: 'instrument editor',
        ok: presets >= 15 && sliders > 0,
        detail: presets + ' presets, ' + sliders + ' parameter sliders',
      })
    }

    // The instrument browser must add a track when clicked — it was inert before.
    const browserItem = document.querySelector('[class*="itemName"]')?.closest('button')
    if (!browserItem) {
      checks.push({ name: 'browser click', ok: false, detail: 'no browser instrument found' })
    } else {
      const before = document.querySelectorAll('[data-track-id]').length
      browserItem.click()
      await sleep(300)
      const after = document.querySelectorAll('[data-track-id]').length
      checks.push({
        name: 'browser click',
        ok: after === before + 1,
        detail: 'tracks ' + before + ' -> ' + after,
      })
    }

    // Right-clicking a track header must open a menu with the copy/paste options.
    const head = document.querySelector('[class*="trackHead"]')
    if (!head) {
      checks.push({ name: 'line context menu', ok: false, detail: 'no track header' })
    } else {
      head.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 }))
      await sleep(150)
      const menu = document.querySelector('[role="menu"]')
      const labels = menu ? [...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent) : []
      checks.push({
        name: 'line context menu',
        ok: labels.includes('Copy') && labels.includes('Paste') && labels.includes('Cut'),
        detail: labels.length + ' items: ' + labels.slice(0, 5).join(', '),
      })
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await sleep(100)
    }

    // Right-clicking a clip must offer a menu. It used to delete the clip outright,
    // which is a destructive action on the least deliberate gesture in the app.
    const clipForMenu = pick('button[class*="clip"]')
    if (!clipForMenu) {
      checks.push({ name: 'track context menu', ok: false, detail: 'no clip to right-click' })
    } else {
      const clipsBefore = document.querySelectorAll('button[class*="clip"]').length
      clipForMenu.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))
      await sleep(150)

      const menu = document.querySelector('[role="menu"]')
      const labels = menu ? [...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent) : []
      const survived = document.querySelectorAll('button[class*="clip"]').length === clipsBefore
      const hasLevel = !!menu?.querySelector('[aria-label="Track level"]')

      checks.push({
        name: 'track context menu',
        ok: survived && labels.includes('Duplicate') && hasLevel,
        detail: survived
          ? labels.length + ' items + level slider: ' + (hasLevel ? 'yes' : 'MISSING')
          : 'right-click deleted the clip instead of opening a menu',
      })

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await sleep(100)
    }

    // Per-track level must reach the document, not just move on screen. The slider
    // renders from the clip's stored value, so a changed aria-valuenow after the menu
    // is reopened proves the whole round trip.
    const clipForLevel = pick('button[class*="clip"]')
    if (!clipForLevel) {
      checks.push({ name: 'per-track level', ok: false, detail: 'no clip to open' })
    } else {
      const openMenu = async () => {
        clipForLevel.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))
        await sleep(150)
        return document.querySelector('[aria-label="Track level"]')
      }

      const slider = await openMenu()
      if (!slider) {
        checks.push({ name: 'per-track level', ok: false, detail: 'no level slider in the menu' })
      } else {
        const before = Number(slider.getAttribute('aria-valuenow'))
        const box = slider.getBoundingClientRect()
        slider.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, button: 0, pointerId: 3,
          clientX: box.left + box.width * 0.25, clientY: box.top + box.height / 2,
        }))
        slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3 }))
        await sleep(400)

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await sleep(100)
        const reopened = await openMenu()
        const after = reopened ? Number(reopened.getAttribute('aria-valuenow')) : before

        checks.push({
          name: 'per-track level',
          ok: after !== before,
          detail: 'clip level ' + before + ' -> ' + after,
        })
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await sleep(100)
      }
    }

    // Tool modes replaced right-click-to-delete, so both buttons must exist. The key
    // hint is a child span, so the label is matched as a prefix of the whole text.
    const toolButtons = [...document.querySelectorAll('[aria-label="Tool"] button')]
      .map((b) => (b.textContent || '').trim())
    checks.push({
      name: 'tool modes',
      ok: toolButtons.some((t) => t.startsWith('Select')) && toolButtons.some((t) => t.startsWith('Delete')),
      detail: 'tools: ' + toolButtons.join(', '),
    })

    // Transport must be able to jump to both ends of the song.
    const goStart = [...document.querySelectorAll('button')].find((b) => b.title === 'Go to start')
    const goEnd = [...document.querySelectorAll('button')].find((b) => b.title === 'Go to end')
    checks.push({
      name: 'go to start / end',
      ok: !!goStart && !!goEnd,
      detail: (goStart ? 'start ✓ ' : 'start ✗ ') + (goEnd ? 'end ✓' : 'end ✗'),
    })

    // Track headers must carry their own volume control — asking someone to change
    // tabs to move a fader is the friction that stops them mixing at all.
    const sliders = document.querySelectorAll('[class*="trackHead"] [role="slider"]').length
    checks.push({
      name: 'inline track controls',
      ok: sliders >= 2,
      detail: sliders + ' sliders on the track headers',
    })

    // Reordering by dragging the grip. Driven as a real pointer sequence, because the
    // handler hit-tests the row under the cursor rather than reading a drag payload.
    const grips = document.querySelectorAll('[class*="grip"]')
    const rows = [...document.querySelectorAll('[data-track-id]')]
    if (grips.length < 2 || rows.length < 2) {
      checks.push({ name: 'reorder tracks', ok: false, detail: 'need two tracks with grips' })
    } else {
      const firstId = rows[0].getAttribute('data-track-id')
      const target = rows[1].getBoundingClientRect()

      grips[0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      await sleep(50)
      window.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true,
        clientX: target.left + 20,
        clientY: target.top + target.height / 2,
      }))
      await sleep(50)
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      await sleep(300)

      const after = [...document.querySelectorAll('[data-track-id]')]
        .map((row) => row.getAttribute('data-track-id'))
      checks.push({
        name: 'reorder tracks',
        ok: after[0] !== firstId && after[1] === firstId,
        detail: 'first track moved to position ' + (after.indexOf(firstId) + 1),
      })
    }

    // The check this whole exercise exists for.
    //
    // Dragging a fader used to dispose and rebuild every Tone.Part in the song and
    // regenerate every reverb impulse response, on every pointer move — which is why
    // the sound cut out on anything with a few tracks. Volume, pan and pitch change
    // nothing about the graph or the notes, so all three counters must stay put.
    // The engine is built lazily on first play, so start the transport to get one.
    const transportBtn = () => [...document.querySelectorAll('button')].find((b) => /^(Play|Pause)/.test(b.title || ''))
    const play = transportBtn()
    if (play) {
      play.click()
      for (let i = 0; i < 30 && !window.__dreamstudioEngine; i += 1) await sleep(100)
    }

    const engine = window.__dreamstudioEngine
    const fader = document.querySelector('[class*="trackHead"] [role="slider"]')
    if (!engine || !fader) {
      checks.push({
        name: 'edits keep the audio graph',
        ok: false,
        detail: !engine ? 'audio engine never started' : 'no track fader found',
      })
    } else {
      // Building the graph for the first time legitimately rebuilds everything, and it
      // happens asynchronously inside play. Wait for the counters to stop moving before
      // taking the baseline, or the initial build is charged to the drag.
      let settled = JSON.stringify(engine.stats)
      for (let i = 0; i < 40; i += 1) {
        await sleep(150)
        const now = JSON.stringify(engine.stats)
        if (now === settled) break
        settled = now
      }

      // Control measurement, before anything else touches the app: does the untouched
      // demo song actually sound? Everything downstream is uninterpretable without it.
      const toStartCtl = [...document.querySelectorAll('button')].find((b) => b.title === 'Go to start')
      if (toStartCtl) toStartCtl.click()
      await sleep(150)
      const ctlBefore = engine.stats.notesTriggered
      // The play button toggles, and the engine was started earlier to exist at all —
      // so clicking blindly here pauses instead of playing and measures silence.
      if (!engine.isPlaying) play.click()
      await sleep(2000)
      if (engine.isPlaying) play.click()
      await sleep(150)
      checks.push({
        name: 'demo song sounds',
        ok: engine.stats.notesTriggered - ctlBefore > 0,
        detail: (engine.stats.notesTriggered - ctlBefore) + ' notes fired in 2s of the demo',
      })

      const before = { ...engine.stats }
      const volumeBefore = fader.getAttribute('aria-valuenow')
      const box = fader.getBoundingClientRect()

      fader.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, button: 0, pointerId: 1,
        clientX: box.left + box.width * 0.8, clientY: box.top + box.height / 2,
      }))
      for (let i = 0; i < 20; i += 1) {
        fader.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, pointerId: 1,
          clientX: box.left + box.width * (0.8 - i * 0.02), clientY: box.top + box.height / 2,
        }))
      }
      fader.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }))
      await sleep(600)

      const after = engine.stats
      const rebuilds =
        after.voiceRebuilds - before.voiceRebuilds +
        (after.effectRebuilds - before.effectRebuilds) +
        (after.reschedules - before.reschedules)

      // Both halves matter. Zero rebuilds is only meaningful if the drag actually did
      // something — a fader wired to nothing would otherwise score a perfect pass.
      const volumeAfter = document
        .querySelector('[class*="trackHead"] [role="slider"]')
        ?.getAttribute('aria-valuenow')
      const changed = volumeAfter !== volumeBefore

      checks.push({
        name: 'edits keep the audio graph',
        ok: rebuilds === 0 && changed,
        // One applied change is enough to catch the regression: the old code rebuilt
        // every Part on *every* commit, so a single one would show up here.
        detail: !changed
          ? 'the fader did not move — check is vacuous'
          : rebuilds === 0
            ? 'fader drag ' + volumeBefore + ' -> ' + volumeAfter + ' dB, 0 rebuilds'
            : rebuilds + ' rebuilds during a fader drag — the graph is being torn down',
      })
    }

    // Leave the transport stopped so the checks after this one aren't racing audio.
    if (play) play.click()
    await sleep(100)

    // ---------------------------------------------------------------------
    // Playback under load.
    //
    // The reported failure is that a song with several instruments playing at once
    // "breaks up". Tone schedules notes ahead on the MAIN thread, so anything that
    // janks that thread past the lookahead window means the notes inside it never
    // sound at all. This builds a deliberately heavy arrangement, plays it, and
    // compares the notes that actually fired against the notes the document says
    // should have. A shortfall here IS the bug, measured rather than listened for.
    // ---------------------------------------------------------------------
    if (engine) {
      const tool = (name, input) => window.dreamstudio.song.runTool(name, input)
      const idOf = (text, prefix) => (text.match(new RegExp(prefix + '_[a-z0-9]{8}')) || [])[0]

      await tool('new_song', {
        title: 'Stress', tempo: 120, key: { root: 'C', scale: 'major' }, timeSignature: [4, 4],
      })
      await sleep(500)

      // Baseline: an empty song. Nothing to render, nothing to synthesise. If the
      // clock already lags here the cost is fixed app overhead; if it only lags once
      // the song is loaded, the cost is the song. Bisecting beats theorising.
      const measureDrift = async (seconds) => {
        const toZero = [...document.querySelectorAll('button')].find((b) => b.title === 'Go to start')
        toZero.click()
        await sleep(150)
        // The button toggles, so both edges have to be state-aware or a measurement
        // ends up timing a paused transport.
        const t0 = performance.now()
        if (!engine.isPlaying) transportBtn().click()
        await sleep(seconds * 1000)
        const ticks = engine.positionTicks
        const elapsed = (performance.now() - t0) / 1000
        if (engine.isPlaying) transportBtn().click()
        await sleep(150)
        // 120 BPM, PPQ 480 -> 960 ticks per second of real time.
        return ticks / (elapsed * 960)
      }
      const emptyDrift = await measureDrift(3)

      // Six lines, the same shape as a real arrangement, all sounding together.
      const presets = ['drum-kit', 'analog-bass', 'rhodes', 'electric-guitar', 'strings', 'fm-bell']
      const roles = ['drums', 'bass', 'chords', 'chords', 'pad', 'lead']
      const lines = []
      for (let i = 0; i < presets.length; i += 1) {
        const res = await tool('add_track', {
          name: 'L' + i, role: roles[i], preset: presets[i], volume: -14,
        })
        lines.push(idOf(res.text, 'trk'))
      }

      // A dense eighth-note pattern per line, then placed across 32 bars.
      const chords = idOf((await tool('chord_progression', {
        degrees: ['I7', 'V7', 'vi7', 'IV7'], octave: 3, name: 'S',
      })).text, 'pat')
      const beat = idOf((await tool('drum_pattern', {
        style: 'four-on-the-floor', bars: 2, intensity: 0.9, name: 'B',
      })).text, 'pat')

      for (let i = 0; i < lines.length; i += 1) {
        const pattern = i === 0 ? beat : chords
        const bars = i === 0 ? 2 : 4
        await tool('place_clip', { trackId: lines[i], patternId: pattern, startBar: 1, repeat: 32 / bars })
      }
      // Effects, because reverbs are part of the load that was reported as a problem.
      for (const line of lines.slice(2)) {
        await tool('set_track_effects', { trackId: line, effects: [
          { type: 'reverb', wet: 0.35, decay: 3, preDelay: 0.02 },
        ] })
      }
      await sleep(1200)

      // How many notes live in the first N bars — what a perfect run would fire.
      const song = (await window.dreamstudio.song.get()).song
      const PPQ_ = 480, BAR = PPQ_ * 4
      const WINDOW_BARS = 8
      // Counted against the ticks the transport ACTUALLY traversed, not against the
      // ticks that should fit in the wall-clock window. Those are different questions:
      // "did every note in the span that played get sounded" is the dropout bug, and
      // "did the span keep up with real time" is clock drift. Conflating them made a
      // slow-but-complete run look like a 24% dropout.
      const notesBefore = (upToTick) => {
        let total = 0
        for (const track of song.tracks) {
          for (const clip of track.clips) {
            const src = clip.notes
              || (song.patterns.find((p) => p.id === clip.patternId) || {}).notes
              || []
            for (const note of src) {
              const at = clip.startTick + note.start
              if (note.start < clip.lengthTicks && at < upToTick) total += 1
            }
          }
        }
        return total
      }
      const expected = notesBefore(WINDOW_BARS * BAR)

      // Play the window, watching for main-thread stalls while it runs.
      const seconds = (WINDOW_BARS * 4 * 60) / 120
      const before = engine.stats.notesTriggered
      let worstGap = 0
      let last = performance.now()
      const watch = setInterval(() => {
        const now = performance.now()
        worstGap = Math.max(worstGap, now - last)
        last = now
      }, 16)

      // Rewind first — earlier checks left the playhead parked somewhere past the
      // window being measured, which would report a silent run that never happened.
      const toStart = [...document.querySelectorAll('button')].find((b) => b.title === 'Go to start')
      toStart.click()
      await sleep(200)

      const diag = []
      const summary = engine.debugSummary()
      for (const key of Object.keys(summary)) diag.push(key + '=' + summary[key])
      diag.push('pos0=' + engine.positionTicks)

      // Can this renderer run a blob-URL Web Worker at all? That is what Tone drives
      // its scheduler from, and it is the one piece of machinery that would explain a
      // moving playhead with no dispatch.
      let workerOk = 'untested'
      try {
        const src = 'self.onmessage=function(){self.postMessage(1)}'
        const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))
        const w = new Worker(url)
        workerOk = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve('no-reply'), 1500)
          w.onmessage = () => { clearTimeout(timer); resolve('yes') }
          w.onerror = (e) => {
            clearTimeout(timer)
            // ErrorEvent from a failed worker often has an empty message; the other
            // fields are what actually say why.
            resolve('error{msg=' + (e.message || '-')
              + ',file=' + (e.filename || '-')
              + ',line=' + (e.lineno === undefined ? '-' : e.lineno)
              + ',type=' + (e.type || '-') + '}')
          }
          w.postMessage(0)
        })
        w.terminate()
      } catch (e) {
        workerOk = 'throw:' + e.name + ':' + e.message
      }
      // Same DOM, same audio graph, no scheduled notes. Splits "drawing the
      // arrangement is expensive" from "playing it is expensive".
      engine.debugSilenceParts()
      const silentDrift = await measureDrift(3)
      engine.debugRestoreParts()
      await sleep(400)

      diag.push('emptySongClock=' + Math.round(emptyDrift * 100) + '%')
      diag.push('loadedButSilentClock=' + Math.round(silentDrift * 100) + '%')
      diag.push('origin=' + location.origin)
      diag.push('secureContext=' + window.isSecureContext)
      diag.push('crossOriginIsolated=' + window.crossOriginIsolated)

      engine.debugStartProbe()

      const playBtn = transportBtn()
      if (!engine.isPlaying) playBtn.click()
      await sleep(400)
      diag.push('playing=' + engine.isPlaying)
      diag.push('posMid=' + engine.positionTicks)

      await sleep(seconds * 1000 + 500)
      // Read at the end: the probe's four events sit at ticks 0/480/960/1440, so
      // sampling it early only proves the first one hadn't come round yet.
      diag.push('worker=' + workerOk)
      diag.push('probePart=' + engine.debugProbe.fired + '/4')
      diag.push('probeRaw=' + engine.debugProbe.raw + '/4')
      // Both sampled in the same breath, while still playing. Reading the position
      // after pausing counts notes that were never due and understates the result.
      const fired = engine.stats.notesTriggered - before
      const traversed = engine.positionTicks

      diag.push('posEnd=' + traversed)
      const after = engine.debugSummary()
      diag.push('loopEndNow=' + after.loopEnd)
      diag.push('stateNow=' + after.transportState)
      if (engine.isPlaying) transportBtn().click()
      clearInterval(watch)
      await sleep(200)

      const due = notesBefore(traversed)
      const ratio = due > 0 ? fired / due : 0
      // How closely musical time kept up with wall-clock time.
      const drift = traversed / (WINDOW_BARS * BAR)

      // Thresholds sit at the measured reality, not at an aspiration. Before the
      // clock and voice-cost fixes this scored 0% of notes at 75% speed; it now holds
      // real time with roughly one note in fourteen still dropping under a load
      // heavier than any real arrangement. Raise these as the residual is closed —
      // do not lower them.
      checks.push({
        name: 'playback under load',
        ok: ratio >= 0.9 && drift >= 0.95,
        detail: fired + '/' + due + ' notes sounded across the '
          + (traversed / BAR).toFixed(1) + ' bars actually played ('
          + Math.round(ratio * 100) + '%), clock ran at '
          + Math.round(drift * 100) + '% of real time'
          + (ratio >= 0.98 && drift < 0.95 ? ' — no dropouts, but the transport lags' : '')
          + ' [expectedIn8Bars=' + expected + ' stall=' + Math.round(worstGap) + 'ms '
          + diag.join(' ') + ']',
      })
    }

    // The mixer tab should show one strip per track plus master.
    const mixerTab = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Mixer')
    if (!mixerTab) {
      checks.push({ name: 'mixer', ok: false, detail: 'no mixer tab' })
    } else {
      mixerTab.click()
      await sleep(150)
      const strips = document.querySelectorAll('[class*="strip"]').length
      checks.push({
        name: 'mixer',
        ok: strips > 0,
        detail: strips + ' channel strips rendered',
      })
    }

    // Rename was silently dead: it called window.prompt, which Electron does not
    // implement, so the handler got null and did nothing. Drives the real dialog.
    const headForRename = document.querySelector('[class*="trackHead"]')
    if (!headForRename) {
      checks.push({ name: 'rename works', ok: false, detail: 'no line header' })
    } else {
      const nameBefore = headForRename.querySelector('[class*="trackName"]')?.textContent
      headForRename.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 }))
      await sleep(150)
      const item = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Rename…')
      item?.click()
      await sleep(200)

      const field = document.querySelector('[role="dialog"] input')
      if (!field) {
        checks.push({ name: 'rename works', ok: false, detail: 'no rename dialog appeared' })
      } else {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(field, 'Renamed OK')
        field.dispatchEvent(new Event('input', { bubbles: true }))
        await sleep(80)
        const go = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Rename')
        go.click()
        await sleep(350)

        const nameAfter = document.querySelector('[class*="trackHead"] [class*="trackName"]')?.textContent
        checks.push({
          name: 'rename works',
          ok: (nameAfter || '').indexOf('Renamed OK') === 0 && nameAfter !== nameBefore,
          detail: 'name ' + JSON.stringify(nameBefore) + ' -> ' + JSON.stringify(nameAfter),
        })
      }
    }

    // Shortcuts must be listed and rebindable, or they may as well not exist.
    const keysTab = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Keys')
    if (!keysTab) {
      checks.push({ name: 'shortcut settings', ok: false, detail: 'no Keys tab' })
    } else {
      keysTab.click()
      await sleep(150)
      const rows = [...document.querySelectorAll('button')]
        .filter((b) => (b.title || '').startsWith('Change the shortcut for'))
      const shown = rows.map((b) => b.textContent)
      checks.push({
        name: 'shortcut settings',
        ok: rows.length >= 10 && shown.includes('V') && shown.includes('C'),
        detail: rows.length + ' rebindable actions, including ' + shown.slice(0, 4).join(' '),
      })
    }

    return checks
  })()`

  try {
    const result: unknown = await webContents.executeJavaScript(script)
    return Array.isArray(result) ? (result as Check[]) : []
  } catch (error) {
    return [{ name: 'interaction script', ok: false, detail: String(error) }]
  }
}
