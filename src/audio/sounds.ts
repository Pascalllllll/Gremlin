// Every sound is synthesized on the spot from oscillators and noise, so there are no clips to
// license and nothing to download. Each one plays into the same bus as your voice.

export type SoundId = "airhorn" | "boing" | "rimshot" | "trombone" | "scratch" | "crickets" | "whoopee" | "applause";

type Sound = { id: SoundId; name: string; play(ctx: AudioContext, out: AudioNode): void };

function noiseBuffer(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

function env(ctx: BaseAudioContext, at: number, attack: number, hold: number, release: number, peak = 1): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(peak, at + attack);
  g.gain.setValueAtTime(peak, at + attack + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + hold + release);
  return g;
}

export const SOUNDS: Sound[] = [
  {
    id: "airhorn",
    name: "Air horn",
    play(ctx, out) {
      const t = ctx.currentTime;
      const blasts: [number, number][] = [[0, 0.16], [0.22, 0.16], [0.44, 0.9]];
      for (const [start, len] of blasts) {
        const g = env(ctx, t + start, 0.01, len, 0.12, 0.22);
        const shape = ctx.createWaveShaper();
        shape.curve = Float32Array.from({ length: 512 }, (_, i) => Math.tanh(((i / 511) * 2 - 1) * 4));
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = 1400;
        bp.Q.value = 0.6;
        for (const f of [466, 470, 587, 698]) {
          const o = ctx.createOscillator();
          o.type = "sawtooth";
          o.frequency.setValueAtTime(f * 0.94, t + start);
          o.frequency.linearRampToValueAtTime(f, t + start + 0.04);
          o.connect(shape);
          o.start(t + start);
          o.stop(t + start + len + 0.2);
        }
        shape.connect(bp).connect(g).connect(out);
      }
    },
  },
  {
    id: "boing",
    name: "Boing",
    play(ctx, out) {
      const t = ctx.currentTime;
      const o = ctx.createOscillator();
      o.type = "triangle";
      o.frequency.setValueAtTime(110, t);
      o.frequency.exponentialRampToValueAtTime(520, t + 0.08);
      o.frequency.exponentialRampToValueAtTime(180, t + 0.7);
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 22;
      const depth = ctx.createGain();
      depth.gain.setValueAtTime(60, t);
      depth.gain.exponentialRampToValueAtTime(1, t + 0.7);
      lfo.connect(depth).connect(o.frequency);
      const g = env(ctx, t, 0.005, 0.05, 0.7, 0.5);
      o.connect(g).connect(out);
      o.start(t);
      lfo.start(t);
      o.stop(t + 0.8);
      lfo.stop(t + 0.8);
    },
  },
  {
    id: "rimshot",
    name: "Ba-dum-tss",
    play(ctx, out) {
      const t = ctx.currentTime;
      const tom = (at: number, f: number) => {
        const o = ctx.createOscillator();
        o.frequency.setValueAtTime(f, at);
        o.frequency.exponentialRampToValueAtTime(f * 0.5, at + 0.25);
        const g = env(ctx, at, 0.002, 0.02, 0.25, 0.7);
        o.connect(g).connect(out);
        o.start(at);
        o.stop(at + 0.3);
      };
      tom(t, 190);
      tom(t + 0.16, 140);
      const n = ctx.createBufferSource();
      n.buffer = noiseBuffer(ctx, 1.4);
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 6500;
      const g = env(ctx, t + 0.42, 0.002, 0.05, 1.1, 0.4);
      n.connect(hp).connect(g).connect(out);
      n.start(t + 0.42);
    },
  },
  {
    id: "trombone",
    name: "Sad trombone",
    play(ctx, out) {
      const t = ctx.currentTime;
      const notes: [number, number][] = [[293.7, 0.42], [277.2, 0.42], [261.6, 0.42], [246.9, 1.3]];
      let at = t;
      for (const [f, len] of notes) {
        const o = ctx.createOscillator();
        o.type = "sawtooth";
        o.frequency.value = f;
        if (len > 1) {
          const lfo = ctx.createOscillator();
          lfo.frequency.value = 5.5;
          const d = ctx.createGain();
          d.gain.value = 6;
          lfo.connect(d).connect(o.frequency);
          lfo.start(at);
          lfo.stop(at + len);
        }
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.Q.value = 6;
        lp.frequency.setValueAtTime(400, at);
        lp.frequency.linearRampToValueAtTime(1500, at + 0.12);
        lp.frequency.linearRampToValueAtTime(600, at + len);
        const g = env(ctx, at, 0.03, len - 0.15, 0.12, 0.3);
        o.connect(lp).connect(g).connect(out);
        o.start(at);
        o.stop(at + len + 0.05);
        at += len;
      }
    },
  },
  {
    id: "scratch",
    name: "Record scratch",
    play(ctx, out) {
      const t = ctx.currentTime;
      const n = ctx.createBufferSource();
      n.buffer = noiseBuffer(ctx, 0.6);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.value = 4;
      bp.frequency.setValueAtTime(400, t);
      bp.frequency.exponentialRampToValueAtTime(3000, t + 0.12);
      bp.frequency.exponentialRampToValueAtTime(600, t + 0.28);
      bp.frequency.exponentialRampToValueAtTime(2400, t + 0.45);
      const g = env(ctx, t, 0.01, 0.4, 0.12, 1.1);
      n.connect(bp).connect(g).connect(out);
      n.start(t);
    },
  },
  {
    id: "crickets",
    name: "Crickets",
    play(ctx, out) {
      const t = ctx.currentTime;
      for (let chirp = 0; chirp < 6; chirp++) {
        const at = t + chirp * 0.42 + (chirp % 2) * 0.05;
        for (let p = 0; p < 3; p++) {
          const o = ctx.createOscillator();
          o.frequency.value = 4400 + (chirp % 3) * 120;
          const g = env(ctx, at + p * 0.045, 0.004, 0.012, 0.02, 0.12);
          o.connect(g).connect(out);
          o.start(at + p * 0.045);
          o.stop(at + p * 0.045 + 0.05);
        }
      }
    },
  },
  {
    id: "whoopee",
    name: "Whoopee cushion",
    play(ctx, out) {
      const t = ctx.currentTime;
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.frequency.setValueAtTime(95, t);
      o.frequency.linearRampToValueAtTime(70, t + 0.6);
      // Random flutter is what makes it sound like rubber instead of a synth.
      const flutter = ctx.createBufferSource();
      flutter.buffer = noiseBuffer(ctx, 0.8);
      const fl = ctx.createBiquadFilter();
      fl.type = "lowpass";
      fl.frequency.value = 40;
      const depth = ctx.createGain();
      depth.gain.value = 260;
      flutter.connect(fl).connect(depth).connect(o.frequency);
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 700;
      const g = env(ctx, t, 0.02, 0.45, 0.2, 0.55);
      o.connect(lp).connect(g).connect(out);
      o.start(t);
      flutter.start(t);
      o.stop(t + 0.75);
    },
  },
  {
    id: "applause",
    name: "Applause",
    play(ctx, out) {
      const t = ctx.currentTime;
      const buf = noiseBuffer(ctx, 0.05);
      for (let i = 0; i < 140; i++) {
        const at = t + Math.random() * 2.4;
        const n = ctx.createBufferSource();
        n.buffer = buf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = 900 + Math.random() * 1800;
        bp.Q.value = 1.4;
        const fade = Math.min(1, (2.6 - (at - t)) / 1.2);
        const g = env(ctx, at, 0.001, 0.004, 0.03, 0.35 * fade);
        n.connect(bp).connect(g).connect(out);
        n.start(at);
      }
    },
  },
];
