export type MicStatus = {
  platform: "linux" | "win32" | "darwin";
  driver: "VB-CABLE" | "BlackHole" | null;
  outputLabel: string; // the device Gremlin plays into
  micLabel: string; // the device you pick in Discord
  ready?: boolean;
  mode?: "pipewire" | "pulseaudio" | null;
  error?: string;
};

export type GremlinBridge = {
  platform: string;
  mic: { status(): Promise<MicStatus>; create(): Promise<MicStatus> };
  onHotkey(fn: (action: string) => void): () => void;
  setHotkeys(on: boolean): Promise<{ ok: boolean; failed: string[] }>;
  setTray(s: { on: boolean; preset: string }): void;
  setKeepRunning(on: boolean): void;
  openExternal(url: string): void;
};

declare global {
  interface Window {
    gremlin?: GremlinBridge;
  }
}

export const bridge = () => window.gremlin;

export const DRIVER_URL = {
  "VB-CABLE": "https://vb-audio.com/Cable/",
  BlackHole: "https://existential.audio/blackhole/",
} as const;
