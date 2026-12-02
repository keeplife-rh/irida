"use client";
import { useEffect, useRef } from "react";
import { scroll } from "@/lib/scroll";

export type LiquidChromaticBackgroundProps = {
  /** play a video instead of the shader; it is colour-graded onto the obsidian void */
  videoSrc?: string;
  /** still frame shown until the video can play, and kept for reduced motion */
  poster?: string;
  /** fluid speed; 0.18 to 0.24 keeps it slow and viscous */
  timeScale?: number;
  /** render scale against device pixels; the fluid is soft, so half resolution is invisible and cheap */
  quality?: number;
};

// Glossy obsidian liquid. A warped height field is lit like a lacquered surface; where the light catches a fold
// the highlight is split into the prism's spectrum: amber core, ice cyan, a pale specular halo, a cobalt fringe.
const FRAG = /* glsl */ `#version 300 es
precision highp float;
out vec4 o;
uniform vec2 uRes; uniform float uT; uniform vec2 uM; uniform float uFade;

const vec3 VOID  = vec3(0.010, 0.010, 0.016);
const vec3 COBALT= vec3(0.118, 0.227, 0.541);
const vec3 ICE   = vec3(0.490, 0.827, 0.988);
const vec3 AMBER = vec3(0.984, 0.573, 0.235);
const vec3 WHITE = vec3(0.973, 0.980, 0.988);

// smooth value noise with a quintic fade: no grid seams at any scale
float hash(vec2 p){ p = fract(p * vec2(127.1, 311.7)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p){ float v = 0.0, a = 0.5; mat2 m = mat2(1.6, 1.2, -1.2, 1.6); for (int i = 0; i < 3; i++) { v += a * noise(p); p = m * p; a *= 0.5; } return v; }

void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  p += uM * 0.03;
  // stretch along the diagonal so the folds run in long sweeps, bottom-left to top-right
  float c = cos(0.62), s = sin(0.62);
  p = mat2(c, -s, s, c) * p; p *= vec2(0.55, 1.4);
  float t = uT;

  // domain-warped height field: the slow, viscous folds of a glossy liquid
  vec2 q = vec2(fbm(p + vec2(0.0, t * 0.10)), fbm(p + vec2(5.2, 1.3) - t * 0.08));
  vec2 r = vec2(fbm(p + 2.6 * q + vec2(1.7, 9.2) + t * 0.12), fbm(p + 2.6 * q + vec2(8.3, 2.8) - t * 0.10));
  vec2 w = p + 2.0 * r;
  float h = fbm(w);
  float e = 0.02;
  vec3 n = normalize(vec3(-(fbm(w + vec2(e, 0.0)) - h) / e, -(fbm(w + vec2(0.0, e)) - h) / e, 2.4));

  // lacquer: a broad sheen and a tight highlight from one soft key light
  vec3 L = normalize(vec3(-0.35, 0.55, 0.75));
  vec3 R = reflect(-L, n);
  float d = max(R.z, 0.0);
  float sheen = pow(d, 10.0), hot = pow(d, 40.0);

  // the highlight is split like light through the prism: cobalt fringe, pale halo, ice, an amber core
  vec3 col = VOID + vec3(0.035, 0.040, 0.055) * sheen;
  col += COBALT * smoothstep(0.10, 0.55, sheen) * 0.38;
  col += WHITE  * smoothstep(0.35, 0.85, sheen) * 0.26;
  float warm = smoothstep(0.40, 0.56, fbm(p * 0.55 + vec2(t * 0.04, 2.0)));          // amber lives only in some folds
  float core = smoothstep(0.04, 0.55, hot);
  col += mix(ICE * 0.65, AMBER * 1.05, warm) * core;                  // the hot core: ice, or amber in the warm folds
  col += ICE * smoothstep(0.25, 0.6, sheen) * (1.0 - core) * warm * 0.35;   // an ice rim around the amber

  // calm obsidian behind the copy, the liquid shows at the edges and below
  float port = step(uRes.x, uRes.y);
  float calm = smoothstep(mix(0.05, 0.12, port), mix(0.62, 0.95, port), length((uv - vec2(0.5, mix(0.58, 0.55, port))) * mix(vec2(1.25, 1.6), vec2(1.0, 1.15), port)));
  col = mix(VOID + (col - VOID) * mix(0.28, 0.14, port), col, calm);
  col *= mix(1.0, 0.55, smoothstep(0.55, 1.2, length((uv - 0.5) * vec2(1.1, 1.3))));
  // one-level dither, invisible, only there so dark gradients never band
  col += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  o = vec4(col * uFade, 1.0);
}`;

const VERT = /* glsl */ `#version 300 es
in vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }`;

export default function LiquidChromaticBackground({ videoSrc, poster, timeScale = 0.2, quality = 0.75 }: LiquidChromaticBackgroundProps) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (videoSrc) return;
    const cv = ref.current; if (!cv) return;
    const gl = cv.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
    if (!gl) return;
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const pr = gl.createProgram()!;
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return;
    gl.useProgram(pr);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, "a"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = { res: gl.getUniformLocation(pr, "uRes"), t: gl.getUniformLocation(pr, "uT"), m: gl.getUniformLocation(pr, "uM"), f: gl.getUniformLocation(pr, "uFade") };

    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const size = () => {
      const r = Math.min(devicePixelRatio || 1, 2) * quality;
      cv.width = Math.max(2, Math.round(cv.clientWidth * r)); cv.height = Math.max(2, Math.round(cv.clientHeight * r));
      gl.viewport(0, 0, cv.width, cv.height);
    };
    size(); addEventListener("resize", size);

    let raf = 0, last = performance.now(), t = 7.0, fade = 0, sv = 0, sd = 0;
    const m = { x: 0, y: 0 };
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      // the liquid is stirred by the scroll: speed follows the velocity, then settles back to its own drift
      sv += (Math.min(60, Math.abs(scroll.vel)) - sv) * 0.06; sd += (Math.max(-40, Math.min(40, scroll.vel)) - sd) * 0.05;
      if (!reduce) t += dt * timeScale * (1 + sv * 0.09);
      fade = Math.min(1, fade + dt * 0.8);
      const px = scroll.pointer.x > 1 ? 0 : scroll.pointer.x, py = scroll.pointer.y > 1 ? 0 : scroll.pointer.y;
      m.x += (px - m.x) * 0.03; m.y += (py - m.y) * 0.03;
      gl.uniform2f(U.res, cv.width, cv.height); gl.uniform1f(U.t, t); gl.uniform2f(U.m, m.x, m.y - sd * 0.012); gl.uniform1f(U.f, fade);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      raf = reduce && fade >= 1 ? 0 : requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    const vis = () => { cancelAnimationFrame(raf); if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } };
    document.addEventListener("visibilitychange", vis);
    return () => { cancelAnimationFrame(raf); removeEventListener("resize", size); document.removeEventListener("visibilitychange", vis); };
  }, [videoSrc, timeScale, quality]);

  return (
    <div className="liquid-bg" aria-hidden>
      {videoSrc
        ? <LiquidVideo src={videoSrc} poster={poster} />
        : <canvas ref={ref} className="liquid-canvas" />}
      <i className="liquid-vignette" />
    </div>
  );
}

/**
 * The reference clip is a 720p portrait video. Shown directly on a large screen its compression blocks and banding
 * show, so it is never shown directly: each frame is drawn into a small canvas (the downscale averages the blocks
 * away), smoothed, and the canvas is scaled up with bilinear filtering. On landscape screens the frame is transposed,
 * which fills the frame and keeps the ribbons on the bottom-left to top-right diagonal.
 */
function LiquidVideo({ src, poster }: { src: string; poster?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const vid = useRef<HTMLVideoElement>(null);
  const cvs = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const b = box.current, v = vid.current, c = cvs.current; if (!b || !v || !c) return;
    const ctx = c.getContext("2d", { alpha: false }); if (!ctx) return;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    const LONG = 360; // long side of the working canvas, in pixels
    let land = true, first = true;
    const fit = () => {
      const w = b.clientWidth, h = b.clientHeight; land = w > h;
      if (land) { c.width = LONG; c.height = Math.max(2, Math.round(LONG * h / w)); }
      else { c.height = LONG; c.width = Math.max(2, Math.round(LONG * w / h)); }
      first = true;
    };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(b);
    const draw = () => {
      if (v.readyState < 2) return;
      const vw = v.videoWidth, vh = v.videoHeight;
      // size of the clip once placed: transposed on landscape
      const sw = land ? vh : vw, sh = land ? vw : vh;
      const k = Math.max(c.width / sw, c.height / sh), dw = sw * k, dh = sh * k;
      const ox = (c.width - dw) / 2, oy = (c.height - dh) / 2;
      // blend each new frame over the last one: the codec's per-frame block shimmer averages out, the slow liquid motion stays
      ctx.globalAlpha = first ? 1 : 0.32; first = false;
      ctx.filter = "blur(1.6px)";
      if (land) { ctx.setTransform(0, 1, 1, 0, ox, oy); ctx.drawImage(v, 0, 0, dh, dw); }
      else { ctx.setTransform(1, 0, 0, 1, ox, oy); ctx.drawImage(v, 0, 0, dw, dh); }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
    };
    let raf = 0, alive = true;
    const loop = () => { if (!alive) return; draw(); raf = requestAnimationFrame(loop); };
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    v.addEventListener("loadeddata", draw);
    if (reduce) v.pause(); else { v.playbackRate = 0.8; v.play().catch(() => {}); raf = requestAnimationFrame(loop); }
    const vis = () => {
      cancelAnimationFrame(raf);
      if (document.hidden) v.pause(); else if (!reduce) { v.play().catch(() => {}); raf = requestAnimationFrame(loop); }
    };
    document.addEventListener("visibilitychange", vis);
    return () => { alive = false; cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener("visibilitychange", vis); v.removeEventListener("loadeddata", draw); };
  }, []);
  return (
    <div ref={box} className="liquid-video-box">
      <video ref={vid} className="liquid-source" src={src} poster={poster} muted loop playsInline preload="auto" />
      <canvas ref={cvs} className="liquid-video" />
    </div>
  );
}
