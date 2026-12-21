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
- Prop it up with the front camera facing you, or lay it flat with the camera up, and keep your hands near the **virtual surface** (30 cm by default). Run Calibrate once.
- **Fullscreen survives the file chooser.** Android drops out of fullscreen whenever the file or folder chooser opens, and a page may only re-enter fullscreen from a tap. So the app remembers it wants fullscreen and landscape: as soon as the chooser closes it tries to go back, and if the browser refuses it goes back on your next tap anywhere on the screen. A small round **⛶** button in the top right corner also appears for five seconds whenever fullscreen is lost (never over the first screen or the controls), which is also the way back if you swiped out on purpose (`src/fullscreen.js`). iPhone Safari has no fullscreen for web pages, so there it does nothing.
- The intro screen scrolls and the Start button stays pinned at the bottom, so it can never end up off-screen.
- The controls (Music folder, Debug info, Hints, Calibrate, sliders) fold behind the round ☰ button at the bottom left, on every screen, so they don't cover the decks. **Debug info** turns off the line of numbers at the top left (warnings still show).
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
2. **EJECT**: poke it with a pointing finger (see *Which gesture does what*), or simply click or tap it with a mouse or finger. It is the key beside START/STOP on each deck. A big track list opens for that deck, with tracks sorted naturally and grouped by sub-folder. While it is open only the list reacts to your hands.
3. **Pinch a track** (or click or tap it) to load it into the deck. You don't need to stop the deck first: loading stops it, rewinds to the start and replaces the track. The display strip under the deck shows what is loaded; it says *loading…* while the file is decoded, flashes green with **✓ LOADED** for a moment when the new track is ready, and turns red if the file can't be played. A message at the top confirms it, and START/STOP plays it.
   Then **pinch and drag** the list to scroll it like a touch screen, use the ▲ ▼ keys to page, and pinch **CLOSE** to leave. A mouse, wheel, finger or keyboard (arrows, PageUp/PageDown, Esc) works on the list too. Keys `3` / `4` also open it for deck A / B.

**Clicking: go through the surface.** Pinching a small row is fiddly, so the way to click is to **point one finger** (index out, the other three curled, thumb tucked) and press it through the **virtual surface** (next section), like a touch screen: hover in front of the surface and aim, then go through it. The fingertip's distance is the hand's distance minus how far the index finger has curled toward the camera, so **curling just the finger** (like tapping a key, about 3 cm) and **pushing the whole hand** both click, and the click lands where the finger was aimed *before* it moved. A ring around the cursor fills over the last 3 cm before the surface and the cursor holds still when the finger is nearly through, so your aim cannot drift at the moment of the click; a ripple marks the click, and a small depth bar beside the cursor shows the fingertip against the surface line. A click needs the finger to have hovered in front of the surface for a moment (a hand that appears already through it does not click), to come back out before it can click again, and to not have swept sideways; clicks are rate-limited to one per 0.7 s. A finger's depth only counts in proportion to how much the finger visibly shortens (at least 8%), so the noisy depth reading cannot click on its own. It works for tracks in the list, the ▲ ▼ and CLOSE keys, and START/STOP, EJECT, VINYL/BEND and SMOOTH/SHARP. Knobs, faders and records are not clickable.

Notes: a pinch that is still held when the list opens or closes is ignored until you let go, so releasing EJECT can't accidentally load a track. A file that can't be decoded leaves the old track in place and says so under the deck. Tracks are decoded into memory when loaded (about 10 MB per minute of stereo audio at 44.1 kHz), so very long mixes are heavy on phones.

## Which gesture does what

Each gesture has its own job, so a hand over a deck is never ambiguous:

| Gesture | Does |
|---|---|
| **Pinch** (thumb and index) | the **tempo slider** above a deck, and the mixer's knobs, faders and crossfader (the mixer's SMOOTH/SHARP key too) |
| **Flat hand** (four fingers together, pushed toward the camera) | the **record**: slow, hold, scratch, bend (below) |
| **Pointer** (one finger out, the others curled) then a **poke** toward the camera | the **buttons**: START/STOP, EJECT, VINYL/BEND, SMOOTH/SHARP, and the track list |

**The pointer is shifted down onto the buttons.** The buttons sit at the bottom of the screen, where your hand would be half out of the camera's view and hard to track. So while a finger points over a deck, the on-screen cursor is **moved down onto that deck's button row** (by the distance from the record's centre to the buttons, about 40% of the screen height). A finger at the height of the record's centre lands on START/STOP, EJECT or VINYL/BEND depending on how far left or right it is, so you can scratch with a flat hand, turn it into a pointer *without moving your hand*, and click. Your real fingertip is drawn as a small dot joined by a dashed line to the cursor ring, and the button row is softly highlighted. The cursor slides down over about a tenth of a second when you change pose. The shift is only over a deck: over the mixer, in the track list, or with the finger already down at the buttons, the cursor is exactly your fingertip.

## Clicking: the button locks as you come in

Aim at a button while your fingertip is still in front of the surface. Within about **4 cm** of the surface the button under the cursor is **locked**: the cursor holds still on it and the click goes to that button, however your finger drifts as it curls or comes closer at an angle. The lock lets go only if your hand clearly moves away (about a tenth of the screen height), and a sweep like that never clicks. While you point over a deck, the hand is **drawn lowered onto the buttons**, so your fingertip is on the button you are aiming at.

## Touchscreen

AirDeck can be played with your fingers (or a mouse), with or without the hands. On the first screen **Touch only (no camera)** starts it without the camera and without the hand model: nothing heavy runs, so it suits a slow phone. With the camera on, touch works as well, at the same time. A touch works on the whole device:

| Touch | What it does |
|---|---|
| Tap a button | START/STOP, CUE, EJECT (opens the track list), VINYL/BEND, the time readout (remaining / elapsed), SMOOTH/SHARP, the crossfader switch |
| Drag a knob up or down | turn it (about a third of the screen height for its whole range) |
| Drag a fader, the crossfader or a tempo slider | it follows your finger from where it was: touching never makes it jump |
| Tap a tempo slider beside its cap | **left** of the cap: the tempo goes down by 0.1%; **right** of it: up by 0.1%. Each tap is one step, so it is a precise nudge on a phone; a drag still moves it freely |
| Put a finger on a record (**BEND** mode, the default) | the record keeps playing under your finger. Resting, it slows by 2%; moving your finger round **clockwise** speeds it up, **anticlockwise** slows it down, and the faster the more, in steps of **2%, 5%, 8%, 15%, 30%, 50%** (straight lines between them). The small steps, 2 to 8%, cover the slow and middle finger speeds (up to about 0.7 of the record's own speed): the comfortable range for matching BPM; 15%, 30% and 50% are for a quick spin. Hold the finger still and it goes back to the 2% slowdown; lift it and the record plays on at its tempo |
| Put a finger on a record (**VINYL** mode) | scratch: the record holds under your finger, turns as fast as your finger turns it (forwards or back), stops while you hold still, and plays on when you let go |
| Two or more fingers | one control each, at the same time |
| The track list | drag to scroll, tap a track to load it, tap CLOSE |

In touch-only mode the menu items about the hands (Detector, Surface, Calibrate, Pinch, Camera view, Margin, Hints) are hidden. Touch changes the same settings the hands do, so the two can be mixed.

## The first screen

The first screen walks through three steps: **1. Choose your music** (a button that picks the folder holding your songs, with a green tick and the number of tracks once it is found, or skip it to play the two demo loops), **2. Press Start and allow the camera** (and where to put the device and your hands), **3. Play with your hands** (a short table: load a track with EJECT, buttons, records, knobs, faders). The long list of gestures and settings is under "More about the gestures and settings". Your chosen folder is remembered for the session; after Start, EJECT on a deck opens the track list. Without a folder, a message after Start says how to add music (☰ menu → Music folder…).

## Your hands on screen

Each hand is drawn as a solid silhouette (palm, fingers, thumb) with a thin pale outline. The inside stays clear while the hand is high and greys in as it comes down to the surface. Under it falls a **shadow** that shows how high it is above the virtual surface: it starts 5 cm in front of the surface (35 cm for the default 30), faint, soft and shifted down and to the right; it tightens and darkens as the hand comes down, is dark right under the hand at the surface, and turns red as you go through it (fully red at 26 cm), except under a flat hand pressing a record, which is meant to go through. The record's own pressure ring and percentage (in BEND: pale green deepening to vivid green as you speed the record up, amber to red as you slow it, yellow when it holds its speed) are drawn on top of the hand, so the shadow never hides them; so is any control you are holding (a knob, fader, tempo slider or key). The silhouette is semi-transparent so the controls under it stay readable.

## Touching the records

The flat-hand test only runs **over a record**, and never while your thumb and index are pinching, so over the mixer a pinch works the same whether your other fingers are straight or curled. A record only reacts to a **flat hand**: the four fingers (index, middle, ring, little finger) extended and held together, like a palm laid on a real platter. The touch point is **between the index and middle fingertips** (the pair a DJ presses a record with), and it has to be over the record. "Together" is measured as the average gap between neighbouring fingertips relative to the palm width (in the image plane, because fingertip depth is the noisiest part of hand tracking); the default limit is 0.55 until Calibrate learns yours. A fist, a pointing finger, spread fingers or a two-finger pinch do nothing to a record (the pinch still works for every other control).

**Depth is pressure.** The record uses the same virtual surface: a flat hand in front of it just hovers, and the record is touched only when your hand is pushed **toward the camera through** it. Pressure grows over the next **4 cm** (at a 30 cm surface: 30 cm = 0%, 26 cm = 100%), so only a few centimetres matter, and the closer you push, the more it does. A ring around the record shows the pressure, with the percentage inside it.

**Each deck has a mode key** (left of START/STOP; poke it with a pointing finger, or click or tap it):

| Mode | A light touch | Pressing harder | Moving your hand |
|---|---|---|---|
| **BEND** (default, LED off) | the nudge is at most **±8%**, scaled by pressure | the effect grows with pressure; the record is never held | a resting hand **slows** the record (−8% at full pressure); **sweeping clockwise around the record speeds it up**: at half the record's own speed it is neutral, at its own speed (about 33 rpm, only a few cm of hand movement per second) you get the full +8%; sweeping anticlockwise slows it |
| **VINYL** (LED on) | the record drags and slows, more the harder you press | past about **45%** pressure it is **held to your hand**: now turning your hand turns the record, forwards and backwards (scratch), and a still hand stops it | the held record follows your hand's angle exactly; ease off below about 30% and it spins back up |

**If nothing happens, the hint label next to your hand says why** (keep Hints ticked). Over a record it reads one of: `straighten your four fingers (they look curled)`, `put your four fingers together (gap 0.71, needs under 0.55)` with your measured number, `fingers together ✓ · push 3.4 cm closer to the camera to touch`, or, once you touch, `DECK A bending its speed · pressure 54%`. Your four fingertips are also drawn as dots: **green** when they count as a flat hand, **amber** when they don't. If the hand is grey ("move closer") or red ("too close") it is outside the distance band and is ignored; run Calibrate so the surface is where your hand really rests.

Releasing, or lifting your hand, lets go at once (a held record survives one or two lost camera frames). For the next **0.8 s** after a hand leaves a record, a loosely closing hand can't grab a control (relaxing fingers look like a pinch, and would otherwise drag the channel fader or a knob you pass over); open your fingers once and pinch again. The hint label next to your hand says what it is doing, for example `DECK A bending its speed · pressure 54%` or `DECK A holding it: turn your hand to scratch · pressure 82%`.

**Reset calibration** (menu) forgets everything calibration measured and goes back to the built-in defaults (the page reloads). The pinch value in the top-left line shows `0.31 (raw 0.24)` when a hand's calibration rescales it. A hand is never rescaled by more than about a third.

**Calibrate** (menu) now measures **both hands**: flat hands for the surface, a pinch and a wide-open hand, a twist, and a pointer click, one hold per hand (if only one hand shows up for 10 s, one is enough). The left and the right hand are stored separately (they read differently to the camera: size, pinch, finger gap, wrist twist) and each hand's readings are rescaled so the shared thresholds suit both. The click step learns how far your fingertip has to curl to count.

**Slider accuracy.** The tempo slider, the channel faders and the crossfader are relative (grabbing one never moves it, wherever your pinch lands: a volume does not jump when you take hold of it) and their accuracy follows your hand's distance from the camera: at the virtual surface or closer a slider follows your hand **one-to-one**; the farther in front of the surface your hand is, the less of its movement counts, down to **10%** at the far edge (8 cm in front of the surface). So pull your hand back for a small correction and push it forward for a big sweep.

**Crossfader switch.** A small round switch right above the crossfader turns the crossfader off and on (pinch it or point and click it, or click it with a mouse). Green = on. Off, the crossfader's cap is dimmed and cannot be grabbed, and **both channels play at their own volume faders** whatever the crossfader position, for sets where you mix with the faders only. The setting is not saved between visits (it starts on).

**A fast push still clicks.** You can lock a button and wait for the right moment, then push as fast as you like: a finger that was hovering over a button keeps counting as a pointer for 0.3 s after the camera loses the pose (a fast push blurs it), and a push so quick and deep that the hand jumps straight into the red "too close" zone still clicks, because the hand was hovering a moment before. A hand that simply appears too close, without having hovered, still does nothing. Pushing forward also slides your hand sideways a little, so once the fingertip is within 2 cm of the surface the locked button holds on until the hand has moved about 15% of the screen height away from it (10% before that); a real sweep across the screen still is not a click.

**CUE.** Each deck has a **CUE** key between its VINYL / BEND key and START/STOP. Click it (point and curl your fingertip, or click it with a mouse or tap) to **stop the deck and send the track back to its start**, ready to play again from the top. It is a click-only key, like START/STOP and EJECT: a pinch does nothing to it. The cue point is the start of the track for now.

**Centre display.** The middle of the mixer shows the level meter, or — choose **Centre → Waveforms** in the menu (or press **W**) — both tracks' waveforms running vertically past a playhead line: deck A (blue) on the left, deck B (amber) on the right, what is coming above the line and what has played, dimmer, below it (six seconds in all). Peaks that line up across the two columns are in time with each other, so you can match two tracks by eye as well as by ear; moving the tempo slider changes how fast a track runs past. The choice is saved in your browser. **Beat lines** cross each column on every beat (stronger on every fourth), like the grids in Pioneer and other DJ software. The time scale is real time, so a deck playing faster runs past faster and its lines are closer together: when two decks have the same BPM their lines are the same distance apart, and when they are in phase the lines meet across the two columns. For your own files the grid comes from the same analysis as the BPM (`src/bpm.js`: the tempo to a hundredth and where a beat falls, within about 20 ms); it is a guess on loose music, and which line is the first of a bar is a guess too. The demo loops have exact grids. The lines go with the **BPM** setting: switch BPM off and the waveforms show without lines. The overview is computed when a track loads (`src/waveform.js`, one value per 10 ms).

**Cover art.** When you load a track, its cover picture goes onto the record's label and turns with it (a white notch stays on it so you can still see the angle). The picture comes from the file itself: the ID3 tag of an MP3, the picture block of a FLAC, or the cover of an M4A (`src/cover.js`; only the start of the file is read). A file with no picture leaves the label as it is (orange-red), and the demo loops have none. There is no popup when a track loads (the deck's display shows it, and the record's label shows its cover); the debug line (menu → Debug info) ends with what happened to the cover for a few seconds: `cover found (jpeg, 212 KB)` or `no cover: ID3v2.3 tag with 6 frames (TIT2 TPE1 …) but no picture`, so you can see why a file shows none.

**BPM.** Under each tempo slider the amber readout shows the tempo change and, next to it, the track's BPM at that speed: `+2.3%  ·  ~126.9 BPM`. The demo loops are exact (120 and 126); for your own files the BPM is an **estimate** (marked `~`), made when the track loads from the loudness peaks of up to a minute of audio (`src/bpm.js`): it is accurate for a steady dance beat, but on loose or acoustic music it may be off, or half or double. Tick or untick **BPM** in the menu to show or hide it (saved in your browser) — switched off, only the percentage is shown, for DJs who work by ear.

**Holding a pinch.** Once a pinch is captured, only that hand's own thumb-index gap decides when it ends, and only a clear, lasting opening does. The held pinch uses the smaller of the 3D gap and the gap in the image (rotating your hand inflates the 3D one, which is what used to drop pinches in some hand angles); a single frame can never let go (two frames in a row for a clearly open hand, three for a borderline one); and a hand the camera misses is waited for for 0.4 s (0.6 s for knobs). A **new** pinch may also start on the image gap when the 3D gap is only a little over the limit (up to 1.5 times), for the same rotated-hand reason. The cost is that letting go takes one frame longer to register.

**Loose pinches.** With the other fingers straight, thumb and index tips rest a little further apart, so such a pinch reads higher than one with the other fingers curled, and sits closer to the fixed release thresholds. So each grab remembers how tight its own pinch is (its lowest reading) and lets go only when the reading rises well above *that*: about 0.22 above it, or the fixed 0.39 if that is higher. A firm pinch behaves as before; a loose one gets room for the natural wobble. Opening the hand clearly (the reading about 1.35 times the release level) still lets go at once.

**Camera view over the buttons.** The camera view (menu → Camera view) sits in the bottom-right corner, on top of part of deck B. While one of your hands (its cursor, its touch point or its index fingertip) is over it, or within a few centimetres of it, it fades almost out so the buttons under it show and work as usual; it comes back when the hand leaves. It also lets mouse clicks and taps through.

**Nothing plays by itself, and tracks end.** AirDeck starts silent: the two demo loops are loaded but stopped until you press START/STOP. When a track plays to its end it **stops and goes back to the beginning**, ready to play again (it does not loop); scratching backwards past the start stops at the start.

**Time readout.** Under each deck's key row a small readout shows how much of the track is left (`REMAIN -3:12`, turning red in the last 30 seconds). Click it (point and click, pinch, mouse or tap) to switch to how much has played (`ELAPSED 1:45`) and back. It is track time, not corrected for the tempo slider.

**The track list remembers.** When you open the list with EJECT it **scrolls to the track loaded in that deck** (in the middle of the view, marked ▶ in green). Tracks you have **already played this session** are a **grey band** with grey text and a ✓ instead of their number, so you don't play them twice. A track counts as played once **30 seconds** of it have actually been listened to (half of it, for a track shorter than a minute): playing forward counts, jumps, scratching to a position and a paused deck do not, and loading another track starts the count again. It is remembered until you close or reload the page, and re-choosing the same folder keeps it.

**Which version am I looking at?** The first screen ends with `version: …` and the top-left debug line starts with it (`src/version.js`). If it is not the newest, the browser is showing cached files: hard-refresh (Ctrl+Shift+R, or clear the site data on a phone). A site served by GitHub Pages only changes after you push to GitHub, and Pages itself can take a minute or two.

**Choosing a track.** The moment you pick a new track the deck **stops**; the old track no longer plays on while the new one is read and decoded (a few seconds for a long file). The display says `loading …`, and the new track waits at its start for START/STOP. If a file can't be read the deck stays stopped with the old track still loaded, and a message says why.

**Turning a phone or tablet.** The equipment has the shape of the camera picture (16:9 for most cameras), as large as fits the window. After you turn the device (or fold or unfold a phone like the Galaxy Z TriFold) the page refits on the window change, on the orientation change and on the camera picture changing shape, and checks again every frame. If the camera is still sending the picture for the other way up (a 9:16 portrait picture in a landscape window), the equipment is drawn 16:9 in a landscape window instead of 9:16, and the camera is asked for a picture of the window's shape, which then fixes the hand mapping too (`src/fit.js`).

**Why did it let go?** With Hints ticked, a line at the top says why the last grab ended, for four seconds: `fingers opened (0.52, lets go above 0.40)`, `pinch relaxed`, `hand out of range (45 cm)` or `the camera lost the hand`. If a control keeps slipping away, that tells which it is.

## Gestures

Everything is a **pinch** (thumb + index) on an on-screen control. The layout follows a Pioneer DJM-250MK2 mixer between two decks, in a 16:9 view.

| Control | Gesture |
|---|---|
| Record (x2): **flat hand** | Lay a flat hand on the record: **four fingers extended and together**, with your hand pushed a few centimetres toward the camera. A two-finger pinch no longer touches records. What it does depends on the deck's mode (see below). |
| START / STOP, EJECT, VINYL/BEND (x2) | **Point and poke** (see below), or click or tap. A pinch does not press them. (A PLX-1000 has no cue button.) |
| Tempo slider (horizontal, above each record) | Pinch and slide, ±8% (right is faster). |
| Knobs: TRIM, HI, MID, LOW, COLOR (per channel) | Pinch, then twist your whole hand like turning a real knob (clockwise = up, about 100° for the full range). Moving the hand without twisting does nothing. Let go and re-grab to keep turning. Centre is flat; EQ fully down kills the band. COLOR is a filter: left = low-pass, right = high-pass. |
| Channel faders, crossfader | Pinch and slide. |
| SMOOTH/SHARP | Pinch or poke to toggle the crossfader curve. |

**Pinch precision:** a pinch is the thumb-tip to index-tip distance as a fraction of palm length, measured in MediaPipe's metric 3D landmarks, so a thumb that is merely in front of the index finger doesn't count. Each hand arms the control under its cursor (knob hit areas are generous, and an armed control is sticky, so the highlight doesn't flicker between neighbours). A grab starts when the gap is below 0.27 for two frames in a row. Once held, a grab is sticky: it follows your hand wherever it drifts (a knob only cares about the twist, not where your hand is), survives a tracking dropout of up to 0.4 s, and ignores one or two wobbly frames. It lets go at once when the fingers are clearly open (gap above 0.53), or after 3 frames in a row above 0.39, or when the fingers merely relax (above 0.31 for about a quarter of a second). A held control stops following your hand as soon as the pinch loosens, and sliders follow your palm rather than the pinch point, so opening your fingers to let go never drags the value. Sliders (tempo, channel faders, crossfader) move relative to where you grabbed, so a stray or slightly-off pinch doesn't make the value jump. Each grab is bound to the hand that made it, so you can hold two controls with two hands (for example both LO knobs) whatever order the detector lists the hands in, and if one hand drops out its grab waits for it instead of taking the other hand. **Calibrate** (button at the bottom) opens a guided panel with five steps, each with a picture of the pose, a live skeleton of your own hand and a gauge: (1) **Distance**: hold **both flat hands** (four fingers straight and together) still where you would normally play. That spot becomes the **virtual surface** (a record is touched, and a finger clicks, by going through it), and the same moment measures how "together" *your* flat hand looks, so the four-fingers limit fits your hand instead of an average one. (2) **Pinch**: touch thumb and index tips together, with both hands. (3) **Open**: spread them wide. Together these set your personal grab and release thresholds. (4) **Twist**: keep pinching and turn your hands left and right as far as is comfortable; a knob's full range is set to about 80% of that, so it matches your wrist. (5) **Click**: point one finger on each hand and curl just the fingertip toward the camera and back, twice; half of your typical curl becomes the shortening that counts as a click. The progress bar only fills while you are in the right pose, so a wrong or wobbly pose can't spoil the result. At the end it summarises what it set, and it saves everything in your browser. The controls are frozen while it runs. Do this first if grabbing, releasing or turning knobs feels off. The Pinch slider sets the start threshold (lower = stricter, saved in your browser) and the HUD shows each hand's live pinch value, so you can see how it reads your fingers.

**Hints:** tick Hints (on by default) to see, next to each hand's cursor, what it is doing or why nothing is happening: `CH1 LO · pinch 0.41 (needs < 0.27)` means the fingers are not close enough yet, `pinching: nothing under the cursor` means the pinch landed off every control, `holding CH1 LO` means it has the knob.

**Camera area:** the camera feed is only analysed, never drawn behind the equipment. The screen is the central part of the camera's view (20% is cut from each side by default, so the camera watches about 1.7× the screen's width and height). A hand at a screen corner is then still well inside the camera's view and its fingers aren't clipped, and a hand in the margin is still tracked but off-screen. The Margin slider (saved in your browser) sets how much extra to watch: more margin makes the corners easier but shrinks your hand's range of movement for the same screen area. Tick Camera view for a small inset with the full camera frame, a yellow box showing the screen's area, and the tracked hands; it helps with placing the camera. On phones that support it, the camera is also set to its widest zoom.

**The virtual surface.** The whole device works against one invisible plane at a locked distance from the camera, **30 cm** by default (the **Surface** setting in the menu shows and changes the number; it sets the scale of every "few centimetres" below). Calibrate's first step puts it where you hold a flat hand. In front of the surface (farther from the camera) you hover and aim; through it you click and press. A hand farther than 8 cm in front of it turns **grey** ("move closer (41 cm)"), closer than 5 cm behind it **red** ("too close"), and both are ignored. Each hand's distance is estimated from its apparent size (palm length or width as a fraction of the camera frame height) in the locked scale, so the calibrated hand is exactly at the surface. The HUD shows the surface and each hand's distance, and the pointer's depth bar shows the fingertip against the surface line.

Each hand has one cursor at its aim point: a hollow white ring while the fingers are open, and a solid green dot while pinching. The control under it lights up yellow, so you can see what a pinch will grab. A pinch grabs what the hand was aiming at just before the fingers closed, and when two controls are close the nearer one wins.

The level meter in the middle shows channel 1, the output and channel 2. The mixer is symmetric about its centre line (channel 1 mirrors channel 2) and has no master knob: the output level is fixed. Not included from the real mixer: master level, headphone cue and mix, mic, aux, and the sound-colour FX parameter. Keys `1` / `2` toggle play on deck A / B. Each deck has a "Load" button, and both start with a built-in demo track.

## Look

The whole thing is drawn as one all-in-one device, in `src/skin.js`: a single brushed-metal chassis with the left deck, the mixer face plate and the right deck set side by side and divided by seams, so there is no wasted space between them and the records can be as large as possible. The mixer is kept as narrow as its controls allow: knurled knobs with printed scales, ridged fader caps in graduated slots, LED keys and meter, and a round brushed-metal START/STOP button with a blue ring that lights while the deck plays. The static art (chassis, panel, scales, labels) is drawn once per resize onto its own canvas, and only the moving parts are redrawn each frame.

## Layout

- `src/gestures.js` — pure logic: layout, control hit-testing, One Euro filter, pinch hysteresis, jog angle → playback rate. Unit-tested.
- `src/mixer.js` — pure mixer model (EQ dB mapping, crossfader curve, fader taper). Unit-tested.
- `src/deck-worklet.js` — AudioWorklet with a fractional read head (forward and reverse) and rate smoothing.
- `src/audio.js` — two decks, mixer graph (3-band EQ, faders, crossfader), demo tracks, file loading.
- `src/waveform.js` — the waveform overview of a loaded track (for the centre display).
- `src/fit.js` — the stage's size for the window and the camera picture (turned devices).
- `src/touch.js` — touchscreen and mouse control of the buttons, knobs, sliders and records.
- `src/overlap.js` — is a hand over the camera view (so it can fade away and show the buttons under it).
- `src/cover.js` — cover art from MP3 (ID3), FLAC and M4A files.
- `src/bpm.js` — tempo estimate for a loaded track (onset curve + autocorrelation).
- `src/hands.js` — webcam + MediaPipe Hand Landmarker.
- `src/skin.js` — hardware look (Canvas 2D, no app state).
- `src/scene.js` — Three.js platters between a static art layer and an animated overlay (controls, zones, hands).
- `src/main.js` — wiring and HUD.

The HUD shows camera fps, inference time and playback rate, so you can see how much latency the tracking adds.
