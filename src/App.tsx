import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Engine } from "./audio/engine";
import { DEFAULTS, PRESETS, SLIDERS, resolve, sameParams, type Params } from "./audio/presets";
import { SOUNDS } from "./audio/sounds";
import { bridge, DRIVER_URL, type MicStatus } from "./bridge";
import { Scope } from "./ui/Scope";

type Saved = { id: string; name: string; params: Params };
type Theme = "dark" | "light";

const load = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : d;
  } catch {
    return d;
  }
};
const store = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};

const isMac = navigator.platform.toLowerCase().includes("mac");
const keyName = (k: string) => (isMac ? `⌃⌥${k}` : `Ctrl Alt ${k}`);

export function App() {
  const desktop = bridge();
  const [engine, setEngine] = useState<Engine | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [inputId, setInputId] = useState<string>(() => load("gremlin.input", ""));
  const [micLabel, setMicLabel] = useState("");
  const [status, setStatus] = useState<MicStatus | null>(null);
  const [routeError, setRouteError] = useState("");

  const [presetId, setPresetId] = useState<string>(() => load("gremlin.preset", "normal"));
  // Settings saved by older versions lack newer sliders; fill those in from the defaults.
  const [params, setParams] = useState<Params>(() => resolve(load("gremlin.params", {})));
  const [on, setOn] = useState(true);
  const [noise, setNoise] = useState<boolean>(() => load("gremlin.noise", false));
  const [noiseBusy, setNoiseBusy] = useState(false);
  const [monitor, setMonitor] = useState(false);
  const [hotkeys, setHotkeys] = useState<boolean>(() => load("gremlin.hotkeys", true));
  const [hotkeyNote, setHotkeyNote] = useState("");
  const [keepRunning, setKeepRunning] = useState<boolean>(() => load("gremlin.keep", true));
  const [saved, setSaved] = useState<Saved[]>(() => load("gremlin.saved", []));
  const [saveName, setSaveName] = useState("");
  const [testing, setTesting] = useState<"idle" | "recording" | "playing">("idle");
  const [theme, setTheme] = useState<Theme>(() => load("gremlin.theme", "dark"));
  const [toast, setToast] = useState("");
  const toastTimer = useRef(0);

  const say = useCallback((m: string) => {
    setToast(m);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2400);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    store("gremlin.theme", theme);
  }, [theme]);

  const allPresets = useMemo(() => [...PRESETS, ...saved.map((s) => ({ id: s.id, name: s.name, line: "Saved by you", params: s.params, key: undefined }))], [saved]);
  const active = allPresets.find((p) => p.id === presetId);
  const edited = active ? !sameParams(resolve(active.params), params) : true;

  // ---------- engine ----------
  const refreshDevices = useCallback(async () => {
    const list = await navigator.mediaDevices.enumerateDevices();
    setInputs(list.filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && !/gremlin|monitor of/i.test(d.label)));
    setOutputs(list.filter((d) => d.kind === "audiooutput"));
  }, []);

  const start = async () => {
    setStarting(true);
    setStartError("");
    try {
      const st = desktop ? await desktop.mic.create() : null;
      setStatus(st);
      const e = engine ?? (await Engine.create());
      setMicLabel(await e.start(inputId || undefined));
      e.setParams(params);
      setEngine(e);
      await refreshDevices();
    } catch (err) {
      const name = (err as DOMException)?.name;
      setStartError(
        name === "NotAllowedError"
          ? "Microphone access was blocked. Allow it for Gremlin in your system's privacy settings, then try again."
          : name === "NotFoundError" || name === "OverconstrainedError"
            ? "No microphone was found. Plug one in and try again."
            : `Couldn't start: ${(err as Error).message}`,
      );
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => {
    const onChange = () => void refreshDevices();
    navigator.mediaDevices?.addEventListener("devicechange", onChange);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", onChange);
  }, [refreshDevices]);

  // The changed voice goes to the virtual cable automatically once it shows up.
  const target = useMemo(() => {
    if (!status) return outputs.find((o) => /gremlin|cable input|blackhole/i.test(o.label));
    const want = status.outputLabel.toLowerCase();
    return outputs.find((o) => o.label.toLowerCase().includes(want.split(" (")[0]) && (status.platform !== "linux" || /voice in|gremlin/i.test(o.label)));
  }, [outputs, status]);

  useEffect(() => {
    if (!engine) return;
    engine
      .setOutput(target?.deviceId ?? null)
      .then(() => setRouteError(""))
      .catch((e: Error) => setRouteError(`Couldn't send audio to ${target?.label}: ${e.message}`));
  }, [engine, target]);

  useEffect(() => engine?.setParams(params), [engine, params]);
  useEffect(() => engine?.setEnabled(on), [engine, on]);
  useEffect(() => engine?.setMonitor(monitor), [engine, monitor]);
  useEffect(() => {
    if (!engine) return;
    setNoiseBusy(true);
    engine
      .setNoiseCleanup(noise)
      .catch(() => say("Noise cleanup couldn't load on this computer."))
      .finally(() => setNoiseBusy(false));
  }, [engine, noise, say]);

  useEffect(() => store("gremlin.params", params), [params]);
  useEffect(() => store("gremlin.preset", presetId), [presetId]);
  useEffect(() => store("gremlin.noise", noise), [noise]);
  useEffect(() => store("gremlin.saved", saved), [saved]);
  useEffect(() => {
    store("gremlin.keep", keepRunning);
    desktop?.setKeepRunning(keepRunning);
  }, [desktop, keepRunning]);
  useEffect(() => {
    store("gremlin.hotkeys", hotkeys);
    if (!desktop) return;
    void desktop.setHotkeys(hotkeys).then((r) =>
      setHotkeyNote(
        !hotkeys || r.ok
          ? ""
          : r.failed.length === 11
            ? "Your desktop didn't allow global hotkeys (common on Wayland). The number keys work while Gremlin is focused, and the tray menu works anywhere."
            : `Another app already uses ${r.failed.join(", ")}.`,
      ),
    );
  }, [desktop, hotkeys]);

  const choose = useCallback(
    (id: string) => {
      const p = allPresets.find((x) => x.id === id);
      if (!p) return;
      setPresetId(id);
      setParams(resolve(p.params));
      setOn(true);
    },
    [allPresets],
  );

  const reset = () => {
    setPresetId("normal");
    setParams({ ...DEFAULTS });
    setOn(true);
    say("Back to your normal voice.");
  };

  // Hotkeys arrive from the main process, even while Discord has focus.
  useEffect(() => {
    if (!desktop) return;
    return desktop.onHotkey((a) => {
      if (a === "toggle") setOn((o) => !o);
      else if (a.startsWith("preset:")) {
        const k = a.slice(7);
        const p = PRESETS.find((x) => x.key === k);
        if (p) choose(p.id);
      }
    });
  }, [desktop, choose]);

  useEffect(() => {
    desktop?.setTray({ on, preset: edited ? "Custom" : (active?.name ?? "Custom") });
  }, [desktop, on, edited, active]);

  // Keys inside the window: 0-9 pick a voice, R resets.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
      const p = PRESETS.find((x) => x.key === e.key);
      if (p) choose(p.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choose]);

  const test = async () => {
    if (!engine || testing !== "idle") return;
    setTesting("recording");
    const blob = await engine.recordTest(4);
    setTesting("playing");
    const a = new Audio(URL.createObjectURL(blob));
    a.onended = () => setTesting("idle");
    await a.play().catch(() => setTesting("idle"));
  };

  const saveCurrent = (e: React.FormEvent) => {
    e.preventDefault();
    const name = saveName.trim() || `My voice ${saved.length + 1}`;
    const s: Saved = { id: `saved-${Date.now()}`, name, params: { ...params } };
    setSaved((x) => [...x, s]);
    setPresetId(s.id);
    setSaveName("");
    say(`Saved “${name}”.`);
  };

  const live = !!engine && on && !!target;

  return (
    <div className="app">
      <a className="skip" href="#voices">Skip to voices</a>
      <header className="top">
        <div className="brand">
          <span className="wordmark">Gremlin</span>
          <span className="tagline">voice changer</span>
        </div>
        <div className="top-actions">
          {engine && (
            <span className={`air ${live ? "is-live" : ""}`} role="status">
              {live ? "Live in Discord" : on ? "Not connected" : "Changer off"}
            </span>
          )}
          {engine && (
            <button className={`switch ${on ? "is-on" : ""}`} role="switch" aria-checked={on} onClick={() => setOn((o) => !o)}>
              <span className="knob" aria-hidden="true" />
              <span>{on ? "Changer on" : "Changer off"}</span>
            </button>
          )}
          <button className="ghost" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}>
            {theme === "dark" ? "Light" : "Dark"}
          </button>
        </div>
      </header>

      {!engine ? (
        <main className="gate" id="voices">
          <h1>
            Sound like
            <br />
            <span className="swap">somebody else.</span>
          </h1>
          <p className="lede">
            Gremlin changes your voice while you talk, then hands it to Discord, Zoom, OBS or any app as a microphone. Choose from {PRESETS.length} voices, adjust them live, or play a sound.
          </p>
          <button className="big" onClick={start} disabled={starting}>
            {starting ? "Starting…" : "Turn on my microphone"}
          </button>
          {startError && <p className="error" role="alert">{startError}</p>}
          <p className="fine">
            {desktop
              ? desktop.platform === "linux"
                ? "On Linux, Gremlin makes its own virtual microphone. Nothing to install."
                : `Gremlin sends your voice through ${desktop.platform === "win32" ? "VB-CABLE" : "BlackHole"}, a free virtual audio cable. The next screen shows how to set it up.`
              : "This is the web preview. You can hear the voices here; to use them in Discord, run the desktop app."}
          </p>
        </main>
      ) : (
        <div className="desk">
          <main className="main" id="voices">
            <section aria-labelledby="voices-h">
              <div className="section-head">
                <h2 id="voices-h">Voices</h2>
                <p className="hint">
                  {desktop && hotkeys ? <>Hotkeys work in any app: <kbd>{keyName("1")}</kbd> to <kbd>{keyName("9")}</kbd>. <kbd>{keyName("0")}</kbd> is your normal voice.</> : <>Press <kbd>1</kbd> to <kbd>9</kbd> here. <kbd>0</kbd> is your normal voice.</>}
                </p>
              </div>
              <div className="pads" role="radiogroup" aria-label="Voice">
                {allPresets.map((p) => {
                  const isOn = p.id === presetId && !edited;
                  return (
                    <div key={p.id} className="pad-cell">
                      <button role="radio" aria-checked={isOn} className={`pad ${isOn ? "is-on" : ""} ${p.id === presetId && edited ? "is-base" : ""}`} onClick={() => choose(p.id)}>
                        <span className="pad-name">{p.name}</span>
                        <span className="pad-line">{p.id === presetId && edited ? "Tweaked, see sliders" : p.line}</span>
                        {p.key && <span className="pad-key" aria-label={`hotkey ${p.key}`}>{p.key}</span>}
                      </button>
                      {p.id.startsWith("saved-") && (
                        <button
                          className="pad-remove"
                          aria-label={`Remove ${p.name}`}
                          onClick={() => {
                            setSaved((x) => x.filter((s) => s.id !== p.id));
                            if (presetId === p.id) reset();
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <section aria-labelledby="sb-h" className="board">
              <div className="section-head">
                <h2 id="sb-h">Soundboard</h2>
                <p className="hint">Plays into your microphone, so everyone in the call hears it.</p>
              </div>
              <div className="sounds">
                {SOUNDS.map((s) => (
                  <button key={s.id} className="sound" onClick={() => engine.play(s.id)}>
                    {s.name}
                  </button>
                ))}
              </div>
            </section>
          </main>

          <aside className="panel" aria-label="Controls">
            <section className="card">
              <Scope engine={engine} active={on} />
              <div className="route">
                <label className="row-field">
                  <span>Your mic</span>
                  <select
                    value={inputId}
                    onChange={async (e) => {
                      setInputId(e.target.value);
                      store("gremlin.input", e.target.value);
                      setMicLabel(await engine.start(e.target.value || undefined));
                    }}
                  >
                    <option value="">System default{micLabel && !inputId ? ` (${micLabel.replace(/\s*\(.*\)$/, "")})` : ""}</option>
                    {inputs.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>{d.label || "Microphone"}</option>
                    ))}
                  </select>
                </label>
                <Connection status={status} target={target} desktop={!!desktop} error={routeError} onRetry={async () => {
                  if (desktop) setStatus(await desktop.mic.create());
                  await refreshDevices();
                }} />
              </div>
            </section>

            <section className="card" aria-labelledby="tweak-h">
              <div className="card-head">
                <h2 id="tweak-h">Tweak</h2>
                <button className="reset" onClick={reset} disabled={presetId === "normal" && sameParams(params, DEFAULTS) && on}>
                  Reset to default
                </button>
              </div>
              <div className="sliders">
                {SLIDERS.map((s) => {
                  const v = params[s.key];
                  const pos = ((v - s.min) / (s.max - s.min)) * 100;
                  return (
                    <label key={s.key} className="slider">
                      <span className="s-label">{s.label}</span>
                      <input
                        type="range"
                        min={s.min}
                        max={s.max}
                        step={s.step}
                        value={v}
                        style={{ "--pos": `${pos}%` } as React.CSSProperties}
                        onChange={(e) => setParams((p) => ({ ...p, [s.key]: Number(e.target.value) }))}
                        onDoubleClick={() => setParams((p) => ({ ...p, [s.key]: DEFAULTS[s.key] }))}
                        aria-valuetext={s.format(v)}
                      />
                      <output className="s-value">{s.format(v)}</output>
                    </label>
                  );
                })}
              </div>
              <form className="save" onSubmit={saveCurrent}>
                <label className="sr" htmlFor="save-name">Name for this voice</label>
                <input id="save-name" value={saveName} onChange={(e) => setSaveName(e.target.value)} placeholder="Name this voice" maxLength={24} />
                <button type="submit" className="ghost" disabled={!edited}>Save</button>
              </form>
              <p className="fine">Double-click a slider to reset just that one.</p>
            </section>

            <section className="card toggles" aria-label="Options">
              <Toggle label="Clean up background noise" hint={noiseBusy ? "Loading the noise model…" : "RNNoise, a small neural network, removes fans, keyboards and traffic before the effects."} on={noise} onChange={setNoise} />
              <Toggle label="Hear myself" hint="Use headphones, or your speakers will feed back into the mic." on={monitor} onChange={setMonitor} />
              {desktop && <Toggle label="Hotkeys in every app" hint={hotkeyNote || `${keyName("0")} to ${keyName("9")} switch voices, ${keyName("G")} turns the changer on and off.`} on={hotkeys} onChange={setHotkeys} />}
              {desktop && <Toggle label="Keep running when closed" hint="Closing the window leaves Gremlin in the tray, so your voice stays changed." on={keepRunning} onChange={setKeepRunning} />}
              <button className="test" onClick={test} disabled={testing !== "idle"}>
                {testing === "recording" ? "Recording, say something…" : testing === "playing" ? "Playing it back…" : "Record a 4-second test"}
              </button>
            </section>
          </aside>
        </div>
      )}

      <div className={`toast ${toast ? "is-on" : ""}`} role="status" aria-live="polite">{toast}</div>
    </div>
  );
}

function Toggle({ label, hint, on, onChange }: { label: string; hint: string; on: boolean; onChange(v: boolean): void }) {
  return (
    <button className={`toggle ${on ? "is-on" : ""}`} role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="mini-switch" aria-hidden="true" />
      <span className="t-text">
        <span className="t-label">{label}</span>
        <span className="t-hint">{hint}</span>
      </span>
    </button>
  );
}

function Connection({ status, target, desktop, error, onRetry }: { status: MicStatus | null; target?: MediaDeviceInfo; desktop: boolean; error: string; onRetry(): void }) {
  if (!desktop) {
    return <p className="conn is-warn">Web preview: turn on <b>Hear myself</b> with headphones to try the voices. Discord needs the desktop app.</p>;
  }
  if (target && !error) {
    return (
      <div className="conn is-ok">
        <p className="conn-title">Ready for Discord</p>
        <p>
          In Discord, open <b>User Settings → Voice &amp; Video</b> and set <b>Input Device</b> to <b>{status?.micLabel ?? "Gremlin Microphone"}</b>. Turn off Discord's own noise suppression so it doesn't fight Gremlin.
        </p>
      </div>
    );
  }
  if (status?.platform === "linux") {
    return (
      <div className="conn is-warn">
        <p className="conn-title">Virtual microphone not found</p>
        <p>{error || status.error || "Gremlin tried to make one but it didn't show up yet."}</p>
        <button className="ghost" onClick={onRetry}>Try again</button>
      </div>
    );
  }
  const driver = status?.driver ?? "VB-CABLE";
  return (
    <div className="conn is-warn">
      <p className="conn-title">One free install left</p>
      <ol>
        <li>Download <b>{driver}</b> and install it{driver === "VB-CABLE" ? " (run the setup as administrator)" : ""}.</li>
        <li>Restart your computer if the installer asks.</li>
        <li>Press <b>Check again</b>. Gremlin finds it on its own.</li>
        <li>In Discord, set <b>Input Device</b> to <b>{status?.micLabel ?? "CABLE Output"}</b>.</li>
      </ol>
      <div className="conn-actions">
        <button className="ghost" onClick={() => bridge()?.openExternal(DRIVER_URL[driver])}>Get {driver}</button>
        <button className="ghost" onClick={onRetry}>Check again</button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
