# Gremlin

A voice changer for Discord, Zoom, OBS or any app, on Windows, macOS and Linux. Built for pranking your friends.

![Gremlin with the Demon voice picked, showing the voice pads, soundboard, live waveform and Tweak sliders with pitch at -11 semitones](docs/screenshot.webp)

- **17 voices** include Huss Huss Huss, the “In this town” narrator, alongside Woman, Man, Kid, Old man, Chipmunk, Giant, Robot, Alien, Demon, Ghost, Walkie-talkie, Underwater, Cave, Wobbly, Megaphone and Normal.
- **Live sliders** control pitch, **size** (how big the person sounds, separately from how high), monotone, wobble, robot, crunch, retro, radio, muffle, tone, echo, room and volume. **Reset to default** puts everything back in one press. Double-click a single slider to reset just that one.
- **Save your own voices** as extra pads.
- **Hotkeys in any app**: Ctrl+Alt+1 to 9 switch voices while Discord has focus, Ctrl+Alt+0 is the panic button back to normal, and Ctrl+Alt+G turns the changer off and on.
- **Soundboard**: air horn, boing, ba-dum-tss, sad trombone, record scratch, crickets, whoopee cushion and applause. All synthesized, so there are no clips to license.
- **Background noise cleanup** with RNNoise, a small recurrent neural network that separates speech from fans, keyboards and traffic.
- **Record a 4-second test** to hear yourself before anyone else does.
- Keeps running in the tray when you close the window.

## Using it in Discord

1. Open Gremlin and press **Turn on my microphone**.
2. In Discord, go to **User Settings → Voice & Video** and set **Input Device** to:
   - Linux: **Gremlin Microphone**. Gremlin creates it with PipeWire (or PulseAudio), so there's nothing to install, and it disappears when Gremlin quits.
   - Windows: **CABLE Output**, after installing the free [VB-CABLE](https://vb-audio.com/Cable/).
   - macOS: **BlackHole 2ch**, after installing the free [BlackHole](https://existential.audio/blackhole/).
3. Turn off Discord's own noise suppression, which treats funny voices as noise.

Windows and macOS can't create audio devices without a signed driver, which is why those two need a one-time install. Gremlin finds the driver by itself afterwards.

## How the voice is changed

```
mic → [RNNoise] → voice core (AudioWorklet) → crunch → radio → muffle → tone → dry + echo + room
    → limiter → volume → the AudioContext renders straight into the virtual cable
```

- **Pitch and size** use TD-PSOLA, the classic technique for speech. A YIN pitch tracker reads your voice about 190 times a second. Grains are cut exactly one voice cycle apart, lined up with the previous cycle, and re-spaced for the new pitch. Each grain keeps your throat's resonances (formants), so a lower voice sounds like a bigger person, not a slowed-down tape. "Size" resamples each grain to move the formants on their own. Breath and "s" sounds have no pitch, so they keep their spacing.
- Every estimate from the pitch tracker was right on four test voices (high female, low female, male, deep male; median error 1.7 to 6.9 cents). This needed one fix: a resonance on the 3rd harmonic creates a false dip at 2/3 of the period, so a much deeper dip just beyond the first one wins.
- Size moves the formants by the amount asked (+4 → ×1.265, target ×1.26). Pitch alone leaves them at ×1.000; the previous delay-line shifter dragged them along (×1.64 at +9), which is the "chipmunk on everything" sound.
- **Huss Huss Huss** uses **Monotone** at 60% to pull voiced syllables toward 175 Hz while leaving some inflection. Speak the “huss” breaths yourself to set their rhythm. Lower Monotone for more expression or raise it for a flatter delivery.
- Latency is a fixed 50 ms, so the voice never jumps when you change settings.
- **Robot** is ring modulation, and **Retro** is bit and sample-rate reduction.
- The AudioContext renders directly to the virtual device (`AudioContext.setSinkId`). An earlier build went through an `<audio>` element, and Chrome's drift-correcting resampler there pushed the pitch 40 to 100 cents sharp under load. Measured through the real virtual mic, Chipmunk (+9 st) on a 220 Hz tone now comes out at 370.0 Hz, against a target of 369.9 Hz.
- The context starts pointed at no device, so your changed voice never comes out of your speakers by accident. **Hear myself** is a separate path.

## Run it

```bash
npm install
npm run app        # build and open
npm run app:dev    # hot reload
npm run check      # DSP checks on the real audio thread in Chrome
npm run lab -- out/ my-voice.wav   # every voice applied to a recording, as WAV, plus measurements
npm run dist       # installers into release/
```

`npm run check` measures, with known answers: pitch accuracy at ±7 and ±12 semitones, the pitch tracker on four synthetic voices with gliding pitch, formant movement for size and pitch, steady loudness on a vowel (1.00× to 1.06× across 25 ms frames), bit-exact passthrough with every slider at zero, robot sidebands, retro quantization, wobble, that all 8 sounds play without clipping, and that the heaviest settings run at 83× real time.

## Release

`git tag v0.1.0 && git push --tags` builds Windows, macOS and Linux installers on GitHub Actions and attaches them to a draft release. This is free for public repositories. The builds are unsigned, so SmartScreen and Gatekeeper will warn the first time.

## Notes

- On GNOME and KDE under Wayland, global hotkeys go through the desktop portal, and some desktops refuse them. Gremlin says so when that happens. The number keys still work while the window is focused, and the tray menu works anywhere.
- Prank kindly: some servers have rules about voice changers and soundboards.
