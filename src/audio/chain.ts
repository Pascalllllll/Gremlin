import { DEFAULTS, type Params } from "./presets";

/*
  The voice itself, independent of where sound comes from or goes:
  input → voice core (pitch, formant, monotone, wobble, robot, retro) → crunch → radio → muffle → tone
        → dry + echo + room → bus → limiter → volume → output
  The live engine feeds it a microphone; the offline lab feeds it recordings.
*/
export class Chain {
  readonly input: GainNode;
  readonly bus: GainNode;
  readonly output: GainNode;
  readonly voice: AudioWorkletNode;
  private shaper: WaveShaperNode;
  private shaperDry: GainNode;
  private shaperWet: GainNode;
  private hp: BiquadFilterNode;
  private lp: BiquadFilterNode;
  private presence: BiquadFilterNode;
  private muffle: BiquadFilterNode;
  private lowShelf: BiquadFilterNode;
  private highShelf: BiquadFilterNode;
  private dry: GainNode;
  private delay: DelayNode;
  private feedback: GainNode;
  private echoWet: GainNode;
  private reverb: ConvolverNode;
  private roomWet: GainNode;
  private limiter: DynamicsCompressorNode;
  private crunchNow = -1;

  /** The "gremlin-voice" worklet module must already be added to the context. */
  constructor(readonly ctx: BaseAudioContext) {
    const c = ctx;
    this.input = c.createGain();
    this.voice = new AudioWorkletNode(c, "gremlin-voice", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    this.shaper = c.createWaveShaper();
    this.shaper.oversample = "2x";
    this.shaperDry = c.createGain();
    this.shaperWet = c.createGain();
    this.hp = new BiquadFilterNode(c, { type: "highpass" });
    this.lp = new BiquadFilterNode(c, { type: "lowpass" });
    this.presence = new BiquadFilterNode(c, { type: "peaking", frequency: 1800, Q: 1.2 });
    this.muffle = new BiquadFilterNode(c, { type: "lowpass", Q: 0.8 });
    this.lowShelf = new BiquadFilterNode(c, { type: "lowshelf", frequency: 220 });
    this.highShelf = new BiquadFilterNode(c, { type: "highshelf", frequency: 3000 });
    this.dry = c.createGain();
    this.delay = c.createDelay(1);
    this.delay.delayTime.value = 0.29;
    this.feedback = c.createGain();
    this.echoWet = c.createGain();
    this.reverb = c.createConvolver();
    this.reverb.buffer = impulse(c, 2.8);
    this.roomWet = c.createGain();
    this.bus = c.createGain();
    this.limiter = new DynamicsCompressorNode(c, { threshold: -16, knee: 8, ratio: 8, attack: 0.003, release: 0.15 });
    this.output = c.createGain();

    this.input.connect(this.voice);
    this.voice.connect(this.shaperDry);
    this.voice.connect(this.shaper).connect(this.shaperWet);
    this.shaperDry.connect(this.hp);
    this.shaperWet.connect(this.hp);
    this.hp.connect(this.lp).connect(this.presence).connect(this.muffle).connect(this.lowShelf).connect(this.highShelf);
    this.highShelf.connect(this.dry).connect(this.bus);
    this.highShelf.connect(this.delay);
    this.delay.connect(this.feedback).connect(this.delay);
    this.delay.connect(this.echoWet).connect(this.bus);
    this.highShelf.connect(this.reverb).connect(this.roomWet).connect(this.bus);
    this.bus.connect(this.limiter).connect(this.output);
  }

  apply(p: Params, instant = false) {
    const t = this.ctx.currentTime;
    const set = (a: AudioParam, v: number) => (instant ? a.setValueAtTime(v, t) : a.setTargetAtTime(v, t, 0.03));
    const vp = this.voice.parameters as unknown as Map<string, AudioParam>;
    set(vp.get("pitch")!, p.pitch);
    set(vp.get("formant")!, p.formant);
    set(vp.get("pitchCenter")!, p.pitchCenter);
    set(vp.get("monotone")!, p.monotone);
    set(vp.get("wobble")!, p.wobble);
    set(vp.get("robot")!, p.robot);
    set(vp.get("crush")!, p.crush);

    if (Math.abs(p.crunch - this.crunchNow) > 0.005) {
      this.shaper.curve = drive(p.crunch);
      this.crunchNow = p.crunch;
    }
    set(this.shaperWet.gain, p.crunch > 0.005 ? 0.55 + p.crunch * 0.2 : 0);
    set(this.shaperDry.gain, p.crunch > 0.005 ? 1 - p.crunch : 1);

    set(this.hp.frequency, expo(30, 700, p.radio));
    set(this.lp.frequency, expo(20000, 2400, p.radio));
    set(this.presence.gain, p.radio * 7);
    set(this.muffle.frequency, expo(20000, 360, p.muffle));
    set(this.lowShelf.gain, -p.tone * 8);
    set(this.highShelf.gain, p.tone * 11);

    set(this.dry.gain, 1 - p.room * 0.35);
    set(this.feedback.gain, p.echo * 0.62);
    set(this.echoWet.gain, p.echo * 0.7);
    set(this.roomWet.gain, p.room * 0.9);
    set(this.output.gain, p.volume * 1.6);
  }

  static neutral(p: Params): Params {
    return { ...DEFAULTS, volume: p.volume };
  }
}

const expo = (from: number, to: number, x: number) => from * Math.pow(to / from, Math.max(0, Math.min(1, x)));

function drive(amount: number): Float32Array<ArrayBuffer> {
  const n = 2048;
  const k = 1 + amount * 60;
  const curve = new Float32Array(n);
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / norm;
  }
  return curve;
}

function impulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      d[i] = rnd() * Math.pow(1 - t, 3.2) * (i < 200 ? i / 200 : 1);
    }
  }
  return buf;
}
