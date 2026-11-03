import { RnnoiseWorkletNode, loadRnnoise } from "@sapphi-red/web-noise-suppressor";
import rnnoiseWorklet from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import rnnoiseWasm from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimd from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import voiceWorklet from "./voice.worklet.js?url";
import { DEFAULTS, type Params } from "./presets";
import { Chain } from "./chain";
import { SOUNDS, type SoundId } from "./sounds";

/*
  mic → [RNNoise] → Chain (the voice and its effects, see chain.ts) ─┬→ virtual microphone (Discord hears this)
                                         soundboard → chain bus ─┘  └→ monitor (you hear this, only if you ask)
*/
export class Engine {
  readonly ctx: AudioContext;
  private chain!: Chain;
  private rnnoise: RnnoiseWorkletNode | null = null;
  private rnnoiseBinary: ArrayBuffer | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private inGain: GainNode;
  private monitorGain: GainNode;
  readonly inMeter: AnalyserNode;
  readonly outMeter: AnalyserNode;
  readonly dest: MediaStreamAudioDestinationNode;
  private sink: HTMLAudioElement;
  private noiseOn = false;
  params: Params = { ...DEFAULTS };
  enabled = true;

  private constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.inGain = ctx.createGain();
    this.inMeter = new AnalyserNode(ctx, { fftSize: 1024 });
    this.outMeter = new AnalyserNode(ctx, { fftSize: 2048 });
    this.dest = ctx.createMediaStreamDestination();
    this.monitorGain = new GainNode(ctx, { gain: 0 });
    this.sink = new Audio(); // the monitor only
  }

  static async create(): Promise<Engine> {
    const ctx = new AudioContext({ latencyHint: "interactive", sampleRate: 48000 });
    // Silent until the virtual cable is found, never out of the speakers by accident.
    await (ctx as AudioContext & { setSinkId?: (s: { type: "none" }) => Promise<void> }).setSinkId?.({ type: "none" });
    await ctx.audioWorklet.addModule(voiceWorklet);
    const e = new Engine(ctx);
    e.chain = new Chain(ctx);
    e.wire();
    e.apply(true);
    return e;
  }

  private wire() {
    const out = this.chain.output;
    this.inGain.connect(this.inMeter);
    this.inGain.connect(this.chain.input);
    out.connect(this.outMeter);
    out.connect(this.dest);
    // The context itself renders straight into the virtual cable (see setOutput). The monitor
    // is a separate stream to your normal speakers or headphones.
    out.connect(this.ctx.destination);
    const monitorStream = this.ctx.createMediaStreamDestination();
    out.connect(this.monitorGain).connect(monitorStream);
    this.sink.srcObject = monitorStream.stream;
  }

  async start(deviceId?: string) {
    this.stopMic();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
        sampleRate: 48000,
      },
    });
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.route();
    if (this.ctx.state !== "running") await this.ctx.resume();
    return this.stream.getAudioTracks()[0]?.label ?? "";
  }

  private route() {
    if (!this.source) return;
    this.source.disconnect();
    this.rnnoise?.disconnect();
    if (this.noiseOn && this.rnnoise) this.source.connect(this.rnnoise).connect(this.inGain);
    else this.source.connect(this.inGain);
  }

  stopMic() {
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  /** RNNoise: a small recurrent neural network trained to tell speech from fans, keyboards and traffic. */
  async setNoiseCleanup(on: boolean) {
    if (on && !this.rnnoise) {
      this.rnnoiseBinary ??= await loadRnnoise({ url: rnnoiseWasm, simdUrl: rnnoiseSimd });
      await this.ctx.audioWorklet.addModule(rnnoiseWorklet);
      this.rnnoise = new RnnoiseWorkletNode(this.ctx, { wasmBinary: this.rnnoiseBinary, maxChannels: 1 });
    }
    this.noiseOn = on;
    this.route();
  }

  setParams(p: Params) {
    this.params = p;
    this.apply();
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.apply();
  }

  private apply(instant = false) {
    this.chain.apply(this.enabled ? this.params : Chain.neutral(this.params), instant);
  }

  setMonitor(on: boolean) {
    this.monitorGain.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.02);
    if (on) void this.sink.play().catch(() => undefined);
    else this.sink.pause();
  }

  /**
   * Sends the changed voice to an output device, normally the virtual cable Discord listens to.
   * The whole AudioContext renders to that device directly. Routing it through an <audio>
   * element instead puts Chrome's drift-correcting resampler in the path, which nudged the
   * pitch up by 40 to 100 cents under load. With no device, it renders to nowhere rather than
   * to your speakers.
   */
  async setOutput(deviceId: string | null) {
    const ctx = this.ctx as AudioContext & { setSinkId?: (id: string | { type: "none" }) => Promise<void> };
    if (!ctx.setSinkId) throw new Error("This browser can't pick an audio output for Web Audio.");
    await ctx.setSinkId(deviceId ?? { type: "none" });
  }

  play(id: SoundId) {
    if (this.ctx.state !== "running") void this.ctx.resume();
    SOUNDS.find((s) => s.id === id)?.play(this.ctx, this.chain.bus);
  }

  /** Root-mean-square level of a meter, 0..1, scaled so normal speech sits around the middle. */
  // Read twice a frame by the meters, so each analyser keeps one buffer instead of a new one per read.
  private levelBufs = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>();

  level(which: "in" | "out"): number {
    const a = which === "in" ? this.inMeter : this.outMeter;
    let buf = this.levelBufs.get(a);
    if (!buf || buf.length !== a.fftSize) this.levelBufs.set(a, (buf = new Float32Array(a.fftSize)));
    a.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    return Math.min(1, Math.max(0, (20 * Math.log10(rms + 1e-9) + 60) / 54));
  }

  /** Records a few seconds of the changed voice so you can hear it before your friends do. */
  async recordTest(seconds: number): Promise<Blob> {
    const rec = new MediaRecorder(this.dest.stream, { mimeType: "audio/webm;codecs=opus" });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.start();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    rec.stop();
    await done;
    return new Blob(chunks, { type: "audio/webm" });
  }

  async close() {
    this.stopMic();
    this.sink.pause();
    await this.ctx.close();
  }
}
