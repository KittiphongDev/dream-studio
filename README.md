# DreamStudio

A desktop music studio you compose by prompting. Describe a song, hear it, then refine
it in plain language — "make the chorus bass syncopated", "swap the pad for a Rhodes".
An AI reaches the app either through a docked assistant panel or over
[MCP](https://modelcontextprotocol.io), so Claude Desktop can drive the studio directly.

The idea that makes this work: **a song is structured data, not an audio file.** Tracks,
clips, notes, instruments and effects live in a JSON document, and audio is *rendered*
from it. That is what makes "edit by prompt" real — the AI can change bar 9's bass line
without regenerating anything. A neural audio model can only re-roll the whole track,
which is a slot machine rather than a studio.

**Try it in the browser:** [dreamstudio-cyan.vercel.app](https://dreamstudio-cyan.vercel.app)

The web demo runs the same studio as the desktop app. The song store, the tool layer and
the assistant normally live in Electron's main process; in the browser they run in the
page behind the same API (`src/web`). Paste your own Anthropic API key to use the
assistant (it stays in your browser). It opens on the demo song without its bass line. Projects save as downloads, your work autosaves
between visits, and audio exports as WAV. The MCP bridge to Claude Desktop needs the
desktop app.

---

## Status

This is early. What follows is accurate rather than aspirational.

| Area | State |
|---|---|
| Song document, schema, validation, undo | Working |
| Audio engine — six synth voices, effects, transport | Working |
| App shell, arrangement, piano roll, mixer, menus | Working |
| Tool layer — 25 tools shared by the assistant and MCP | Working |
| AI assistant panel — prompt to song, per-action revert | Working (needs your API key) |
| MCP server — Claude Desktop drives the app | Working |
| Project files — save, open, unsaved-changes guard | Working |
| Web build — the studio in a browser, deployed on Vercel | Working (no MCP; WAV and MIDI export only) |
| Export — WAV, MP3, FLAC, OGG, M4A, MIDI | Working |
| Packaging — installer and portable build | Working (unsigned) |
| Pitch detection and tuning maths | Working, not yet applied to audio |
| Clip and note dragging | Not started |
| Recording, audio import | Not started |
| Accounts and auto-update | Not started |

Run it and press play: the demo song is an eight-bar lo-fi loop in F minor and it plays.
Paste an Anthropic API key into the assistant panel and ask it for a song.

## Controls

Everything here works without the assistant. The assistant is a second way in, not the
only one.

### What things are called

An **instrument line** is one horizontal lane, carrying one instrument. A **track** is
one block sitting on a line — so a line holds many tracks. In the mixer, a line gets a
**channel** strip.

(Internally the code calls these `track` and `clip`; see
[ARCHITECTURE.md](ARCHITECTURE.md) for why they differ.)

**Arrangement**

| Action | Gesture |
|---|---|
| Add an instrument line | **+ Add instrument line** below the last one, then pick a role |
| Delete an instrument line | **✕** on the line header |
| Create a track | **Double-click** an empty line |
| Select a track | **Click** it — its notes appear in the piano roll |
| Move a track | **Drag** it (snaps to the bar) |
| Resize a track | **Drag its right edge** |
| Duplicate a track | **Ctrl+D** |
| Track options | **Right-click** it — rename, duplicate, octave up/down, level, delete |
| Delete a track | Switch to the **Delete** tool (**C**) and click it |
| Move the playhead | **Click the ruler** |
| Mute / solo | **M** / **S** on the line header |

**Tools** — **V** selects, **C** deletes. The armed tool applies in the arrangement and
the piano roll alike, and the buttons in the arrangement toolbar show the current
binding. Right-click no longer deletes anything; it opens a menu.

**Levels** — an instrument line has a fader, and each track on it has its own **level**
in its right-click menu. That is what lets one pattern sit quieter in verse 2 and full
in the chorus while remaining one set of notes.

**Shortcuts** — every binding is listed and rebindable under the **Keys** tab. Click a
key, press the new one.

**Piano roll**

| Action | Gesture |
|---|---|
| Add a note | **Click** the grid |
| Move a note | **Drag** it |
| Resize a note | **Drag its right edge** |
| Delete a note | **Right-click**, or select and press **Delete** |
| Change snapping | **Grid** dropdown — 1/4 down to 1/32 |

**Tracks**

| Action | Gesture |
|---|---|
| Add a track | **Click** an instrument in the browser |
| Change a track's instrument | **Drag** an instrument from the browser onto the track |
| Reorder tracks | **Drag the ⠿ grip** on the track header up or down |
| Volume, pan, pitch | **On the track header** — drag the bars, step the semitones. Double-click pan to centre it |
| Everything else | **Right-click the track header** — rename, duplicate, copy, cut, paste, mute, solo, colour, delete |
| Shape the sound | **Instrument** tab — parameter sliders, plus reverb, delay, chorus, distortion, filter, compressor and fade |
| Full channel strips | **Mixer** tab |

Header controls appear once tracks are tall enough to hold them (**↕+** in the toolbar);
below that the header keeps just the name and mute/solo, and the mixer has everything.

**Track pitch** shifts the whole track in semitones and is applied when a note is
played, not written into the notes — so it costs nothing, never interrupts playback, and
stacks on top of a clip's own transpose.

**Song settings** — tempo, time signature and key are all editable in the transport
bar; the number of bars is set in the arrangement toolbar. Key changes follow through
to the chord tools and to pitch correction.

**Navigation** — the timeline scrolls both ways. **Ctrl+scroll** zooms horizontally
around the pointer, and **↕−／↕+** change track height. Track headers stay pinned while
scrolling sideways and the ruler stays pinned while scrolling down.

**Transport** — **Space** plays and pauses, **Home** and **End** jump to the start and
end of the song (with buttons beside the transport controls), **Escape** stops, **L**
toggles looping, and the tempo readout can be dragged or double-clicked to type.

## Instruments

Twenty-two, all synthesized — nothing to download and no sample licensing.

| Family | Instruments |
|---|---|
| Keys | Grand Piano, Rhodes, Electric Organ, Celesta |
| Guitars & plucked | Acoustic Guitar, Electric Guitar, Harp |
| Strings | String Ensemble, Solo Violin |
| Winds & brass | Flute, Brass Section |
| Synths | Super Saw, Warm Pad, Pluck Lead, Sub Bass, Analog Bass, FM Bell, Choir Pad |
| Percussion | Drum Kit, Electronic Kit, Marimba |
| FX | Noise Sweep |

Guitars and harp use Karplus-Strong physical modelling rather than an oscillator —
modelling a plucked string gives the natural decay that makes it read as a *string*
rather than a synth imitating one.

Every one of these goes through the same validated tool layer the AI uses, so all of it
is undoable with **Ctrl+Z** and visible to the assistant.

## Connecting Claude Desktop

The app serves MCP on `127.0.0.1:4477` whenever it is running. Click **Connect Claude
Desktop** in the status bar and restart Claude Desktop — DreamStudio appears in its
tools, and it can compose into the open project.

That button writes an entry into `claude_desktop_config.json` pointing at
`resources/mcp-bridge.mjs`, a dependency-free stdio-to-HTTP shim run through Electron's
own Node. Claude Desktop launches MCP servers itself, but DreamStudio is a running
application rather than something it can spawn — the shim is what bridges the two. No
Node install required.

---

## Getting started

**Prerequisites:** Node 22 or newer, and npm 10+. No other tooling is required.

```bash
npm install
npm run dev
```

`npm run dev` starts Vite and opens the Electron window with hot reload for the renderer.
Changes to main-process code restart the app automatically.

### If the window doesn't open

The most likely cause is that Electron's binary didn't download during `npm install` —
the npm package installs fine and only the ~100 MB binary is missing, so the failure is
silent until launch, when it reports `Error: Electron uninstall`.

```bash
node node_modules/electron/install.js
```

---

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Run the app with hot reload |
| `npm test` | Run the unit test suite once |
| `npm run test:watch` | Run tests in watch mode |
| `npm run typecheck` | Typecheck main, preload and renderer |
| `npm run build` | Typecheck, then build all three bundles into `out/` |
| `npm run dev:web` | Run the browser build with hot reload |
| `npm run build:web` | Build the browser version into `dist-web/` (what Vercel deploys) |
| `npm run smoke` | Build and run the boot smoke test (see below) |
| `npm run dist` | Build installable artifacts into `release/` |
| `npm run dist:dir` | Build an unpacked app without installers — much faster while iterating |
| `node scripts/make-icon.mjs` | Regenerate the app icon from the design tokens |

### The smoke test

`npm run smoke` launches the real app, waits for the renderer to mount and complete its
first IPC round trip, prints what the window actually displays, and exits with a pass or
fail. It covers the whole path — store, IPC bridge, React — from a terminal, where nobody
is looking at a window.

```bash
npm run smoke   # needs DREAMSTUDIO_SMOKE=1 in the environment
```

On PowerShell:

```bash
$env:DREAMSTUDIO_SMOKE='1'; npm run smoke
```

---

## Project layout

```
src/
├─ main/          Electron main process — owns the song document
│  ├─ song/store.ts   The authoritative document, undo history, validation
│  ├─ smoke.ts        Boot smoke test
│  └─ index.ts        Window creation and IPC registration
├─ preload/       The only bridge between renderer and main
├─ renderer/      React UI and the Tone.js audio engine
│  └─ src/
│     ├─ audio/       Engine, instrument voices, effects
│     ├─ state/       Hooks that mirror main-process state
│     ├─ ui/          Design tokens and shared primitives
│     └─ views/       Screen regions
└─ shared/        Imported by every process — no Electron, no DOM
   ├─ song/          Schema, time and pitch conversion, factories, theory
   ├─ audio/         Pitch detection and correction
   ├─ instruments.ts The instrument catalogue
   └─ ipc.ts         Channel names and the preload API contract

design/interface.html   The approved reference design, as a runnable page
```

**`src/shared` must stay free of Electron and DOM APIs.** It is imported by the main
process, the renderer, the test runner and — later — the MCP server. Anything that
reaches for `window` or `electron` belongs in `renderer` or `main`.

---

## Before you change anything

Read [ARCHITECTURE.md](ARCHITECTURE.md). It is short, and it covers the three rules that
are easy to violate by accident:

1. The main process owns the song document. The renderer mirrors it and never edits it.
2. Time is ticks and pitch is MIDI numbers everywhere inside the app. Bars, note names
   and note values exist only at the boundaries.
3. Colours come from `src/renderer/src/ui/tokens.css`. Never hard-code one.

---

## Testing

```bash
npm test
```

Tests live beside the code they cover, as `*.test.ts`. The suite deliberately
concentrates on the things that are hard to eyeball and expensive to get wrong: tick and
bar conversion, pitch and MIDI round-tripping, clip resolution, schema validation, and
the pitch detector.

Two of those tests exist because they caught real bugs — a pitch detector locking onto a
subharmonic, and a scale-snapping tie rule that disagreed with its own documentation.
Both are described in ARCHITECTURE.md; please don't relax them.
