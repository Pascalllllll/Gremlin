import { useEffect, useRef } from "react";
import type { Engine } from "../audio/engine";

/**
 * The live line: your changed voice drawn as it leaves Gremlin, so you can see it working
 * before anyone hears it. Flat means silence, which is also how you spot a muted mic.
 */
export function Scope({ engine, active }: { engine: Engine | null; active: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const inBar = useRef<HTMLSpanElement>(null);
  const outBar = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!engine) return;
    let raf = 0;
    const buf = new Float32Array(engine.outMeter.fftSize);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let color = "";
    let frames = 0;
    const draw = () => {
      // The window keeps running behind Discord (backgroundThrottling is off for the audio),
      // so stop drawing while nobody can see it.
      if (document.hidden) {
        raf = window.setTimeout(draw, 250);
        return;
      }
      const c = canvas.current;
      if (c) {
        const dpr = window.devicePixelRatio || 1;
        // Rounded: a canvas size is whole pixels, and a fractional one never matches, which
        // reset the canvas every frame on scaled displays.
        const w = Math.round(c.clientWidth * dpr);
        const h = Math.round(c.clientHeight * dpr);
        if (c.width !== w) c.width = w;
        if (c.height !== h) c.height = h;
        const g = c.getContext("2d")!;
        g.clearRect(0, 0, w, h);
        engine.outMeter.getFloatTimeDomainData(buf);
        // The theme color only changes on a theme switch; reading styles every frame forced a recalc.
        if (frames++ % 30 === 0) color = getComputedStyle(c).getPropertyValue("--line-color").trim();
        g.strokeStyle = color || "#c4f04a";
        g.lineWidth = 2.5 * dpr;
        g.lineJoin = "round";
        g.beginPath();
        const step = buf.length / w;
        for (let x = 0; x < w; x += 2) {
          const v = buf[Math.floor(x * step)] ?? 0;
          const y = h / 2 - Math.max(-1, Math.min(1, v * 1.4)) * (h / 2 - 4);
          if (x === 0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.stroke();
      }
      if (inBar.current) inBar.current.style.transform = `scaleX(${engine.level("in")})`;
      if (outBar.current) outBar.current.style.transform = `scaleX(${engine.level("out")})`;
      schedule();
    };
    // With reduced motion the line still updates (it is information), just 8 times a second.
    const schedule = () => (raf = reduced ? window.setTimeout(draw, 125) : requestAnimationFrame(draw));
    schedule();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(raf);
    };
  }, [engine]);

  return (
    <div className={`scope ${active ? "" : "is-idle"}`}>
      <canvas ref={canvas} aria-hidden="true" />
      <div className="levels" aria-hidden="true">
        <span className="lv-label">You</span>
        <span className="lv"><span ref={inBar} /></span>
        <span className="lv-label">Them</span>
        <span className="lv out"><span ref={outBar} /></span>
      </div>
    </div>
  );
}
