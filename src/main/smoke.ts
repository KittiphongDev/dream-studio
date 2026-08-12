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
    const play = [...document.querySelectorAll('button')].find((b) => (b.title || '').startsWith('Play'))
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
