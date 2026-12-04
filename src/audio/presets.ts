export type Params = {
  pitch: number; // semitones, -12..12
  formant: number; // "voice size" in semitones: + smaller throat, - bigger
  pitchCenter: number; // 0..1, shifts the speaker's average pitch toward 175 Hz
  monotone: number; // 0..1, pulls voiced pitch toward 175 Hz
  wobble: number; // 0..1
  robot: number;
  crush: number;
  crunch: number; // distortion
  radio: number; // band-limit to a tiny speaker
  muffle: number; // low-pass, through a wall or under water
  tone: number; // -1 dark .. 1 bright
  echo: number;
  room: number; // reverb
  volume: number; // 0..2
};

export const DEFAULTS: Params = { pitch: 0, formant: 0, pitchCenter: 0, monotone: 0, wobble: 0, robot: 0, crush: 0, crunch: 0, radio: 0, muffle: 0, tone: 0, echo: 0, room: 0, volume: 1 };

export type Preset = { id: string; name: string; line: string; key?: string; params: Partial<Params> };

// Pitch is how high the voice sits; formant is how big the person sounds. Real voices move both,
// cartoon voices push one far past the other. Hotkeys use the number row: Ctrl+Alt+0 is always
// Normal, the panic button.
export const PRESETS: Preset[] = [
  { id: "normal", name: "Normal", line: "Your own voice", key: "0", params: {} },
  { id: "chipmunk", name: "Chipmunk", line: "Tiny, squeaky, fast-sounding", key: "1", params: { pitch: 9, formant: 6, tone: 0.2 } },
  { id: "giant", name: "Giant", line: "Huge chest, slow and low", key: "2", params: { pitch: -7, formant: -4, tone: -0.2, room: 0.15 } },
  { id: "robot", name: "Robot", line: "Ring-modulated tin can", key: "3", params: { robot: 0.85, crush: 0.12, tone: 0.15 } },
  { id: "woman", name: "Woman", line: "Higher pitch, smaller throat", key: "4", params: { pitch: 5, formant: 2.5 } },
  { id: "man", name: "Man", line: "Lower pitch, bigger throat", key: "5", params: { pitch: -5, formant: -2.5 } },
  { id: "demon", name: "Demon", line: "Down an octave, distorted", key: "6", params: { pitch: -11, formant: -5, crunch: 0.4, room: 0.35, tone: -0.2 } },
  { id: "alien", name: "Alien", line: "Up, wobbling, metallic", key: "7", params: { pitch: 4, formant: 5, wobble: 0.6, robot: 0.35, echo: 0.2 } },
  { id: "kid", name: "Kid", line: "Small and bright", key: "8", params: { pitch: 7, formant: 4 } },
  { id: "ghost", name: "Ghost", line: "Low, drifting, far away", key: "9", params: { pitch: -3, formant: -1, wobble: 0.3, room: 0.85, echo: 0.35, muffle: 0.3 } },
  { id: "oldman", name: "Old man", line: "Lower, thinner, a little shaky", params: { pitch: -2, formant: -1, wobble: 0.18, tone: -0.15 } },
  { id: "radio", name: "Walkie-talkie", line: "Tiny speaker, crackly", params: { radio: 0.9, crunch: 0.4, crush: 0.15 } },
  { id: "underwater", name: "Underwater", line: "Muffled and bubbling", params: { muffle: 0.85, wobble: 0.45, echo: 0.15 } },
  { id: "cave", name: "Cave", line: "Big room, long echo", params: { echo: 0.55, room: 0.7 } },
  { id: "drunk", name: "Wobbly", line: "Pitch that won't sit still", params: { wobble: 1, pitch: -1.5 } },
  { id: "megaphone", name: "Megaphone", line: "Loud, harsh, outdoors", params: { radio: 0.7, crunch: 0.65, room: 0.12, tone: 0.3 } },
  {
    id: "huss-huss-huss",
    name: "Huss Huss Huss",
    line: "The “In this town” narrator",
    params: { formant: -1.5, pitchCenter: 1, monotone: 0.18, radio: 0.2, tone: 0.14, volume: 0.85 },
  },
];

export function resolve(p: Partial<Params>): Params {
  return { ...DEFAULTS, ...p };
}

export const SLIDERS: { key: keyof Params; label: string; min: number; max: number; step: number; format(v: number): string }[] = [
  { key: "pitch", label: "Pitch", min: -12, max: 12, step: 0.5, format: (v) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${Math.abs(v)} st`) },
  { key: "formant", label: "Size", min: -8, max: 8, step: 0.5, format: (v) => (v === 0 ? "as is" : v > 0 ? `smaller ${v}` : `bigger ${-v}`) },
  { key: "pitchCenter", label: "Center pitch", min: 0, max: 1, step: 0.01, format: pct },
  { key: "monotone", label: "Monotone", min: 0, max: 1, step: 0.01, format: pct },
  { key: "wobble", label: "Wobble", min: 0, max: 1, step: 0.01, format: pct },
  { key: "robot", label: "Robot", min: 0, max: 1, step: 0.01, format: pct },
  { key: "crunch", label: "Crunch", min: 0, max: 1, step: 0.01, format: pct },
  { key: "crush", label: "Retro", min: 0, max: 1, step: 0.01, format: pct },
  { key: "radio", label: "Radio", min: 0, max: 1, step: 0.01, format: pct },
  { key: "muffle", label: "Muffle", min: 0, max: 1, step: 0.01, format: pct },
  { key: "tone", label: "Tone", min: -1, max: 1, step: 0.01, format: (v) => (Math.abs(v) < 0.02 ? "flat" : v < 0 ? `dark ${pct(-v)}` : `bright ${pct(v)}`) },
  { key: "echo", label: "Echo", min: 0, max: 1, step: 0.01, format: pct },
  { key: "room", label: "Room", min: 0, max: 1, step: 0.01, format: pct },
  { key: "volume", label: "Volume", min: 0, max: 2, step: 0.01, format: (v) => `${Math.round(v * 100)}%` },
];

function pct(v: number) {
  return `${Math.round(v * 100)}%`;
}

export function sameParams(a: Params, b: Params): boolean {
  return (Object.keys(DEFAULTS) as (keyof Params)[]).every((k) => Math.abs(a[k] - b[k]) < 1e-6);
}
