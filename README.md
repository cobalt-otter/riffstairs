# Riffstairs

[Open the demo](https://cobalt-otter.github.io/riffstairs/) · [Download the offline HTML](https://github.com/cobalt-otter/riffstairs/releases/latest/download/riffstairs.html) · [简体中文](README.zh-CN.md)

Turn a difficult passage into a practice routine. Pick a loop, slow it down, and work back to performance tempo. Save your own notes and take a rendered backing track to rehearsal.

[![Riffstairs with the original Dusk Runner recording, a ten-second loop, three queued passages and four speed steps](artwork/studio.png)](https://cobalt-otter.github.io/riffstairs/)

## Try a phrase

1. Press **Space** to hear the main riff in *Dusk Runner*. The demo is an original 20-bar piece for electric keys, bass, lead and drums synthesized in your browser. It starts at 80% speed.
2. Drag **A** and **B** across the waveform. Type exact times below it, or seek and press **A** or **B**. Zoom around the playhead with **+** and **−**. Seeking outside the selection turns looping off.
3. Choose **Add loop** to save a name, color and note. Editing the selection leaves saved sections intact. To revise one, use its pencil and **Use current loop boundaries**. This copies the passage playing when you press the button. The draft keeps those boundaries and that speed even if the routine moves on before you save.
4. Drag the dotted handles to put sections in practice order. Uncheck anything you want to skip. The arrows in the section editor change the draft position. **Save changes** applies the move and your edits together. **Start routine** works through every speed for the first included section, then moves to the next. With the demo settings that means two passes each at 70%, 80%, 90% and 100%.
5. Use the history button for completed passes and time spent playing. **Project** can render the selection once or the whole routine as WAV, or print a practice chart with a checkbox for every repetition.

## Work with your own recording

**Open audio** accepts a local file. You can also drop it on the studio. Riffstairs needs a modern browser with Web Audio, canvas and workers. Try an unprotected PCM WAV or MP3. Other codecs, including AAC, Ogg and FLAC, depend on the browser and operating system. Only mono or stereo recordings from 120 ms to 12 minutes and up to 100 MiB are accepted. The browser decodes the whole file in memory before duration and channel checks. Short excerpts work best on phones.

Enter the original **BPM** or tap along. During playback, **Tap** accounts for the current speed, so hearing 76.8 BPM at 80% sets the source to 96 BPM. While stopped or paused, tap the original tempo. Live taps update the metronome without restarting the music. Rests and count-ins already scheduled keep their length.

Seek to a strong first beat, open the arrow beside **Tap**, and choose **Use playhead**. Set the beats per bar, count-in and rest, then apply. **Snap** aligns the handles to that grid. Hold Alt while dragging to bypass it. Exact text entry also bypasses snapping.

- **Play** auditions the current passage at 40–150%. Open the lock for varispeed, which changes pitch with speed. With the lock on, a phase vocoder tracks sustained notes separately on each side and links matching stereo peaks. It uses shorter windows for rhythmic passages. Brief isolated attacks can play once at their original speed while the quieter part continues underneath.
- **Pitch limits** depend on the recording. In a 44.1 kHz file the analysis bins are about 2.7 Hz apart for steady passages and 5.4 Hz apart for rhythmic ones. Close notes in one channel may blend or shift. Sharp changes can sound softer or slightly early, especially at 40%. Very short selections use per-channel waveform matching. For bass, try at least 250 ms. Notes below 25 Hz and selections with only a few cycles can drift. Seeking into the final 40 ms plays that remainder at varispeed.
- **Start routine** uses the ladder, or the transport speed when the ladder is off. The last step lands exactly on the target. Repetitions range from 1 to 16 per step. A project holds up to 64 sections. Pause with Space to resume in place. Stopping restores the manual selection. Editing a marker ends the routine and takes both boundaries and the speed from the displayed pass. **Add loop**, **Use current loop boundaries**, project downloads and current-loop WAVs also use the displayed passage. For WAV, the snapshot is taken when you open the render dialog. Queue edits and applying new timing settings end an active routine.
- **Timing** uses a fixed 30–300 BPM quarter-note grid with 2–7 beats per bar. Variable-tempo recordings will drift against it. The rest and count-in each allow 0–8 beats at the incoming speed. The first pass skips the rest. Count-in runs before each pass, even with the metronome off. It leads into the selection start. The metronome follows the recording grid, so snap A to a beat for an even handoff.
- **Mixer** adjusts recording and click levels independently, including during playback. Count-in shares the click level. Stretched music peaks above 95% of full scale are softened equally on both channels. Leave extra headroom for the click to avoid clipping in the mix.
- **Playback and WAV** share one sample timeline. A worker renders chunks ahead of the Web Audio clock. Each pass fades in and out over 3 ms to reduce clicks. The playhead reflects the context clock, so output latency can shift what you hear. Background throttling, device sleep or high CPU load may introduce gaps. Keep the tab visible for live practice. The WAV renderer does not depend on real-time scheduling. It writes 16-bit PCM at 44.1 kHz for imported files or 32 kHz for the demo, capped at 96 MiB per render.

## Take it with you

**Project → Save project** exports a versioned JSON file containing the filename, size, duration, an audio fingerprint when available, sections, notes and settings. It excludes recordings and practice history. **Open project** restores that plan. Choose **Relink audio** and select the original file. A SHA-256 fingerprint allows a renamed copy when available. Without a saved fingerprint the name, size and decoded duration must match. Re-encoding can prevent relinking. A matching file must also match the saved byte size and decode within 50 ms of the saved duration, even if already loaded. The demo needs no separate file.

Processing runs locally. No audio uploads, microphone access, accounts, analytics or CDN. The GitHub icon opens the repository only when selected. The latest project and up to 60 finished or stopped sessions are stored in this browser when local storage is available. The log counts music time, excluding count-in, rests and pauses. Stopping before half a second with no completed pass leaves no entry. Use **Reset to demo** for the saved project and **Clear log** for sessions. Check for storage warnings before closing the tab. A failed reset or clear can leave the old data in place.

**Recovery and multiple tabs.** Use one editing tab. If another tab changes the saved project, autosave pauses in the older tab. Its in-memory copy remains open. Export edits you want to keep, then reload or close it. If a saved project cannot be read, **Project → Download unreadable autosave** preserves its original contents for repair. Autosave stays off until you explicitly reset to the demo, which replaces that copy. Export before switching devices, clearing site data or using private browsing.

**Project → Download offline app** saves a self-contained HTML file with the demo, without your project. Open it directly from disk. The release download above is named `riffstairs.html`. Local-file storage behavior varies by browser. The hosted page needs a connection to load. Use the downloaded file for offline rehearsals.

## Keyboard

| Action | Keys |
| --- | --- |
| Play / pause, stop | Space, Esc |
| Set start / end, toggle loop | A / B, L |
| Seek 1 second or 0.1 second | ← / →, Shift + ← / → |
| Adjust focused marker | ← / → for a beat with Snap or 0.1 s without it, Shift + ← / → for 10 ms |
| Tap tempo, metronome, snap | T, M, S |
| Speed down / up by 5 percentage points | [ / ] |
| Zoom out / in, fit | − / +, 0 |
| Add loop, next section, start / end routine | Q, N, R |
| Reorder focused grip | ↑ / ↓ |
| Undo / redo | Ctrl or ⌘ + Z / Shift + Z |
| Open recording, show help | O, ? |

## Run and verify

Open [docs/index.html](docs/index.html) directly in a browser from a local checkout. For development, use Node.js 22+ and npm.

```sh
npm ci --ignore-scripts
npx playwright install --only-shell chromium
npm run verify
npm start
```

The local preview serves [the Pages path](http://127.0.0.1:4173/riffstairs/). `npm run build` creates identical standalone files in `dist/index.html` and `dist/riffstairs.html`. Run `npm run pages` to refresh the checked-in Pages copy. The workflow verifies the build and tests only. Publishing is separate.

See [CONTRIBUTING.md](CONTRIBUTING.md) for testing and architecture. The application, demo and original illustrations are [MIT licensed](LICENSE). Bundled icons and typeface have their own [notices](THIRD_PARTY_NOTICES.md).
