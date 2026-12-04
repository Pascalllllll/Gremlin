// DSP checks with known answers, run on the real audio thread in Chrome.
// npm run check   (set CHROME=/path/to/chrome if it isn't in a usual place)
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import fs from "node:fs";

const chrome =
  process.env.CHROME ||
  ["/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((p) => fs.existsSync(p));
if (!chrome) throw new Error("Set CHROME to a Chrome or Chromium executable.");

const server = await createServer({ server: { port: 5199, strictPort: true }, logLevel: "error" });
await server.listen();
const browser = await puppeteer.launch({ executablePath: chrome, headless: "new", args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage();
await page.goto("http://localhost:5199/", { waitUntil: "domcontentloaded" });

const results = await page.evaluate(async () => {
  const SR = 48000;
  const out = [];
  const ok = (name, pass, detail = "") => out.push({ name, pass, detail });
  const { PRESETS, resolve, DEFAULTS, sameParams } = await import("/src/audio/presets.ts");
  const { Chain } = await import("/src/audio/chain.ts");

  // YIN (de Cheveigné & Kawahara, 2002) over 4096 samples from the steady middle of a buffer:
  // cumulative-mean-normalised difference, first dip under 0.1, then parabolic interpolation.
  const pitchOf = (x, thr = 0.1, seconds = 0.5) => {
    const W = 2048;
    const MAX = 1000;
    const start = Math.round(SR * seconds);
    const a = x.subarray(start, start + W + MAX);
    const d = new Float32Array(MAX);
    let running = 0;
    d[0] = 1;
    for (let tau = 1; tau < MAX; tau++) {
      let s = 0;
      for (let i = 0; i < W; i++) {
        const v = a[i] - a[i + tau];
        s += v * v;
      }
      running += s;
      d[tau] = (s * tau) / (running || 1);
    }
    let tau = 2;
    while (tau < MAX - 1 && d[tau] >= thr) tau++;
    if (tau >= MAX - 1) return 0;
    while (tau + 1 < MAX && d[tau + 1] < d[tau]) tau++;
    const [l, c, r] = [d[tau - 1], d[tau], d[tau + 1]];
    const shift = (l - r) / (2 * (l - 2 * c + r) || 1);
    return SR / (tau + shift);
  };

  async function render(params, freq = 220, seconds = 1.2, wave = "sawtooth") {
    const ctx = new OfflineAudioContext(1, SR * seconds, SR);
    await ctx.audioWorklet.addModule("/src/audio/voice.worklet.js");
    const osc = new OscillatorNode(ctx, { type: wave, frequency: freq });
    const node = new AudioWorkletNode(ctx, "gremlin-voice", { outputChannelCount: [1] });
    for (const [k, v] of Object.entries(params)) node.parameters.get(k).value = v;
    const g = new GainNode(ctx, { gain: 0.5 });
    osc.connect(g).connect(node).connect(ctx.destination);
    osc.start();
    const buf = await ctx.startRendering();
    return buf.getChannelData(0);
  }

  async function renderVowel(params, f0 = 160, seconds = 1.2) {
    const ctx = new OfflineAudioContext(1, SR * seconds, SR);
    await ctx.audioWorklet.addModule("/src/audio/voice.worklet.js");
    const buf = ctx.createBuffer(1, SR * seconds, SR);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) {
      const t = ((i * f0) / SR) % 1;
      d[i] = (t < 0.4 ? Math.sin((Math.PI * t) / 0.4) ** 2 : 0) - 0.25;
    }
    const src = new AudioBufferSourceNode(ctx, { buffer: buf });
    const node = new AudioWorkletNode(ctx, "gremlin-voice", { outputChannelCount: [1] });
    for (const [k, v] of Object.entries(params)) node.parameters.get(k).value = v;
    const mix = new GainNode(ctx, { gain: 0.6 });
    for (const [f, q] of [[700, 6], [1200, 8], [2600, 10]]) src.connect(new BiquadFilterNode(ctx, { type: "bandpass", frequency: f, Q: q })).connect(mix);
    mix.connect(node).connect(ctx.destination);
    src.start();
    return (await ctx.startRendering()).getChannelData(0);
  }

  const cents = (a, b) => 1200 * Math.log2(a / b);
  // Loudness swing across 25 ms frames (at least two cycles of the lowest output voice, 80 Hz):
  // a shifter that warbles swings; a good one stays level.
  const swing = (x) => {
    const fr = [];
    for (let i = SR * 0.4; i < SR * 1.0; i += 1200) {
      let s = 0;
      for (let j = 0; j < 1200; j++) s += x[i + j] ** 2;
      fr.push(Math.sqrt(s / 1200));
    }
    return Math.max(...fr) / Math.min(...fr);
  };
  for (const [semis, expect] of [[12, 440], [7, 329.6], [-7, 146.8], [-12, 110]]) {
    const x = await render({ pitch: semis });
    const f = pitchOf(x);
    ok(`pitch ${semis > 0 ? "+" : ""}${semis} st: 220 Hz becomes ${expect} Hz`, Math.abs(cents(f, expect)) < 25, `${f.toFixed(1)} Hz, ${cents(f, expect).toFixed(1)} cents off`);
    // Steadiness is judged on a vowel-like sound (pulses through vocal-tract resonances), not a
    // pure sine: a pure sine has no harmonics for pitch-synchronous grains to carry.
    const sw = swing(await renderVowel({ pitch: semis }));
    ok(`pitch ${semis > 0 ? "+" : ""}${semis} st: steady loudness on a vowel, no warble`, sw < 1.6, `loudest/quietest 25 ms = ${sw.toFixed(2)}×`);
  }

  for (const [f0, monotone, pitch] of [[110, 1, 0], [260, 0.6, 2]]) {
    const expected = f0 * (175 / f0) ** monotone * 2 ** (pitch / 12);
    const heard = pitchOf(await renderVowel({ monotone, pitch }, f0));
    ok(`monotone ${monotone * 100}% on a ${f0} Hz vowel with pitch ${pitch} st`, Math.abs(cents(heard, expected)) < 25, `${heard.toFixed(1)} Hz, expected ${expected.toFixed(1)} Hz`);
  }

  // The opening narration sits near 175 Hz but still rises and falls on stressed words.
  const narrator = PRESETS.find((p) => p.id === "huss-huss-huss");
  for (const f0 of [110, 300]) {
    const ctx = new OfflineAudioContext(1, SR * 2, SR);
    await ctx.audioWorklet.addModule("/src/audio/voice.worklet.js");
    const voice = new OscillatorNode(ctx, { type: "sawtooth", frequency: f0 });
    voice.frequency.setValueAtTime(f0 * 2 ** (-2 / 12), 1.2);
    voice.frequency.setValueAtTime(f0 * 2 ** (2 / 12), 1.5);
    const chain = new Chain(ctx);
    chain.apply(resolve(narrator.params), true);
    voice.connect(new GainNode(ctx, { gain: 0.25 })).connect(chain.input);
    chain.output.connect(ctx.destination);
    voice.start();
    const samples = (await ctx.startRendering()).getChannelData(0);
    const center = pitchOf(samples);
    const rise = cents(pitchOf(samples, 0.15, 1.7), pitchOf(samples, 0.15, 1.4)) / 100;
    ok(`Huss Huss Huss centers a ${f0} Hz voice`, Math.abs(cents(center, 175)) < 65, `${center.toFixed(1)} Hz`);
    ok(`Huss Huss Huss keeps the stress in a ${f0} Hz phrase`, rise > 2.5 && rise < 4.5, `${rise.toFixed(1)} st from a 4 st rise`);
  }

  // Real time means 1 s of audio in well under 1 s. Worst case: every effect in the core at once.
  const t0 = performance.now();
  await render({ pitch: -12, monotone: 1, wobble: 1, robot: 1, crush: 0.5 }, 220, 10);
  const ms = performance.now() - t0;
  ok("10 s of the heaviest settings renders 10× faster than real time", ms < 1000, `${ms.toFixed(0)} ms, ${(10000 / ms).toFixed(0)}× real time`);

  const dry = await render({}, 220, 0.5, "sine");
  const src = new OfflineAudioContext(1, SR * 0.5, SR);
  const o = new OscillatorNode(src, { type: "sine", frequency: 220 });
  o.connect(new GainNode(src, { gain: 0.5 })).connect(src.destination);
  o.start();
  const ref = (await src.startRendering()).getChannelData(0);
  let err = 0;
  for (let i = 0; i < ref.length; i++) err = Math.max(err, Math.abs(ref[i] - dry[i]));
  ok("all sliders at zero: output equals input", err < 1e-6, `max diff ${err.toExponential(1)}`);

  // Robot: ring modulation turns one 400 Hz tone into two sidebands at 400 ± ring frequency.
  const robot = await render({ robot: 1 }, 400, 1, "sine");
  const power = (x, f) => {
    let re = 0, im = 0;
    for (let i = 0; i < SR; i++) {
      re += x[i] * Math.cos((2 * Math.PI * f * i) / SR);
      im += x[i] * Math.sin((2 * Math.PI * f * i) / SR);
    }
    return Math.hypot(re, im);
  };
  const side = power(robot, 510) + power(robot, 290);
  ok("robot splits a tone into sidebands", side > power(robot, 400) * 2, `sidebands ${side.toFixed(0)} vs carrier ${power(robot, 400).toFixed(0)}`);

  const crushed = await render({ crush: 1 }, 220, 0.5, "sine");
  const levels = new Set(Array.from(crushed.subarray(1000, 20000)).map((v) => v.toFixed(5)));
  ok("retro reduces to a handful of levels", levels.size < 40, `${levels.size} distinct values`);

  const wob = await render({ wobble: 1 }, 220, 2, "sawtooth");
  // Wobble sweeps the pitch while the reader looks, so it can't demand a clean repeat.
  const seg = (s) => pitchOf(Float32Array.from({ length: SR * 1.2 }, (_, i) => wob[Math.floor(SR * s) + i - SR * 0.5] ?? 0), 0.35);
  const p1 = seg(0.6), p2 = seg(0.7), p3 = seg(0.8);
  const spread = Math.max(p1, p2, p3) - Math.min(p1, p2, p3);
  ok("wobble moves the pitch", spread > 3, `${p1.toFixed(0)} / ${p2.toFixed(0)} / ${p3.toFixed(0)} Hz`);

  // ---- voices with known pitch: pulses through three vocal-tract resonances, pitch gliding ----
  function vowel(lo, hi, formants, seconds = 4, seed = 1) {
    const n = SR * seconds, buf = new Float32Array(n);
    let ph = 0, r = seed;
    const f0 = (i) => lo + (hi - lo) * (0.5 + 0.5 * Math.sin((2 * Math.PI * i) / SR / 1.3));
    for (let i = 0; i < n; i++) {
      ph += f0(i) / SR;
      const t = ph % 1;
      r = (r * 16807) % 2147483647;
      buf[i] = (t < 0.4 ? Math.sin((Math.PI * t) / 0.4) ** 2 : 0) - 0.25 + (r / 2147483647 - 0.5) * 0.03;
    }
    return { buf, f0, formants };
  }
  async function through(v, params, workletUrl = "/src/audio/voice.worklet.js", name = "gremlin-voice", onMsg) {
    const ctx = new OfflineAudioContext(1, v.buf.length, SR);
    await ctx.audioWorklet.addModule(workletUrl);
    const b = ctx.createBuffer(1, v.buf.length, SR);
    b.copyToChannel(v.buf, 0);
    const src = new AudioBufferSourceNode(ctx, { buffer: b });
    const node = new AudioWorkletNode(ctx, name, { outputChannelCount: [1] });
    if (onMsg) node.port.onmessage = (e) => onMsg(e.data);
    for (const [k, val] of Object.entries(params)) node.parameters.get(k).value = val;
    const mix = new GainNode(ctx, { gain: 0.6 });
    for (const [f, q] of v.formants) src.connect(new BiquadFilterNode(ctx, { type: "bandpass", frequency: f, Q: q })).connect(mix);
    mix.connect(node).connect(ctx.destination);
    src.start();
    const out = (await ctx.startRendering()).getChannelData(0);
    await new Promise((res) => setTimeout(res, 200));
    return out;
  }
  {
    let seed = 1;
    const breath = new Float32Array(SR);
    for (let i = 0; i < breath.length; i++) {
      seed = (seed * 16807) % 2147483647;
      breath[i] = 2 * (seed / 2147483647) - 1;
    }
    const hiss = { buf: breath, formants: [[3500, 0.7]] };
    const original = await through(hiss, { formant: -1.5 });
    const corrected = await through(hiss, { formant: -1.5, monotone: 1 });
    ok("monotone preserves unvoiced breaths", original.some((v) => Math.abs(v) > 0.05) && corrected.every((v, i) => Math.abs(v - original[i]) < 1e-6));
  }
  const VOICES = [
    ["high female (290-360 Hz)", 290, 360, [[800, 8], [1400, 10], [2800, 12]]],
    ["low female (180-260 Hz)", 180, 260, [[700, 8], [1200, 10], [2600, 12]]],
    ["male (100-140 Hz)", 100, 140, [[600, 8], [1100, 10], [2500, 12]]],
    ["deep male (85-110 Hz)", 85, 110, [[500, 8], [1000, 10], [2400, 12]]],
  ];
  // The engine's own pitch tracker, read straight from the worklet with one line added.
  const workletSrc = await (await fetch("/src/audio/voice.worklet.js")).text();
  const probe = URL.createObjectURL(new Blob([workletSrc
    .replace("this.periods[k & 1023] = period;", "this.periods[k & 1023] = period; this.port.postMessage([this.w - this.centre, period]);")
    .replace('registerProcessor("gremlin-voice"', 'registerProcessor("gremlin-voice-probe"')], { type: "text/javascript" }));
  for (const [label, lo, hi, formants] of VOICES) {
    const v = vowel(lo, hi, formants);
    const est = [];
    await through(v, { pitch: 5 }, probe, "gremlin-voice-probe", (m) => est.push(m));
    const errs = est.filter(([t]) => t > SR * 0.3).map(([t, T]) => (T ? Math.abs(1200 * Math.log2(SR / T / v.f0(t))) : Infinity));
    const right = errs.filter((e) => e < 60).length;
    const med = [...errs].sort((a, b) => a - b)[errs.length >> 1];
    ok(`pitch tracker, ${label}: every estimate right`, right === errs.length, `${right}/${errs.length}, median error ${med.toFixed(1)} cents`);
  }

  // Formant ("Size"): the long-term spectral envelope should stretch by 2^(size/12) while the
  // pitch stays put, and pitch shifts should leave the envelope alone.
  function envelope(x) {
    const N = 4096, spec = new Float64Array(N / 2);
    for (let s = SR * 0.5; s + N < x.length; s += N) {
      for (let k = 1; k * (SR / N) < 4500; k++) {
        let re = 0, im = 0;
        for (let i = 0; i < N; i += 2) {
          const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N), ph = (2 * Math.PI * k * i) / N;
          re += x[s + i] * w * Math.cos(ph);
          im += x[s + i] * w * Math.sin(ph);
        }
        spec[k] += Math.hypot(re, im);
      }
    }
    const hz = SR / N, r = Math.round(90 / hz), env = new Float64Array(spec.length);
    for (let k = 0; k < spec.length; k++) {
      let s = 0, c = 0;
      for (let j = Math.max(1, k - r); j <= Math.min(spec.length - 1, k + r); j++) { s += spec[j]; c++; }
      env[k] = Math.log(s / c + 1e-9);
    }
    return { env, hz };
  }
  function stretch(a, b) {
    let best = 1, bestC = -Infinity;
    for (let s = 0.7; s <= 1.5; s += 0.005) {
      const xs = [], ys = [];
      for (let f = 350; f <= 3500; f += 20) { xs.push(a.env[Math.round(f / s / a.hz)]); ys.push(b.env[Math.round(f / b.hz)]); }
      const mx = xs.reduce((p, q) => p + q) / xs.length, my = ys.reduce((p, q) => p + q) / ys.length;
      let n = 0, dx = 0, dy = 0;
      for (let i = 0; i < xs.length; i++) { n += (xs[i] - mx) * (ys[i] - my); dx += (xs[i] - mx) ** 2; dy += (ys[i] - my) ** 2; }
      if (n / Math.sqrt(dx * dy) > bestC) { bestC = n / Math.sqrt(dx * dy); best = s; }
    }
    return best;
  }
  {
    const v = vowel(100, 115, [[600, 8], [1100, 10], [2500, 12]], 2.5);
    const dry = envelope(await through(v, {}));
    for (const [label, params, want] of [["size +4", { formant: 4 }, 2 ** (4 / 12)], ["size -3", { formant: -3 }, 2 ** (-3 / 12)], ["pitch +7 alone", { pitch: 7 }, 1], ["pitch -5 alone", { pitch: -5 }, 1]]) {
      const got = stretch(dry, envelope(await through(v, params)));
      ok(`${label}: resonances move ×${want.toFixed(2)}`, Math.abs(got / want - 1) < 0.04, `measured ×${got.toFixed(3)}`);
    }
  }

  // Every soundboard sound renders, makes noise, and stays under clipping.
  const { SOUNDS } = await import("/src/audio/sounds.ts");
  for (const s of SOUNDS) {
    const ctx = new OfflineAudioContext(1, SR * 3, SR);
    s.play(ctx, ctx.destination);
    const x = (await ctx.startRendering()).getChannelData(0);
    let peak = 0, sum = 0;
    for (const v of x) {
      peak = Math.max(peak, Math.abs(v));
      sum += v * v;
    }
    ok(`sound "${s.name}" plays`, peak > 0.05 && peak <= 1.2, `peak ${peak.toFixed(2)}, rms ${Math.sqrt(sum / x.length).toFixed(3)}`);
  }

  ok("Normal preset equals the defaults (reset target)", sameParams(resolve(PRESETS[0].params), DEFAULTS));
  const keys = PRESETS.filter((p) => p.key).map((p) => p.key);
  ok("hotkeys 0-9 are unique", new Set(keys).size === keys.length && keys.length === 10, keys.join(""));
  return out;
});

let failed = 0;
for (const r of results) {
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
  if (!r.pass) failed++;
}
await browser.close();
await server.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
