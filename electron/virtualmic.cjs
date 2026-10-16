// The virtual microphone. Discord can only pick real input devices, so Gremlin needs one that
// it can play into.
//
// Linux: Gremlin makes its own with PipeWire (pw-loopback) or PulseAudio (pactl), no install.
//   "Gremlin (voice in)" is a speaker Gremlin plays into; "Gremlin Microphone" is the other end
//   of the same wire, and that is what you pick in Discord. Both vanish when Gremlin quits.
// Windows and macOS have no way to create audio devices without a signed driver, so Gremlin
// uses the two free ones everybody uses for this: VB-CABLE and BlackHole.
const { spawn, execFile } = require("node:child_process");

const SINK = "gremlin_sink";
const SOURCE = "gremlin_mic";

const run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 4000 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });

class VirtualMic {
  constructor() {
    this.child = null;
    this.modules = [];
    this.mode = null;
  }

  async status() {
    if (process.platform === "win32") return { platform: "win32", driver: "VB-CABLE", outputLabel: "CABLE Input", micLabel: "CABLE Output" };
    if (process.platform === "darwin") return { platform: "darwin", driver: "BlackHole", outputLabel: "BlackHole", micLabel: "BlackHole 2ch" };
    return { platform: "linux", driver: null, outputLabel: "Gremlin (voice in)", micLabel: "Gremlin Microphone", ready: await this.exists(), mode: this.mode };
  }

  async exists() {
    const dump = await run("pw-dump", []);
    if (dump) return dump.includes(`"node.name": "${SOURCE}"`);
    const list = await run("pactl", ["list", "short", "sources"]);
    return !!list && list.includes(SOURCE);
  }

  async create() {
    if (process.platform !== "linux") return this.status();
    if (await this.exists()) return { ...(await this.status()), ready: true };

    // Low session priority so the session manager never picks these as your default devices.
    const common = "priority.session=1 priority.driver=1 node.virtual=true audio.channels=1 audio.position=[ MONO ]";
    if (await run("pw-cli", ["info", "0"])) {
      this.child = spawn(
        "pw-loopback",
        [
          "--name", "gremlin",
          "--channels", "1",
          "--channel-map", "[ MONO ]",
          "--latency", "20",
          "--capture-props", `media.class=Audio/Sink node.name=${SINK} node.description="Gremlin (voice in)" ${common}`,
          "--playback-props", `media.class=Audio/Source node.name=${SOURCE} node.description="Gremlin Microphone" ${common}`,
        ],
        { stdio: "ignore" },
      );
      this.child.on("exit", () => (this.child = null));
      this.mode = "pipewire";
    } else if (await run("pactl", ["info"])) {
      const a = await run("pactl", ["load-module", "module-null-sink", `sink_name=${SINK}`, "sink_properties=device.description=Gremlin-voice-in"]);
      const b = await run("pactl", ["load-module", "module-remap-source", `master=${SINK}.monitor`, `source_name=${SOURCE}`, "source_properties=device.description=Gremlin-Microphone"]);
      this.modules = [a, b].filter(Boolean).map((s) => s.trim());
      this.mode = "pulseaudio";
    } else {
      return { ...(await this.status()), ready: false, error: "Neither PipeWire nor PulseAudio answered, so Gremlin can't make a microphone. Install pipewire-pulse or pulseaudio-utils." };
    }
    for (let i = 0; i < 30; i++) {
      if (await this.exists()) return { ...(await this.status()), ready: true };
      await new Promise((r) => setTimeout(r, 100));
    }
    return { ...(await this.status()), ready: false, error: "The virtual microphone didn't appear. Try restarting Gremlin." };
  }

  destroy() {
    if (this.child) this.child.kill();
    this.child = null;
    for (const m of this.modules) execFile("pactl", ["unload-module", m], () => undefined);
    this.modules = [];
  }
}

module.exports = { VirtualMic };
