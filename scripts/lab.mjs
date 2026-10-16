// Voice lab: runs real recordings through Gremlin offline, measures the result, and writes a WAV
// of every voice so you can listen before going live.
//   node scripts/lab.mjs <out-dir> <recording> [recording…] [--compare old.worklet.js]
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const cmpAt = args.indexOf("--compare");
const oldWorklet = cmpAt >= 0 ? fs.readFileSync(args.splice(cmpAt, 2)[1], "utf8") : null;
const [outDir, ...files] = args;
if (!outDir || !files.length) throw new Error("usage: node scripts/lab.mjs <out-dir> <recording> [recording…] [--compare old.worklet.js]");
fs.mkdirSync(outDir, { recursive: true });
const chrome = process.env.CHROME || ["/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => fs.existsSync(p));

const server = await createServer({ server: { port: 5195, strictPort: true }, logLevel: "error" });
await server.listen();
const browser = await puppeteer.launch({ executablePath: chrome, headless: "new", protocolTimeout: 0 });
const page = await browser.newPage();
page.on("pageerror", (e) => console.error("page error:", e.message));
await page.goto("http://localhost:5195/", { waitUntil: "domcontentloaded" });

for (const file of files) {
  const name = path.basename(file).replace(/\.[^.]+$/, "");
  const audio = fs.readFileSync(file).toString("base64");
  const res = await page.evaluate(async (audio, oldSrc) => {
    const SR = 48000;
    const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
    const decoded = await new OfflineAudioContext(1, 1, SR).decodeAudioData(bytes.buffer);
    // The 12 loudest seconds, so there's plenty of speech in the sample.
    const full = decoded.getChannelData(0);
    const len = Math.min(full.length, SR * 12);
    let best = 0, bestE = -1;
    for (let s = 0; s + len <= full.length; s += SR) {
      let e = 0;
      for (let i = s; i < s + len; i += 97) e += Math.abs(full[i]);
      if (e > bestE) { bestE = e; best = s; }
    }
    const clip = full.slice(best, best + len);
    let peak = 0;
    for (const v of clip) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i < clip.length; i++) clip[i] *= 0.5 / (peak || 1);

    const { PRESETS, resolve } = await import("/src/audio/presets.ts");
    const { Chain } = await import("/src/audio/chain.ts");

    async function render(params, { core = false, worklet = "/src/audio/voice.worklet.js" } = {}) {
      const ctx = new OfflineAudioContext(1, clip.length + SR, SR);
      await ctx.audioWorklet.addModule(worklet);
      const buf = ctx.createBuffer(1, clip.length, SR);
      buf.copyToChannel(clip, 0);
      const src = new AudioBufferSourceNode(ctx, { buffer: buf });
      if (core) {
        const node = new AudioWorkletNode(ctx, "gremlin-voice", { outputChannelCount: [1] });
        for (const [k, v] of Object.entries(params)) node.parameters.get(k)?.setValueAtTime(v, 0);
        src.connect(node).connect(ctx.destination);
      } else {
        const chain = new Chain(ctx);
        chain.apply(params, true);
        src.connect(chain.input);
        chain.output.connect(ctx.destination);
      }
      src.start();
      const t0 = performance.now();
      const out = (await ctx.startRendering()).getChannelData(0);
      return { out, ms: performance.now() - t0 };
    }

    // ---- measurements ----
    // YIN on a 16 kHz copy, 10 ms hop: pitch and aperiodicity (how far from perfectly periodic).
    function track(x) {
      const y = new Float32Array(Math.floor(x.length / 3));
      for (let i = 0; i < y.length; i++) y[i] = (x[3 * i] + x[3 * i + 1] + x[3 * i + 2]) / 3;
      const W = 480, TMIN = 16, TMAX = 250, frames = [];
      let loud = 0;
      for (let s = 0; s + W + TMAX < y.length; s += 160) {
        let e = 0;
        for (let i = 0; i < W; i++) e += y[s + i] * y[s + i];
        frames.push({ s, e: Math.sqrt(e / W) });
        loud = Math.max(loud, Math.sqrt(e / W));
      }
      const d = new Float32Array(TMAX + 1);
      for (const f of frames) {
        f.voiced = false;
        if (f.e < loud * 0.08) continue;
        let run = 0;
        for (let t = 1; t <= TMAX; t++) {
          let sum = 0;
          for (let i = 0; i < W; i++) { const v = y[f.s + i] - y[f.s + i + t]; sum += v * v; }
          run += sum;
          d[t] = (sum * t) / (run || 1);
        }
        let t = TMIN, minT = TMIN;
        for (let k = TMIN; k < TMAX; k++) if (d[k] < d[minT]) minT = k;
        while (t < TMAX && d[t] >= 0.25) t++;
        if (t >= TMAX) { f.ap = d[minT]; continue; }
        while (t + 1 < TMAX && d[t + 1] < d[t]) t++;
        f.f0 = 16000 / t;
        f.ap = d[t];
        f.voiced = true;
      }
      return frames;
    }
    const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
    // Loudness flutter between 25 and 90 Hz, the band where a grain-based shifter warbles.
    function warble(x) {
      const hop = 96, env = [];
      for (let s = 0; s + 480 < x.length; s += hop) {
        let e = 0;
        for (let i = 0; i < 480; i++) e += x[s + i] * x[s + i];
        env.push(Math.sqrt(e / 480));
      }
      const fs = SR / hop, n = env.length;
      const band = (lo, hi) => {
        let p = 0;
        for (let f = lo; f <= hi; f += 1) {
          let re = 0, im = 0;
          for (let i = 0; i < n; i++) { const ph = (2 * Math.PI * f * i) / fs; re += env[i] * Math.cos(ph); im += env[i] * Math.sin(ph); }
          p += re * re + im * im;
        }
        return p;
      };
      return band(25, 90) / band(2, 20);
    }
    // Long-term spectral envelope, then the stretch factor that best maps input onto output.
    function envelope(x) {
      const N = 2048, spec = new Float64Array(N / 2);
      let frames = 0;
      for (let s = 0; s + N < x.length; s += 1024) {
        let e = 0;
        for (let i = 0; i < N; i++) e += x[s + i] * x[s + i];
        if (e / N < 1e-5) continue;
        frames++;
        for (let k = 1; k < N / 2; k += 1) {
          if (k * (SR / N) > 6000) break;
          let re = 0, im = 0;
          for (let i = 0; i < N; i += 2) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N); const ph = (2 * Math.PI * k * i) / N; re += x[s + i] * w * Math.cos(ph); im += x[s + i] * w * Math.sin(ph); }
          spec[k] += Math.hypot(re, im);
        }
        if (frames >= 40) break;
      }
      // Smooth over ~250 Hz so harmonics (pitch) wash out and only resonances (formants) remain.
      const hz = SR / N, out = new Float64Array(spec.length), r = Math.round(125 / hz);
      for (let k = 0; k < spec.length; k++) {
        let s = 0, c = 0;
        for (let j = Math.max(1, k - r); j <= Math.min(spec.length - 1, k + r); j++) { s += spec[j]; c++; }
        out[k] = Math.log(s / c + 1e-9);
      }
      return { env: out, hz };
    }
    function formantScale(a, b) {
      let best = 1, bestC = -Infinity;
      for (let s = 0.6; s <= 1.8; s += 0.01) {
        const xs = [], ys = [];
        for (let f = 300; f <= 3800; f += 25) {
          const kb = Math.round(f / b.hz), ka = Math.round(f / s / a.hz);
          xs.push(a.env[ka]); ys.push(b.env[kb]);
        }
        const mx = xs.reduce((p, q) => p + q) / xs.length, my = ys.reduce((p, q) => p + q) / ys.length;
        let num = 0, dx = 0, dy = 0;
        for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); dx += (xs[i] - mx) ** 2; dy += (ys[i] - my) ** 2; }
        const c = num / Math.sqrt(dx * dy);
        if (c > bestC) { bestC = c; best = s; }
      }
      return best;
    }

    const inTrack = track(clip);
    const inVoiced = inTrack.filter((f) => f.voiced);
    const jitter = (fr) => { const v = []; for (let i = 1; i < fr.length; i++) if (fr[i].voiced && fr[i - 1].voiced) v.push(Math.abs(1200 * Math.log2(fr[i].f0 / fr[i - 1].f0))); return median(v); };
    const base = { f0: median(inVoiced.map((f) => f.f0)), ap: median(inVoiced.map((f) => f.ap)), jitter: jitter(inTrack), warble: warble(clip), voicedPct: Math.round((100 * inVoiced.length) / inTrack.length) };
    const inEnv = envelope(clip);

    async function measure(label, params, opts) {
      const { out, ms } = await render(params, { core: true, ...opts });
      const tr = track(out);
      const v = tr.filter((f) => f.voiced);
      return {
        label,
        pitchRatio: median(v.map((f) => f.f0)) / base.f0,
        wantPitch: 2 ** ((params.pitch ?? 0) / 12),
        formant: formantScale(inEnv, envelope(out)),
        wantFormant: 2 ** ((params.formant ?? 0) / 12),
        ap: median(v.map((f) => f.ap)),
        jitter: jitter(tr),
        warble: warble(out),
        voicedPct: Math.round((100 * v.length) / tr.length),
        speed: (clip.length / SR) / (ms / 1000),
      };
    }

    const settings = [
      ["pitch +9", { pitch: 9 }],
      ["pitch -7", { pitch: -7 }],
      ["pitch -12", { pitch: -12 }],
      ["woman (+5, size +2.5)", { pitch: 5, formant: 2.5 }],
      ["man (-5, size -2.5)", { pitch: -5, formant: -2.5 }],
      ["size +4 only", { formant: 4 }],
    ];
    const rows = [];
    for (const [label, p] of settings) {
      rows.push({ engine: "new", ...(await measure(label, p)) });
      if (oldSrc) rows.push({ engine: "old", ...(await measure(label, p, { worklet: URL.createObjectURL(new Blob([oldSrc], { type: "text/javascript" })) })) });
    }

    // Full presets, as WAV, for listening.
    const wavs = {};
    const toWav = (x) => {
      const n = x.length, b = new DataView(new ArrayBuffer(44 + n * 2));
      const str = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
      str(0, "RIFF"); b.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
      b.setUint32(24, SR, true); b.setUint32(28, SR * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); str(36, "data"); b.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
      let s = ""; const u = new Uint8Array(b.buffer);
      for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
      return btoa(s);
    };
    wavs["00-original"] = toWav(clip);
    let i = 1;
    for (const p of PRESETS.slice(1)) {
      const { out } = await render(resolve(p.params));
      wavs[`${String(i++).padStart(2, "0")}-${p.id}`] = toWav(out);
    }
    return { base, rows, wavs };
  }, audio, oldWorklet);

  console.log(`\n== ${name}: original voice ${res.base.f0.toFixed(0)} Hz, aperiodicity ${res.base.ap.toFixed(3)}, jitter ${res.base.jitter.toFixed(1)} cents, warble ${res.base.warble.toFixed(4)}, voiced ${res.base.voicedPct}%`);
  console.log("setting                  engine  pitch got/want   size got/want   clarity(ap↓)  jitter(c)  warble   voiced  speed");
  for (const r of res.rows) {
    console.log(
      `${r.label.padEnd(24)} ${r.engine.padEnd(6)} ${r.pitchRatio.toFixed(3)}/${r.wantPitch.toFixed(3)}    ${r.formant.toFixed(2)}/${r.wantFormant.toFixed(2)}      ${r.ap.toFixed(3)}        ${r.jitter.toFixed(1).padStart(5)}    ${r.warble.toFixed(4)}  ${String(r.voicedPct).padStart(3)}%   ${r.speed.toFixed(0)}×`,
    );
  }
  const dir = path.join(outDir, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [k, b64] of Object.entries(res.wavs)) fs.writeFileSync(path.join(dir, `${k}.wav`), Buffer.from(b64, "base64"));
  console.log(`wrote ${Object.keys(res.wavs).length} previews to ${dir}`);
}
await browser.close();
await server.close();
