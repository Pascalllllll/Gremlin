// Gremlin's voice core, running on the audio thread in 128-sample blocks.
//
// Pitch and formant: TD-PSOLA (pitch-synchronous overlap-add, Moulines & Charpentier, 1990).
//  1. Track the voice's pitch with YIN (de Cheveigné & Kawahara, 2002) about 190 times a second,
//     on a 12 kHz copy so it stays cheap.
//  2. Lay analysis marks one voice period apart, nudging each so its waveform lines up with the
//     previous one. Each grain is then exactly one glottal cycle, cut in phase.
//  3. Lay synthesis marks period/ratio apart and overlap-add a Hann-windowed grain at each. Closer
//     marks mean higher pitch; the grain's own shape (the throat's resonances) is untouched.
//  4. Formant ("voice size") is separate: each grain is resampled before it's added, which moves
//     the resonances without moving the pitch. Up sounds smaller, down sounds bigger.
// Unvoiced sounds (s, f, breath) have no pitch, so they pass at their own spacing and only get the
// formant change. Latency is fixed at 50 ms so the voice never jumps when settings change.
//
// Robot: ring modulation, multiplying the voice by a low sine so every harmonic splits into a
// metallic pair. Retro: fewer bits and a held sample rate, the sound of an old game console.

const SIZE = 1 << 16;
const MASK = SIZE - 1;
const HOP = 256; // input samples between pitch estimates
const DEC = 4; // pitch tracking runs at sampleRate / 4
const YW = 256; // YIN window, decimated samples
const R_MAX = 1440; // furthest a grain reads from its mark, input samples (30 ms at 48 kHz)
const H_MAX = 960; // widest a grain spreads around its mark, output samples (20 ms)
const LATENCY = R_MAX + H_MAX;
const UNVOICED_T = 480;
const MONOTONE_HZ = 175;

class Voice extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "pitch", defaultValue: 0, minValue: -24, maxValue: 24, automationRate: "k-rate" }, // semitones
      { name: "formant", defaultValue: 0, minValue: -12, maxValue: 12, automationRate: "k-rate" }, // semitones
      { name: "pitchCenter", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      { name: "monotone", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      { name: "wobble", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      { name: "robot", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      { name: "crush", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
    ];
  }

  constructor() {
    super();
    this.x = new Float32Array(SIZE); // input
    this.acc = new Float32Array(SIZE); // overlap-add sum
    this.wsum = new Float32Array(SIZE); // sum of window weights, for normalizing
    this.w = 0; // samples written

    // Pitch tracking on a low-passed, decimated copy.
    this.d = new Float32Array(4096);
    this.dw = 0;
    this.lpState = 0;
    this.lpA = 1 - Math.exp((-2 * Math.PI * 2400) / sampleRate);
    this.nextHop = HOP * 8;
    this.periods = new Float32Array(1024); // per hop: period in input samples, 0 = unvoiced
    this.cmnd = new Float32Array(Math.ceil(sampleRate / DEC / 60) + 4);
    this.tauMin = Math.floor(sampleRate / DEC / 520);
    this.tauMax = Math.ceil(sampleRate / DEC / 65);
    // A YIN window compares samples up to tauMax apart, so its estimate describes the middle of that span.
    this.centre = ((YW + this.tauMax) / 2) * DEC;
    this.prevT = 0;
    this.prevAt = -1e9;
    this.registerShift = 0; // semitones from the speaker's average pitch to the narrator's
    this.voicedHops = 0;
    this.registerHops = Math.round((2 * sampleRate) / HOP);

    // Analysis marks.
    this.markPos = new Float64Array(512);
    this.markT = new Float32Array(512);
    this.markVoiced = new Uint8Array(512);
    this.markCount = 0;
    this.lastMark = 0;
    this.lastVoiced = false;
    this.cursor = 0; // oldest mark still useful

    this.nextSyn = 0;
    this.wobblePhase = 0;
    this.ratio = 1;
    this.phi = 1;
    this.mix = 0; // 0 = dry (no shift), 1 = shifted; crossfades over 10 ms
    this.ringPhase = 0;
    this.hold = 0;
    this.holdCount = 0;
  }

  /** Period in input samples at absolute time t, from the nearest pitch estimate. 0 if unvoiced. */
  periodAt(t) {
    const k = Math.round((t + this.centre - HOP * 8) / HOP);
    if (k < 0) return 0;
    return this.periods[k & 1023];
  }

  track() {
    // YIN cumulative-mean-normalised difference on the last YW + tauMax decimated samples.
    const d = this.d;
    const end = this.dw;
    const start = end - YW - this.tauMax;
    const cm = this.cmnd;
    let energy = 0;
    for (let i = 0; i < YW; i++) {
      const v = d[(start + i) & 4095];
      energy += v * v;
    }
    let period = 0;
    if (energy / YW > 1e-6) {
      let run = 0;
      cm[0] = 1;
      let best = -1;
      for (let tau = 1; tau <= this.tauMax; tau++) {
        let s = 0;
        for (let i = 0; i < YW; i += 1) {
          const a = d[(start + i) & 4095] - d[(start + i + tau) & 4095];
          s += a * a;
        }
        run += s;
        cm[tau] = (s * tau) / (run || 1);
      }
      // First dip under 0.25, as in the YIN paper; failing that, the deepest dip if it's clearly
      // periodic. Breathy and noisy voices rarely reach the strict threshold.
      let minTau = this.tauMin;
      for (let tau = this.tauMin; tau < this.tauMax; tau++) {
        if (cm[tau] < cm[minTau]) minTau = tau;
        if (best < 0 && cm[tau] < 0.25) {
          while (tau + 1 < this.tauMax && cm[tau + 1] < cm[tau]) tau++;
          best = tau;
        }
      }
      if (best < 0 && cm[minTau] < 0.4) best = minTau;
      // A resonance sitting on the 3rd harmonic makes a false dip at 2/3 of the period. The true
      // period is then a much deeper dip a little further on (but not the plain double, which is
      // always about as deep and would drop the voice an octave).
      if (best > 0) {
        const reach = Math.min(this.tauMax - 1, Math.floor(best * 1.8));
        for (let tau = best + 2; tau <= reach; tau++) {
          if (cm[tau] < cm[best] * 0.45 && cm[tau] <= cm[tau - 1] && cm[tau] <= cm[tau + 1]) best = tau;
        }
      }
      if (best > 0) {
        const l = cm[best - 1];
        const c = cm[best];
        const r = cm[best + 1];
        const shift = (l - r) / (2 * (l - 2 * c + r) || 1);
        period = (best + Math.max(-1, Math.min(1, shift))) * DEC;
        // Octave errors are YIN's main failure; prefer the reading closest to the last one.
        if (this.prevT && this.w - this.prevAt < sampleRate * 0.05) {
          const cands = [period, period * 2, period / 2];
          period = cands.reduce((a, b) => (Math.abs(Math.log2(b / this.prevT)) < Math.abs(Math.log2(a / this.prevT)) ? b : a));
        }
        // Learn the register from voiced frames only. Start fresh after a long pause so a
        // new speaker gets the right register on their first phrase.
        if (this.w - this.prevAt > 2 * sampleRate) this.voicedHops = 0;
        this.voicedHops = Math.min(this.voicedHops + 1, this.registerHops);
        const shiftToCenter = 12 * Math.log2((MONOTONE_HZ * period) / sampleRate);
        this.registerShift += (shiftToCenter - this.registerShift) / this.voicedHops;
        this.prevT = period;
        this.prevAt = this.w;
      }
    }
    const k = Math.round((this.w - HOP * 8) / HOP);
    this.periods[k & 1023] = period;
  }

  pushMark(pos, T, voiced) {
    const i = this.markCount & 511;
    this.markPos[i] = pos;
    this.markT[i] = T;
    this.markVoiced[i] = voiced ? 1 : 0;
    this.markCount++;
    if (this.markCount - this.cursor > 500) this.cursor = this.markCount - 500;
  }

  placeMarks(limit) {
    const x = this.x;
    for (;;) {
      const T0 = this.periodAt(this.lastMark);
      const voiced = T0 > 0;
      const T = voiced ? T0 : UNVOICED_T;
      let cand = this.lastMark + T;
      if (cand > limit) break;
      if (voiced && this.lastVoiced) {
        // Slide the mark up to a sixth of a period so its cycle lines up with the previous one.
        const span = Math.floor(T / 6);
        const half = Math.floor(T / 2);
        let best = 0;
        let bestS = -Infinity;
        const p0 = Math.floor(this.lastMark);
        const c0 = Math.floor(cand);
        for (let o = -span; o <= span; o += 2) {
          let s = 0;
          for (let k = -half; k <= half; k += 3) s += x[(c0 + o + k) & MASK] * x[(p0 + k) & MASK];
          if (s > bestS) {
            bestS = s;
            best = o;
          }
        }
        if (cand + best <= limit) cand += best;
      }
      this.pushMark(cand, T, voiced);
      this.lastMark = cand;
      this.lastVoiced = voiced;
    }
  }

  nearestMark(t) {
    let i = this.cursor;
    const n = this.markCount;
    if (i >= n) return -1;
    while (i + 1 < n && Math.abs(this.markPos[(i + 1) & 511] - t) <= Math.abs(this.markPos[i & 511] - t)) i++;
    // Marks behind the synthesis point by more than a few periods are never needed again.
    while (this.cursor < i - 4) this.cursor++;
    return i & 511;
  }

  synthesize(limit, semis, formant, pitchCenter, monotone, wobble) {
    const x = this.x;
    const acc = this.acc;
    const ws = this.wsum;
    const targetPhi = Math.pow(2, formant / 12);
    const centerShift = pitchCenter * this.registerShift;
    while (this.nextSyn <= limit) {
      const m = this.nearestMark(this.nextSyn);
      if (m < 0) break;
      const Ta = this.markT[m];
      const voiced = this.markVoiced[m] === 1;
      const vib = wobble * 1.4 * Math.sin(this.wobblePhase);
      // Transpose the phrase together, then flatten individual notes only as requested.
      const noteShift = monotone > 0 && voiced ? 12 * Math.log2((MONOTONE_HZ * Ta) / sampleRate) : 0;
      const correction = voiced ? centerShift + monotone * (noteShift - centerShift) : 0;
      const target = Math.pow(2, (semis + correction + vib) / 12);
      // Glide toward new settings over a few grains instead of jumping.
      this.ratio += (target - this.ratio) * 0.35;
      this.phi += (targetPhi - this.phi) * 0.35;
      const ratio = voiced ? this.ratio : 1;
      const phi = this.phi;
      const Ts = Ta / ratio;
      // Exactly two source cycles per grain. Wider grains would carry the old pitch along with them.
      const h = Math.max(8, Math.min(H_MAX, R_MAX / phi, Ta / phi));
      const centre = this.markPos[m];
      const s0 = Math.round(this.nextSyn);
      const hi = Math.floor(h);
      for (let j = -hi; j <= hi; j++) {
        const g = 0.5 + 0.5 * Math.cos((Math.PI * j) / h);
        const p = centre + j * phi;
        const ip = Math.floor(p);
        const f = p - ip;
        const a = x[ip & MASK];
        const v = a + (x[(ip + 1) & MASK] - a) * f;
        const o = (s0 + j) & MASK;
        acc[o] += g * v;
        ws[o] += g;
      }
      this.nextSyn += Ts;
      this.wobblePhase += (2 * Math.PI * 5.2 * Ts) / sampleRate;
      if (this.wobblePhase > 2 * Math.PI) this.wobblePhase -= 2 * Math.PI;
    }
  }

  process(inputs, outputs, params) {
    const output = outputs[0];
    if (!output.length) return true;
    const input = inputs[0];
    const inp = input.length ? input[0] : null;
    const n = output[0].length;
    const out = output[0];

    const semis = params.pitch[0];
    const formant = params.formant[0];
    const pitchCenter = params.pitchCenter[0];
    const monotone = params.monotone[0];
    const wobble = params.wobble[0];
    const robot = params.robot[0];
    const crush = params.crush[0];
    const active = Math.abs(semis) > 0.01 || Math.abs(formant) > 0.01 || pitchCenter > 0.001 || monotone > 0.001 || wobble > 0.001;

    // 1. Take in the block: raw ring, plus the decimated copy for pitch tracking.
    const x = this.x;
    for (let i = 0; i < n; i++) {
      const v = inp ? inp[i] : 0;
      x[(this.w + i) & MASK] = v;
      this.lpState += this.lpA * (v - this.lpState);
      if (((this.w + i) & (DEC - 1)) === 0) {
        this.d[this.dw & 4095] = this.lpState;
        this.dw++;
      }
    }
    this.w += n;
    while (this.w >= this.nextHop) {
      this.track();
      this.nextHop += HOP;
    }

    // 2. Marks and grains up to where every grain still has the input it reads.
    if (active || this.mix > 0) {
      const limit = this.w - R_MAX;
      // Coming back after a long stretch on Normal: start fresh rather than replay stale marks.
      if (this.lastMark < this.w - SIZE / 4) {
        this.lastMark = limit - 1024;
        this.lastVoiced = false;
        this.cursor = this.markCount;
        this.nextSyn = this.w - LATENCY;
      }
      this.placeMarks(limit);
      if (this.nextSyn < this.w - LATENCY - n) this.nextSyn = this.w - LATENCY;
      this.synthesize(limit, semis, formant, pitchCenter, monotone, wobble);
    }

    // 3. Read out finished samples, LATENCY behind the input, crossfading with the dry voice.
    const acc = this.acc;
    const ws = this.wsum;
    const levels = Math.pow(2, 15 - crush * 12);
    const holdEvery = 1 + Math.floor(crush * crush * 10);
    const ringStep = (2 * Math.PI * (55 + robot * 55)) / sampleRate;
    const target = active ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const t = this.w - n + i;
      const o = (t - LATENCY) & MASK;
      // Where grains pile up (higher pitch) average them; where they spread out (lower pitch) the
      // short silences between cycles are part of the sound, so they're left alone.
      const wet = acc[o] / Math.max(ws[o], 1);
      acc[o] = 0;
      ws[o] = 0;
      if (this.mix !== target) this.mix = target ? Math.min(1, this.mix + 1 / 480) : Math.max(0, this.mix - 1 / 480);
      const dry = x[t & MASK];
      let y = this.mix === 0 ? dry : this.mix === 1 ? wet : dry * (1 - this.mix) + wet * this.mix;

      if (robot > 0.001) {
        const ring = Math.sin(this.ringPhase);
        this.ringPhase += ringStep;
        if (this.ringPhase > 2 * Math.PI) this.ringPhase -= 2 * Math.PI;
        y = y * (1 - robot) + y * ring * robot * 1.6;
      }
      if (crush > 0.001) {
        if (this.holdCount++ % holdEvery === 0) this.hold = Math.round(y * levels) / levels;
        y = this.hold;
      }
      out[i] = y;
    }
    for (let c = 1; c < output.length; c++) output[c].set(out);
    return true;
  }
}

registerProcessor("gremlin-voice", Voice);
