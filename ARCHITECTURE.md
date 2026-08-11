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

**The graph rebuilds only when a track's instrument signature changes.** Volume, pan, mute
and solo are applied in place, so moving a fader mid-playback doesn't tear down and
rebuild the instrument underneath it.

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
