# Architecture

Why the code is shaped this way, and the conventions that are easy to break by accident.

---

## Process model

```
Claude Desktop ──stdio──▶ ┌──────────────────────┐
                          │   Electron main      │   owns the song document
   (planned)              │   store · MCP · AI   │   undo history · file I/O
                          └──────────┬───────────┘
                                     │ IPC (preload bridge)
                          ┌──────────▼───────────┐
                          │   Renderer           │   React UI
                          │   Tone.js engine     │   all audio
                          └──────────────────────┘
```

**The main process owns the song document.** Every mutation goes through
`SongStore.commit` in [`src/main/song/store.ts`](src/main/song/store.ts), which gives one
validation point, one undo stack, and one place that notifies the renderer.

This is the rule everything else hangs off. The AI, an MCP client and the user are three
sources of edits to the same song; if any of them held its own copy, they would diverge
the first time two edits overlapped. The renderer subscribes through
[`useSong`](src/renderer/src/state/useSong.ts) and treats what it receives as read-only.

**The renderer owns audio.** Web Audio only exists there. The main process never makes
sound; it pushes state and the engine reconciles its graph against it.

**The preload bridge is the entire API surface.** Context isolation is on and node
integration is off, so the renderer gets exactly what
[`src/shared/ipc.ts`](src/shared/ipc.ts) declares — no `require`, no filesystem, no
ambient Electron.

---

## Names: the UI and the code disagree, on purpose

**Read this before touching a view.** The interface and the code use different words for
the same two things:

| On screen | In the code | What it is |
|---|---|---|
| Instrument line | `track` | One lane, carrying one instrument |
| Track | `clip` | One block sitting on a lane |

The UI vocabulary is the user's, chosen after they asked what the parts were called. The
code keeps `track` and `clip` because renaming them would mean migrating every saved
project and renaming the MCP tool surface (`add_track`, `place_clip`) that external
clients call — a breaking change to buy a synonym.

So `styles.trackHead` is the header of an *instrument line*, and `ClipBlock` renders a
*track*. When writing user-facing strings, use the left column; when writing code, the
right. Tool *descriptions* count as user-facing — a model reads them and then talks to
the user.

## The song document

Defined in [`src/shared/song/schema.ts`](src/shared/song/schema.ts) as Zod schemas, with
types inferred from them. The schemas are the source of truth; the types follow.

### Two conventions hold everywhere

**Time is integer ticks at PPQ 480.** Clip positions are measured from the start of the
song, note positions from the start of their clip. 480 divides cleanly by 2, 3, 4, 5, 6
and 8, so triplets and quintuplets stay exact integers.

**Pitch is a MIDI note number, 0–127.**

Bars, beats, note values (`4n`, `8n.`) and note names (`C4`, `Bb3`) exist **only at the
boundaries** — the tool layer the AI talks to, and the UI. Every conversion lives in
[`src/shared/song/time.ts`](src/shared/song/time.ts) and nowhere else. If you find
yourself writing `* 1920` or `+ 12`, use a helper instead.

### Patterns are first-class

A clip either references a pattern or carries its own notes, never both. An eight-bar
chorus is written once and placed four times. Without this, a three-minute song is tens
of thousands of tokens of duplicated notes in every AI context window that reads it.
`transpose` on a clip lets one pattern serve both a chorus and a modulated final chorus.

`resolveClipNotes` in [`factory.ts`](src/shared/song/factory.ts) is the single place that
understands clip-to-pattern indirection. The audio engine, the arrangement view and
(later) MIDI export all go through it.

### Notes have no ids

Notes are by far the most numerous objects in a song, and ids would inflate both the file
and every context window. The piano roll addresses notes by index within their clip, and
every AI-facing edit operation works on ranges rather than individual notes.

Waveform peak data is excluded from the document for the same reason — the renderer
computes peaks when it loads an asset and caches them in memory.

### Tracks are a discriminated union

```ts
midiTrack  { kind: 'midi',  instrument, clips: MidiClip[] }
audioTrack { kind: 'audio', armed, tuning, clips: AudioClip[] }
```

A MIDI track is symbolic — notes played by an instrument. An audio track is the opposite —
sound, with no notes. One shape with half the fields optional would mean every consumer
guessing which half is populated. The union makes the compiler answer instead; use
`isMidiTrack` / `isAudioTrack` to narrow.

Note that narrowing the **track** does not narrow clips already pulled out of it. Branch
before you map — `Arrangement.tsx` shows the pattern.

### Audio clips mix units on purpose

An audio clip's position is musical (`startTick`) but its `offsetSeconds` is not.
Trimming into a recording addresses the waveform, which does not stretch when the tempo
changes. Pretending audio is tempo-relative is how takes end up silently out of sync.

Because audio cannot live inside JSON, **a project is a folder** — `project.json` plus an
`audio/` directory — which is what every DAW does.

---

## Audio engine

[`src/renderer/src/audio/engine.ts`](src/renderer/src/audio/engine.ts).

**Note times and durations are handed to Tone in ticks notation (`"960i"`), not seconds.**
Tone resolves them against the transport's current tempo, so changing the tempo keeps the
song in time instead of letting it drift. `Transport.PPQ` is set to match the document's
480 in the constructor, before anything can be scheduled.

### Three signatures, not one

Each track chain carries three independent identities, and `setSong` checks them
separately:

| Signature | Covers | Cost when it changes |
|---|---|---|
| `instrumentSignature` | preset and its parameters | rebuild the voice |
| `effectsSignature` | effect **types**, in order — never their parameters | rebuild the effect chain |
| `notesSignature` | clips and the patterns they reference | re-schedule the `Tone.Part` |

Everything else — volume, pan, mute, solo, transpose, and every effect *parameter* — is
applied in place and rebuilds nothing.

**This is load-bearing, not an optimisation.** These were once a single signature over
`[instrument, effects]`, with the Part rebuilt unconditionally on every call. Because the
mixer commits on every `pointermove`, dragging one fader disposed and rebuilt every
`Tone.Part` in the song, and nudging a reverb's wet slider disposed the instrument and
regenerated the reverb's impulse response — an offline render — dozens of times a second.
The symptom was not a warning or an exception; the audio thread simply starved and the
sound cut out on anything with a few tracks. A voice/effects/notes split plus
`updateEffect` applying parameters in place is what fixes it.

Two things guard the regression, because the failure is invisible:

- `AudioEngine.stats` counts the three rebuilds.
- The smoke test drives twenty real pointer moves on a track fader and asserts all three
  counters are unchanged. **Please don't collapse the signatures back together.**

A track's `transpose` is deliberately *not* in `notesSignature`: it is read off the chain
when a note is triggered, so shifting a track's pitch never re-schedules anything.

### Gestures commit once

`SongStore.commit` takes an optional `coalesceKey`. Consecutive commits sharing one within
700 ms fold into the first entry rather than pushing new ones. `update_track` passes one
when an edit touches only `volume`, `pan` or `transpose` — the dragged controls — so a
fader drag is a single undo step holding a single document snapshot, and undo lands where
the gesture started. Discrete changes (mute, rename, instrument swap) never coalesce.

The renderer meets this halfway: continuous controls are wrapped in `rafThrottle`
([`state/gesture.ts`](src/renderer/src/state/gesture.ts)), because a commit clones and
revalidates the entire document and a mouse reports far faster than the screen redraws.

### A limiter sits before the destination

Tracks are summed by addition, so a busy arrangement peaks well above unity and Web
Audio's destination hard-clips it into buzzing. The limiter at -1 dBFS is what makes a
six-track mix sound loud rather than broken.

Everything is synthesised — no samples means no licensing to resolve before the app can
make a sound. Sampled kits can arrive later behind the same `InstrumentVoice` interface.

### Adding an instrument preset

1. Add a `PresetSpec` to `PRESETS` in [`src/shared/instruments.ts`](src/shared/instruments.ts).
   Give every parameter a range, a unit and a plain-language description — the AI reads
   these, and a model that can see the bounds picks a real value instead of guessing.
2. Add a case to `createVoice` in [`voices.ts`](src/renderer/src/audio/voices.ts) returning
   an `InstrumentVoice`.
3. Add an icon path to `PATHS` in [`Icon.tsx`](src/renderer/src/ui/Icon.tsx), keyed by the
   preset id.

`resolveParams` merges stored parameters over the preset defaults and clamps them, so a
stale parameter left over from a preset swap is ignored rather than reaching the audio
graph as `NaN`.

---

## The tool layer

The surface an AI uses to change the song. Defined once in
[`src/shared/tools/`](src/shared/tools/definitions.ts) and executed by handlers in
[`src/main/tools/registry.ts`](src/main/tools/registry.ts).

Two consumers run against it: the in-app assistant, which passes it to the Anthropic API,
and the MCP server, which exposes it to Claude Desktop. Defining it twice would guarantee
they drift.

**Zod generates the JSON Schema the model is shown**, via `z.toJSONSchema`. The validation
a handler performs and the contract the model sees therefore cannot disagree.

### Rules that make the surface usable by a model

**Tools are coarse.** Fine-grained tools ("set note velocity") burn a round trip each.
Every tool here does a musically meaningful amount of work — `place_clip` takes a `repeat`
count, `edit_clips` takes a bar range.

**Descriptions are documentation, not labels.** They say *when* to reach for a tool, not
how it is implemented. Ranges and units go in `.describe()` on each field: a model that
can see the bounds picks a valid value instead of guessing and being rejected. A test
enforces a minimum description length, which has already caught two that were too thin.

**Handlers return a short sentence, not the song.** The reply confirms what changed and
hands back any id the next call needs. Returning the whole document after every edit would
be accurate and would also fill the context window within a dozen calls.

**Errors come back as failed results, never exceptions.** The caller is a language model:
`No pattern with id "pat_x". Write it first with write_pattern.` is something it recovers
from on the next turn. An exception ends the conversation. Error text names the tool that
fixes the problem wherever possible.

**The boundary converts.** Tools speak bars, note names and note values; handlers convert
to ticks and MIDI before anything touches the document. Nothing downstream of a handler
should ever see the string `"C4"`.

**Theory tools exist because models are bad at arithmetic.** `chord_progression` and
`drum_pattern` let the model choose intent — "i VI III VII in the song key",
"boom-bap, two bars" — while the note maths happens in code. Asking a model for raw MIDI
numbers on a sixteenth grid produces something plausible and subtly wrong.

### The two consumers

**The in-app assistant** ([`main/ai/assistant.ts`](src/main/ai/assistant.ts)) runs a
manual tool-use loop against `claude-opus-5`. A manual loop rather than the SDK's tool
runner because every tool call has to surface in the activity feed *as it happens*,
paired with the history entry that reverts it — the loop is the natural place to do that.

Three details worth not undoing:

- **The song is sent as a mid-conversation `role: "system"` message**, not folded into
  the top-level system prompt. The song changes on every edit; putting it in the system
  prompt would invalidate the cached prefix each turn, whereas a system message sits
  after the cached history and leaves it intact.
- **`stop_reason` is checked before `content` is read.** A declined response has no
  usable content, and indexing into it throws instead of explaining.
- **The API key lives in the OS keychain** via `safeStorage`, and never crosses the IPC
  bridge back to the renderer. If the platform can't encrypt, the key is not stored at
  all — a key sitting on disk in the clear is worse than asking for it again.

**The MCP server** ([`main/mcp/server.ts`](src/main/mcp/server.ts)) serves the same tools
over Streamable HTTP on `127.0.0.1:4477`, bound to loopback only. It uses the SDK's
low-level `Server` rather than `McpServer` so it can hand over the exact JSON Schemas
already generated from Zod — which is what keeps the contract identical for both
consumers, the entire reason the surface is defined once.

Claude Desktop launches MCP servers itself and speaks stdio, but DreamStudio is a running
application it cannot spawn. [`resources/mcp-bridge.mjs`](resources/mcp-bridge.mjs) is the
shim it actually launches: a dependency-free stdio-to-HTTP proxy, run through Electron's
own Node so the user never installs a toolchain. It unwraps SSE frames, because the
endpoint answers in them.

### Adding a tool

1. Add an input schema to [`schemas.ts`](src/shared/tools/schemas.ts), with `.describe()`
   on every field.
2. Add an entry to `TOOLS` in [`definitions.ts`](src/shared/tools/definitions.ts).
3. Add a handler to `HANDLERS` in [`registry.ts`](src/main/tools/registry.ts). Mutate
   through `store.commit` so the change is validated and undoable.
4. Add a case to `registry.test.ts` — including how it fails, not only how it succeeds.

---

## Projects, export and packaging

**A project is a single `.dsong` file** — pretty-printed JSON, so it diffs and version-controls.
This reverses an earlier decision to make a project a *folder*; a folder is the right
shape once recordings exist, but a worse experience for a document that currently
contains no audio at all. When recording lands, takes go in a sibling `<name>.assets/`
directory, which keeps the format forward-compatible.

[`ProjectManager`](src/main/project/index.ts) tracks dirtiness by comparing the store's
`revision` counter against the revision it last wrote — cheaper and more reliable than
diffing the document. Closing with unsaved work prompts; because the prompt is
asynchronous and `close` is not, the close is cancelled and re-issued after the answer.

**Export splits along the same line as everything else.** MIDI is pure data, so
[`export/midi.ts`](src/main/export/midi.ts) runs in main. Audio needs Web Audio, so
[`audio/render.ts`](src/renderer/src/audio/render.ts) bounces it in the renderer with
`Tone.Offline` — faster than real time and deterministic, unlike recording live output —
and hands the samples to main to write. WAV is encoded by hand (browsers have no
encoder); everything else goes through bundled FFmpeg.

Two packaging traps, both of which only bite *after* you ship:

- **FFmpeg must be unpacked from the asar.** Nothing can execute a binary inside an
  archive. `asarUnpack` in `electron-builder.yml` unpacks it and `export/audio.ts`
  rewrites the path to match — both halves are required, and getting one wrong means
  conversion works in development and fails only for installed users.
- **Both Windows targets emit a `.exe`,** so they need distinct `artifactName`s. A
  shared name makes the portable build silently overwrite the installer, and you ship
  whichever ran last.

**Menus are real native menus** ([`main/menu.ts`](src/main/menu.ts)) popped up under the
custom title bar's buttons. That keeps accelerators, platform conventions and
accessibility, which a div-based imitation would quietly lose. The application menu is
installed but hidden — it is what binds `Ctrl+S` whether or not a menu is ever opened.

The **app icon is generated** by [`scripts/make-icon.mjs`](scripts/make-icon.mjs) rather
than committed as a binary, so the mark stays tied to the design tokens.

---

## Pitch detection

[`src/shared/audio/pitch.ts`](src/shared/audio/pitch.ts) implements YIN rather than raw
autocorrelation, because a signal correlates nearly as well with two periods of itself as
with one, and plain autocorrelation reports the octave below embarrassingly often on a
sung vowel.

Two behaviours are load-bearing and have tests pinning them. **Please don't relax either.**

**`minHz` and `maxHz` filter the result, not the search.** Restricting the search is a
trap: a tone periodic at 440 Hz is also periodic at 146.7 Hz, so a detector only allowed
to look between 60 and 200 Hz will confidently report 146.7 for a 440 Hz note rather than
admitting the note is out of range — and every frame of that take would be tuned to the
wrong octave. This was a real bug, caught by a test.

**Retune speed is a time constant, not a per-frame coefficient.** It converts through the
hop length, so the correction sounds identical whatever frame rate the analysis ran at.
Treating it as a bare number makes the effect quietly change character the moment the hop
size does.

### Scale knowledge lives in one place

[`src/shared/song/theory.ts`](src/shared/song/theory.ts) is shared by pitch correction and
by the AI's chord tools. That is what guarantees a vocal can never be tuned to a different
scale than the chords are playing.

`snapMidiToScale` **resolves exact ties upward.** This is not an edge case: in any
seven-note scale, every out-of-key note sits exactly one semitone from two scale degrees,
so the tie rule decides *every* correction in a diatonic key.

Chords are built by stacking thirds *within* the scale, so `v7` in a minor key comes out
minor without anyone — including the model — having to reason about chord quality.

---

## UI

**Design tokens are the source of truth for colour and type.** They live in
[`src/renderer/src/ui/tokens.css`](src/renderer/src/ui/tokens.css) and are mirrored in
`design/interface.html`, the approved reference design. Change both together.

Never hard-code a colour in a component. Tracks store an **index** into the categorical
palette rather than a colour, so a project restyles with the theme.

The three text tiers all clear WCAG AA against the content background at the sizes they
are used (11.9, 6.7 and 4.9 to 1). `--text-lo` was previously 3.7 — measurably in the
"hard to read" band — so don't darken it.

Components use CSS Modules. Layout is done with flex and grid `gap` rather than per-element
margins.

**Instrument icons carry meaning, colour reinforces it.** Colour alone stops scaling past a
handful of tracks and is the one channel a colour-blind user may not have at all. Icons
draw the instrument's characteristic *gesture* rather than depicting the object, which is
what keeps them legible at 14px.

---

## Testing

Tests sit beside the code as `*.test.ts` and run under Vitest in a plain Node environment —
`src/shared` has no DOM or Electron dependencies precisely so this stays possible.

The suite concentrates on what is hard to eyeball and expensive to get wrong: tick and bar
conversion, pitch round-tripping, clip resolution, schema validation, and the pitch
detector. UI is covered by the boot smoke test rather than by assertions about markup.

Add a test when the answer is a number someone could get subtly wrong. Don't add one that
asserts a component renders a particular `div`.
