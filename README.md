# AirDeck

AirDeck is a browser prototype of touch-free DJ decks: two turntables and a mixer you play with your bare hands in front of a camera. MediaPipe tracks your hands, and pinch, twist and point gestures drive scratchable decks and a mixer. If the feel is right, the logic ports to Android (CameraX + MediaPipe + Oboe).

## Run

```
npm start        # serves http://localhost:5173
npm test         # gesture unit tests
```

The camera needs a secure context. `localhost` works on a laptop. To try it on a phone, serve it over HTTPS (for example through a tunnel).

## Publish on GitHub Pages

AirDeck is fully static (no server code, no build step), so GitHub Pages can serve the repo as it is.

1. Push this repo to GitHub (for example `git remote add github git@github.com:<you>/airdeck.git && git push github main`).
2. In the GitHub repo go to **Settings → Pages**, set **Source** to **Deploy from a branch**, branch **main**, folder **/ (root)**, and save.
3. After a minute the site is at `https://<you>.github.io/<repo>/`. Open it, click Start and allow the camera.

Notes:
- GitHub Pages is HTTPS, which browsers require for camera access. Opening `index.html` straight from disk won't work (modules and the audio worklet need http(s)).
- All paths are relative, so the project-site subpath `/<repo>/` works.
- `.nojekyll` stops GitHub from running Jekyll over the files.
- The page loads Three.js, MediaPipe and the hand model from jsDelivr and Google Storage, so visitors need internet access to those.
- Settings (Margin, Pinch, Hints) and the calibration are saved per site in the visitor's browser.

## On a phone or tablet

AirDeck works on phones and tablets with a front camera (iOS 14.5+ Safari, Android Chrome):

- Hold the device in **landscape** (in portrait it asks you to turn it). On Android it also goes fullscreen and tries to lock landscape when you tap Start.
- Prop it up with the front camera facing you, or lay it flat with the camera up, and keep your hands **30–40 cm** from it. Run Calibrate once.
- **Fullscreen survives the file chooser.** Android drops out of fullscreen whenever the file or folder chooser opens, and a page may only re-enter fullscreen from a tap. So the app remembers it wants fullscreen and landscape: as soon as the chooser closes it tries to go back, and if the browser refuses it goes back on your next tap anywhere on the screen. A yellow **Tap to go fullscreen** button also appears whenever fullscreen is lost, which is also the way back if you swiped out on purpose (`src/fullscreen.js`). iPhone Safari has no fullscreen for web pages, so there it does nothing.
- The intro screen scrolls and the Start button stays pinned at the bottom, so it can never end up off-screen.
- The controls (Play, Load, Hints, Calibrate, sliders) fold behind the round ☰ button at the bottom left, so they don't cover the decks.
- **If the camera works (Camera view shows you) but no hands appear**, look at the line at the top left. It reads like `CPU f240/h12 · cam 25 fps …`: the detector in use, then frames processed (`f`) and frames in which a hand was found (`h`). `f` not rising means camera frames aren't reaching the detector; `f` rising with `h` stuck at 0 means the detector runs but finds nothing (try the other **Detector** setting in the ☰ menu: GPU and CPU behave differently on some phones). Errors appear there too, after a ⚠.
- **Speed.** The top-left line shows `infer N ms` (the hand detector) and `draw N ms @ N fps` (drawing). Drawing is always in the light mode: canvases at normal resolution, no blurred glows or shadows in the moving parts (a wide faint stroke stands in for a glow), and the overlay redrawn at most about 30 times a second while the WebGL records still turn every frame. If `infer` is large the detector is the bottleneck: try **Detector: GPU** in the ☰ menu, which is much faster on machines where it works (on at least one Samsung phone it ran fast but returned no hands; hands that never appeared on GPU in an older build were caused by the camera-frame bug fixed since).
- **MediaPipe version.** The page uses MediaPipe Tasks Vision **1.5.0**, the current stable release (the older 0.10.21 it first used was slower: about 15 against 20 fps on a phone, so it was removed).
- **Background detection.** Running the hand model blocks whatever thread it runs on, so it always runs in a Web Worker (`src/detector-worker.js`, driven by `src/hands-worker.js`): the page sends it one camera frame at a time and keeps drawing and playing audio at full speed while it works, then picks up the newest result. Frames that arrive while it is busy are skipped, so tracking latency stays low. There is no setting for this. Only if the worker can't start at all (no Worker support, or its script or the model fails to load) does the app fall back to detecting on the main thread, and it says why in the top-left line. The **Detector** setting applies to the worker: Auto is CPU (reliable), **GPU** asks the worker for the GPU backend (its own OffscreenCanvas; if the browser has no GPU there it uses CPU and says so). The label shows `CPU·worker` or `GPU·worker`. (Inside the worker, each detector is created from its own wasm-loader URL: MediaPipe loads that loader as an ES module and then clears the global it sets, and a browser runs a module only once per URL, so a second detector in the same worker, for example CPU after a failed GPU attempt or after switching the Detector setting, would otherwise fail with "ModuleFactory not set".)
- **GPU on phones.** On some phones the GPU detector runs fast (about 20 ms against about 100 ms on CPU) but returns no hands when it is given the `<video>` element directly: its video-to-texture upload comes back blank. So on phones **Detector: Auto** feeds the GPU detector from a canvas copy of each frame (the `GPU·canvas` label), which avoids that path. As a safety net, while the GPU detector has never found a hand, Auto occasionally tests the same frame with a CPU detector: if the CPU one finds a hand and the GPU one did not, it switches to CPU on its own, says so in the top-left line (ℹ) and remembers it for next time. If you chose a detector by hand in the ☰ menu, Auto isn't used: pick **Auto** to use it.
- Detection is driven by the browser's per-frame camera callback, not `video.currentTime`, which doesn't advance on every mobile browser. Phones default to the CPU detector (the GPU one is flaky on some Android chips); a GPU detector that keeps throwing is replaced by the CPU one automatically.
- On phones the camera runs at 640×360 to leave room for the hand model; audio starts from the Start tap, as iOS requires.

## Your music

AirDeck starts with two built-in demo loops. To play your own music:

1. **Choose a folder once.** Open the menu (the ☰ button on small screens, the bar at the bottom otherwise) and press **Music folder…**. This has to be a real click or tap, because browsers only allow the folder picker from one. On desktop Chrome and Edge it opens a proper folder chooser and reads every audio file below it (mp3, wav, m4a, aac, ogg, opus, flac…). Browsers without that (Firefox, Safari, and Android) use a standard chooser instead: a folder chooser where the browser supports it, a multi-file chooser on Android.
2. **EJECT**: pinch it with your hand, or simply click or tap it with a mouse or finger. It is the key beside START/STOP on each deck (START/STOP can be clicked or tapped too). A big track list opens for that deck, with tracks sorted naturally and grouped by sub-folder. While it is open only the list reacts to your hands.
3. **Pinch a track** (or click or tap it) to load it into the deck. You don't need to stop the deck first: loading stops it, rewinds to the start and replaces the track. The display strip under the deck shows what is loaded; it says *loading…* while the file is decoded, flashes green with **✓ LOADED** for a moment when the new track is ready, and turns red if the file can't be played. A message at the top confirms it, and START/STOP plays it.
   Then **pinch and drag** the list to scroll it like a touch screen, use the ▲ ▼ keys to page, and pinch **CLOSE** to leave. A mouse, wheel, finger or keyboard (arrows, PageUp/PageDown, Esc) works on the list too. Keys `3` / `4` also open it for deck A / B.

Notes: a pinch that is still held when the list opens or closes is ignored until you let go, so releasing EJECT can't accidentally load a track. A file that can't be decoded leaves the old track in place and says so under the deck. Tracks are decoded into memory when loaded (about 10 MB per minute of stereo audio at 44.1 kHz), so very long mixes are heavy on phones. The per-deck **Load A / Load B** buttons still load a single file.

## Gestures

Everything is a **pinch** (thumb + index) on an on-screen control. The layout follows a Pioneer DJM-250MK2 mixer between two decks, in a 16:9 view.

| Control | Gesture |
|---|---|
| Platter (x2) | Pinch to grab (stops the record), rotate your hand to scratch. Release and it ramps back to speed. |
| START / STOP (x2) | Pinch to press. (A PLX-1000 has no cue button.) |
| Touch the rim (pointing finger, no pinch) | Drags the record like a finger on the edge: up to −8% the closer to the edge. Lift the finger to let go. |
| Circle a pointing finger near the centre | Spins the label: clockwise speeds the record up, anticlockwise slows it, up to ±8%. Use it with the tempo slider to match BPM. |
| Tempo slider (horizontal, above each record) | Pinch and slide, ±8% (right is faster). |
| Knobs: TRIM, HI, MID, LOW, COLOR (per channel) | Pinch, then twist your whole hand like turning a real knob (clockwise = up, about 100° for the full range). Moving the hand without twisting does nothing. Let go and re-grab to keep turning. Centre is flat; EQ fully down kills the band. COLOR is a filter: left = low-pass, right = high-pass. |
| Channel faders, crossfader | Pinch and slide. |
| SMOOTH/SHARP, REVERSE | Pinch to toggle the crossfader curve and direction. |

**Pinch precision:** a pinch is the thumb-tip to index-tip distance as a fraction of palm length, measured in MediaPipe's metric 3D landmarks, so a thumb that is merely in front of the index finger doesn't count. Each hand arms the control under its cursor (knob hit areas are generous, and an armed control is sticky, so the highlight doesn't flicker between neighbours). A grab starts when the gap is below 0.27 for two frames in a row. Once held, a grab is sticky: it follows your hand wherever it drifts (a knob only cares about the twist, not where your hand is), survives a tracking dropout of up to 0.4 s, and ignores one or two wobbly frames. It lets go at once when the fingers are clearly open (gap above 0.53), or after 3 frames in a row above 0.39, or when the fingers merely relax (above 0.31 for about a quarter of a second). A held control stops following your hand as soon as the pinch loosens, and sliders follow your palm rather than the pinch point, so opening your fingers to let go never drags the value. Sliders (tempo, channel faders, crossfader) move relative to where you grabbed, so a stray or slightly-off pinch doesn't make the value jump. Each grab is bound to the hand that made it, so you can hold two controls with two hands (for example both LO knobs) whatever order the detector lists the hands in, and if one hand drops out its grab waits for it instead of taking the other hand. **Calibrate** (button at the bottom) opens a guided panel with four steps, each with a picture of the pose, a live skeleton of your own hand and a gauge: (1) **Distance**: hold your hands, relaxed and still, where you would normally play. That spot becomes the middle of the touch plane. (2) **Pinch**: touch thumb and index tips together. (3) **Open**: spread them wide. Together these set your personal grab and release thresholds. (4) **Twist**: keep pinching and turn your hand left and right as far as is comfortable; a knob's full range is set to about 80% of that, so it matches your wrist. The progress bar only fills while you are in the right pose, so a wrong or wobbly pose can't spoil the result. At the end it summarises what it set, and it saves everything in your browser. The controls are frozen while it runs. Do this first if grabbing, releasing or turning knobs feels off. The Pinch slider sets the start threshold (lower = stricter, saved in your browser) and the HUD shows each hand's live pinch value, so you can see how it reads your fingers.

**Hints:** tick Hints (on by default) to see, next to each hand's cursor, what it is doing or why nothing is happening: `CH1 LO · pinch 0.41 (needs < 0.27)` means the fingers are not close enough yet, `pinching: nothing under the cursor` means the pinch landed off every control, `holding CH1 LO` means it has the knob.

**Camera area:** the camera feed is only analysed, never drawn behind the equipment. The screen is the central part of the camera's view (20% is cut from each side by default, so the camera watches about 1.7× the screen's width and height). A hand at a screen corner is then still well inside the camera's view and its fingers aren't clipped, and a hand in the margin is still tracked but off-screen. The Margin slider (saved in your browser) sets how much extra to watch: more margin makes the corners easier but shrinks your hand's range of movement for the same screen area. Tick Camera view for a small inset with the full camera frame, a yellow box showing the screen's area, and the tracked hands; it helps with placing the camera. On phones that support it, the camera is also set to its widest zoom.

**Touch plane (distance):** AirDeck treats your hands as touching a flat surface about **30–40 cm** from the camera. Each hand's distance is estimated from its apparent size (palm length or width as a fraction of the camera frame height, for a typical webcam and hand). A hand farther than the band turns **grey** with "move closer (47 cm)", a hand closer than it turns **red** with "too close (24 cm)", and both are ignored (no grabs, hover or presses). A hand you are already holding a control with gets a little extra slack. The HUD shows each hand's estimated distance. The cm values are estimates: they are only right for a typical camera field of view and hand size, which is why calibration re-centres the band on your own comfortable distance.

Each hand has one cursor at its aim point: a hollow white ring while the fingers are open, and a solid green dot while pinching. The control under it lights up yellow, so you can see what a pinch will grab. A pinch grabs what the hand was aiming at just before the fingers closed, and when two controls are close the nearer one wins.

The level meter in the middle shows channel 1, the output and channel 2. The mixer is symmetric about its centre line (channel 1 mirrors channel 2) and has no master knob: the output level is fixed. Not included from the real mixer: master level, headphone cue and mix, mic, aux, and the sound-colour FX parameter. Keys `1` / `2` toggle play on deck A / B. Each deck has a "Load" button, and both start with a built-in demo track.

## Look

The whole thing is drawn as one all-in-one device, in `src/skin.js`: a single brushed-metal chassis with the left deck, the mixer face plate and the right deck set side by side and divided by seams, so there is no wasted space between them and the records can be as large as possible. The mixer is kept as narrow as its controls allow: knurled knobs with printed scales, ridged fader caps in graduated slots, LED keys and meter, and a round brushed-metal START/STOP button with a blue ring that lights while the deck plays. The static art (chassis, panel, scales, labels) is drawn once per resize onto its own canvas, and only the moving parts are redrawn each frame.

## Layout

- `src/gestures.js` — pure logic: layout, control hit-testing, One Euro filter, pinch hysteresis, jog angle → playback rate. Unit-tested.
- `src/mixer.js` — pure mixer model (EQ dB mapping, crossfader curve, fader taper). Unit-tested.
- `src/deck-worklet.js` — AudioWorklet with a fractional read head (forward and reverse) and rate smoothing.
- `src/audio.js` — two decks, mixer graph (3-band EQ, faders, crossfader), demo tracks, file loading.
- `src/hands.js` — webcam + MediaPipe Hand Landmarker.
- `src/skin.js` — hardware look (Canvas 2D, no app state).
- `src/scene.js` — Three.js platters between a static art layer and an animated overlay (controls, zones, hands).
- `src/main.js` — wiring and HUD.

The HUD shows camera fps, inference time and playback rate, so you can see how much latency the tracking adds.
