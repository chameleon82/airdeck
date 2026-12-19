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
- Settings (Reach, Margin, Pinch, Hints) are saved per site in the visitor's browser.

## Gestures

Everything is a **pinch** (thumb + index) on an on-screen control. The layout follows a Pioneer DJM-250MK2 mixer between two decks, in a 16:9 view.

| Control | Gesture |
|---|---|
| Platter (x2) | Pinch to grab (stops the record), rotate your hand to scratch. Release and it ramps back to speed. |
| START / STOP (x2) | Pinch to press. (A PLX-1000 has no cue button.) |
| Touch the rim (pointing finger, no pinch) | Drags the record like a finger on the edge: up to −8% the closer to the edge. Lift the finger to let go. |
| Circle a pointing finger near the centre | Spins the label: clockwise speeds the record up, anticlockwise slows it, up to ±8%. Use it with the tempo slider to match BPM. |
| Tempo slider (horizontal, above each record) | Pinch and slide, ±8% (right is faster). |
| Knobs: TRIM, HI, MID, LOW, COLOR (per channel), MASTER | Pinch, then twist your whole hand like turning a real knob (clockwise = up, about 100° for the full range). Moving the hand without twisting does nothing. Let go and re-grab to keep turning. Centre is flat; EQ fully down kills the band. COLOR is a filter: left = low-pass, right = high-pass. |
| Channel faders, crossfader | Pinch and slide. |
| SMOOTH/SHARP, REVERSE | Pinch to toggle the crossfader curve and direction. |

**Pinch precision:** a pinch is the thumb-tip to index-tip distance as a fraction of palm length, measured in MediaPipe's metric 3D landmarks, so a thumb that is merely in front of the index finger doesn't count. Each hand arms the control under its cursor (knob hit areas are generous, and an armed control is sticky, so the highlight doesn't flicker between neighbours). A grab starts when the gap is below 0.27 for two frames in a row. Once held, a grab is sticky: it follows your hand wherever it drifts (a knob only cares about the twist, not where your hand is), survives a tracking dropout of up to 0.4 s, and ignores one or two wobbly frames. It lets go at once when the fingers are clearly open (gap above 0.53), or after 3 frames in a row above 0.39, or when the fingers merely relax (above 0.31 for about a quarter of a second). A held control stops following your hand as soon as the pinch loosens, and sliders follow your palm rather than the pinch point, so opening your fingers to let go never drags the value. Sliders (tempo, channel faders, crossfader) move relative to where you grabbed, so a stray or slightly-off pinch doesn't make the value jump. Each grab is bound to the hand that made it, so you can hold two controls with two hands (for example both LO knobs) whatever order the detector lists the hands in, and if one hand drops out its grab waits for it instead of taking the other hand. **Calibrate pinch** (button at the bottom) opens a guided panel in two steps: a picture shows the pose (fingertips touching, then thumb and index wide apart), a live skeleton of your own hand shows what the camera sees with a line between the two tips, and a gauge shows your reading against the target zone. The progress bar only fills while you are in the right pose, so a wrong or wobbly pose can't spoil the result. At the end it shows where your pinched and open readings landed and the resulting grab and release thresholds, and saves them. The controls are frozen while it runs. Do this first if grabbing or releasing feels hard. The Pinch slider sets the start threshold (lower = stricter, saved in your browser) and the HUD shows each hand's live pinch value, so you can see how it reads your fingers.

**Hints:** tick Hints (on by default) to see, next to each hand's cursor, what it is doing or why nothing is happening: `CH1 LO · pinch 0.41 (needs < 0.27)` means the fingers are not close enough yet, `pinching: nothing under the cursor` means the pinch landed off every control, `holding CH1 LO` means it has the knob.

**Camera area:** the camera feed is only analysed, never drawn behind the equipment. The screen is the central part of the camera's view (20% is cut from each side by default, so the camera watches about 1.7× the screen's width and height). A hand at a screen corner is then still well inside the camera's view and its fingers aren't clipped, and a hand in the margin is still tracked but off-screen. The Margin slider (saved in your browser) sets how much extra to watch: more margin makes the corners easier but shrinks your hand's range of movement for the same screen area. Tick Camera view for a small inset with the full camera frame, a yellow box showing the screen's area, and the tracked hands; it helps with placing the camera. On phones that support it, the camera is also set to its widest zoom.

**Reach:** the distance to each hand is estimated from its apparent size in the image (palm length or width, as a fraction of the view height). Hands below the threshold turn grey with "move closer", and hands above `DEFAULT_MAX_REACH` (45%, filling the frame) turn red with "too close". Both are ignored: no grabs, no hover, no presses. Set the threshold with the Reach slider (saved in your browser). It uses a little hysteresis, so a hand at the edge doesn't flicker. The HUD shows each hand's current reach in %.

Each hand has one cursor at its aim point: a hollow white ring while the fingers are open, and a solid green dot while pinching. The control under it lights up yellow, so you can see what a pinch will grab. A pinch grabs what the hand was aiming at just before the fingers closed, and when two controls are close the nearer one wins.

The level meter in the middle shows CH1 / MASTER / CH2. Not included from the real mixer: headphone cue and mix, mic, aux, and the sound-colour FX parameter. Keys `1` / `2` toggle play on deck A / B. Each deck has a "Load" button, and both start with a built-in demo track.

## Look

The decks and mixer are drawn as hardware, in `src/skin.js`: knurled knobs with printed scales, ridged fader caps in graduated slots, LED keys and meter, and a round brushed-metal START/STOP button with a blue ring that lights while the deck plays. The static art (chassis, panel, scales, labels) is drawn once per resize onto its own canvas, and only the moving parts are redrawn each frame.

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
