# Contributing to Riffstairs

Keep the practice loop fast, accessible and usable without a network connection. A browser should never need a recording permission, remote font, analytics script or account.

## Development

Use Node.js 22 or later and npm. Run the following commands from a fresh checkout.

```sh
npm ci --ignore-scripts
npx playwright install --only-shell chromium
npm run build
npm start
```

Open [the local studio](http://127.0.0.1:4173/riffstairs/). The preview is a loopback-only static server. Rebuild after edits, then refresh. The server is optional for the finished HTML. On Linux, Playwright may need OS packages. The CI workflow installs these in its disposable runner.

- `npm run unit` runs Node tests for validation, timing, pitch, PCM and the demo.
- `npm run browser` exercises the last build in headless Chromium. It uses synthetic files, a silent AudioContext output sink and independent output muting at the browser and Web Audio levels. The regression suite includes simultaneous tabs, unreadable autosaves, failed writes and routine edits. It covers pointer, keyboard and touch, the Pages path and the downloaded offline app.
- `npm test` runs unit tests, builds the bundles and exercises the browser.
- `npm run format` formats the source and tests. `npm run pages` rebuilds and refreshes the generated [Pages file](docs/index.html).
- `npm run verify` checks formatting, runs the full test suite and compares the Pages file byte for byte with the fresh build.
- `SCREENSHOT=1 npm run browser` refreshes [the README screenshot](artwork/studio.png) from the current build at 1440 × 960. Inspect it before committing a visual change.

## Code map

| File | Responsibility |
| --- | --- |
| [src/model.js](src/model.js) | Project version, validation, markers and ordered practice steps |
| [src/audio.js](src/audio.js) | Frame arithmetic, attack isolation, short-loop waveform matching, click synthesis and PCM encoding |
| [src/spectral.js](src/spectral.js) | Phase vocoder, spectral peak tracking, stereo linking and overlap-add synthesis |
| [src/worker.js](src/worker.js) | Worker protocol for live audio and export |
| [src/player.js](src/player.js) | AudioContext scheduling, pause, cancellation and session accounting |
| [src/waveform.js](src/waveform.js) | Peak pyramid, timeline, markers and zoom |
| [src/io.js](src/io.js) | User-selected files, fingerprinting and download handling |
| [src/persistence.js](src/persistence.js) | Validated autosaves, recovery, cross-tab changes and session history |
| [src/demo.js](src/demo.js) | Dusk Runner score and sound synthesis |
| [src/main.js](src/main.js) and [src/ui.js](src/ui.js) | Controls, dialogs, state history and interface updates |
| [scripts/build.js](scripts/build.js) | Bundling the worker, font, graphics, app and licenses into a single page |

[Pitch tests](tests/pitch.test.js) generate sustained and decaying notes from 27.5 to 1,760 Hz. The [independent spectrum scan](tests/spectrum.js) measures the dominant frequency with a Hann window and FFT bins less than 0.05 Hz apart. Browser regressions compare scheduled synthetic music with the downloaded PCM after mixer gain. Run the transient placement and window coverage tests alongside pitch checks whenever you change the stretcher.

The [stereo tests](tests/stereo.test.js) cover 210 ordered note pairs and speed settings, a nine-note chord, gain and polarity changes, quiet accompaniment, and panned attacks. Run them with `node --test tests/stereo.test.js`. The engine uses a common clock and only links shared spectral peaks when their measured phase advances agree. An 8,192-sample window limits smearing on rapidly changing material. A 16,384-sample window improves frequency separation for steady passages of at least half a second at both source and output speed.

Accuracy in recorded mixes varies. For example, in a 44.1 kHz mono test at 80%, a 55 Hz and 65 Hz pair retained both notes to within 0.01 Hz. Moving the upper tone to 60 Hz shifted its measured peak to about 59.1 Hz. When evaluating changes, check nearby pitches within a channel as well as independent notes on opposite sides.

[Transport tests](tests/transport.js) replay the live music and click schedules in a real OfflineAudioContext. When the output sample rate is higher, a non-final buffer includes one frame from the next block for interpolation. Count only the frames between the scheduled start and stop when comparing playback with a WAV. The extra frame stays outside that interval. The worker accepts one block request at a time. A seek can wait for the current render to finish, then only the latest position starts.

Times in project files are seconds in the source recording. All speed and volume settings are percentages. Keep one timing model for real-time playback and export. Add regression tests for both paths when changing it. Preserve project compatibility or introduce an explicit schema version and document migration.

## Pull requests

Describe the musical problem and how to reproduce it. Include a synthetic test case and the results of `npm run verify`. For interface changes, check keyboard-only navigation, touch, narrow screens and desktop. Do not attach private recordings, filenames or personal practice logs. Use the original demo or material you have permission to distribute. Update both READMEs and the third-party notices when needed.

The verification workflow has read-only repository permissions. It does not deploy, tag or publish. A maintainer can serve the generated `docs/` directory as a static Pages site independently.
