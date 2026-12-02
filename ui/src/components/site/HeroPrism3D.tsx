"use client";
// The hero crystal: a square pyramid rising from the bottom edge. On scroll it lifts to the centre, turns, grows its
// mirrored lower half into an octahedron, then expands and dissolves while the features settle in.
// One custom shader does the optics: per-channel refraction (dispersion) and a reflection into a procedural studio
// of three light sources (glacial cyan left, cobalt low, warm amber right, white from above). Surfaces stay obsidian;
// colour lives only in the refraction and the hairline edges.
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { scroll, clamp, smooth, ramp, lerp, damp } from "@/lib/scroll";

// additive light that does not write the canvas alpha: dark fragments stay see-through over the background fluid
const ADD = { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
  blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor } as const;

const vert = /* glsl */ `
attribute vec3 bary;
varying vec3 vB; varying vec3 vN; varying vec3 vW; varying vec3 vL;
void main() {
  vB = bary; vL = position;
  vN = normalize(transpose(inverse(mat3(modelMatrix))) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const frag = /* glsl */ `
uniform float uT, uDisp, uAlpha, uEdge, uInner;
varying vec3 vB; varying vec3 vN; varying vec3 vW; varying vec3 vL;
const vec3 SKY = vec3(0.66, 0.8, 0.95), BLUE = vec3(0.32, 0.44, 0.72), WARM = vec3(0.95, 0.82, 0.66);
// hard-edged rectangle in direction space
float box(vec2 p, vec2 c, vec2 h) { vec2 q = abs(p - c) - h; return 1.0 - smoothstep(-0.01, 0.022, max(q.x, q.y)); }
// a dark studio lit by a few sharp soft boxes, the way a real glass prism is shot: black around them,
// so the crystal reads as dark glass with geometric patches of light and thin spectral fringes at their edges
vec3 studio(vec3 d) {
  d = normalize(d);
  float a = uT * 0.07; d.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * d.xz;
  vec2 p = d.xy / (abs(d.z) + 0.35);
  float g = 0.6 + 0.4 * smoothstep(-0.7, 0.7, p.y); // light falls off down each panel
  vec3 c = vec3(0.012, 0.018, 0.03) + vec3(0.03, 0.06, 0.1) * smoothstep(-0.2, 1.0, p.y);
  c += SKY * 0.75 * g * box(p, vec2(-0.3, 0.34), vec2(0.36, 0.24));
  c += SKY * 0.55 * g * box(p, vec2(0.2, 0.56), vec2(0.22, 0.14));
  c += vec3(1.0) * 1.9 * box(p, vec2(0.3, 0.08), vec2(0.06, 0.36));
  c += vec3(0.9, 0.94, 1.0) * 1.2 * box(p, vec2(-0.08, 1.0), vec2(0.7, 0.13));
  c += BLUE * 0.6 * g * box(p, vec2(-0.74, -0.22), vec2(0.18, 0.34));
  c += SKY * 0.4 * box(p, vec2(0.66, -0.44), vec2(0.24, 0.11));
  c += BLUE * 0.45 * box(p, vec2(0.02, -0.66), vec2(0.38, 0.09));
  c += WARM * 0.8 * box(p, vec2(0.68, 0.32), vec2(0.05, 0.26));
  c += vec3(0.95, 0.6, 0.42) * 0.45 * box(p, vec2(-1.04, 0.1), vec2(0.05, 0.42));
  c += vec3(0.95, 0.9, 0.75) * 0.6 * box(p, vec2(0.98, -0.05), vec2(0.05, 0.3));
  return c;
}
vec3 disperse(vec3 I, vec3 N, vec3 bend, float spread) {
  vec3 T;
  T.r = studio(refract(I, N, 1.0 / (1.58 - spread)) + bend).r;
  T.g = studio(refract(I, N, 1.0 / 1.60) + bend).g;
  T.b = studio(refract(I, N, 1.0 / (1.62 + spread)) + bend).b;
  return T;
}
void main() {
  vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(cameraPosition - vW), I = -V;
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fr = 0.03 + 0.97 * pow(1.0 - ndv, 5.0);
  float sp = 0.045 * uDisp;
  // straight through and bent by the far face, plus one bounce inside (total internal reflection)
  vec3 back = vec3(-N.x, N.y * 0.3, -N.z), off = vL * vec3(1.25, 0.85, 1.25);
  vec3 T = disperse(I, N, back * 1.1 + off, sp);
  vec3 T2 = disperse(I, N, reflect(back, vec3(0.0, 1.0, 0.0)) * 1.3 - off * 0.7, sp * 1.4);
  vec3 col = T + T2 * 0.55;
  col = mix(col, studio(reflect(I, N)), fr);
  col *= mix(1.0, 0.75, uInner);
  float e = min(vB.x, min(vB.y, vB.z));
  float ridge = 0.35 + 0.65 * smoothstep(-0.5, 1.0, vL.y);
  col += vec3(0.9, 0.94, 1.0) * (1.0 - smoothstep(0.0, 0.004, e)) * uEdge * ridge * 0.8;
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  gl_FragColor = vec4(col, uAlpha * (uInner > 0.5 ? clamp(lum, 0.0, 1.0) * 0.6 : 1.0));
}`;

/** Square pyramid, apex up, an edge facing the camera. Each face carries barycentrics for its hairline edges. */
function pyramid(r: number, h: number, withBase: boolean, flip = false) {
  const s = flip ? -1 : 1, apex = new THREE.Vector3(0, h * s, 0);
  const c = [0, 1, 2, 3].map((k) => new THREE.Vector3(r * Math.sin((k * Math.PI) / 2), 0, r * Math.cos((k * Math.PI) / 2)));
  const pos: number[] = [], bar: number[] = [];
  const tri = (a: THREE.Vector3, b: THREE.Vector3, d: THREE.Vector3, edges = true) => {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(d, a));
    const mid = a.clone().add(b).add(d).divideScalar(3);
    if (n.dot(mid.clone().sub(new THREE.Vector3(0, (h * s) / 3, 0))) < 0) [b, d] = [d, b];
    pos.push(...a.toArray(), ...b.toArray(), ...d.toArray());
    bar.push(...(edges ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : [1, 1, 1, 1, 1, 1, 1, 1, 1]));
  };
  for (let k = 0; k < 4; k++) tri(apex, c[k], c[(k + 1) % 4]);
  if (withBase) { tri(c[0], c[1], c[2], false); tri(c[0], c[2], c[3], false); }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("bary", new THREE.Float32BufferAttribute(bar, 3));
  g.computeVertexNormals();
  return g;
}

function glowTexture() {
  const c = document.createElement("canvas"); c.width = c.height = 128;
  const x = c.getContext("2d")!, g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.18, "rgba(220,240,255,0.55)"); g.addColorStop(0.5, "rgba(125,211,252,0.12)"); g.addColorStop(1, "rgba(125,211,252,0)");
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}


// ---------- light through the prism: one white beam in, a spectral fan out ----------
const beamVert = /* glsl */ `
attribute float hue; varying vec2 vUv; varying float vH;
void main() { vUv = uv; vH = hue; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const beamFrag = /* glsl */ `
uniform float uA, uT, uFan; varying vec2 vUv; varying float vH;
vec3 spectrum(float h) { return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
void main() {
  float across = 1.0 - abs(vUv.y * 2.0 - 1.0);
  if (uFan < 0.5) {
    // the white beam: a hot core, brightest where it meets the glass, fading back toward its source
    float a = pow(across, 14.0) * 0.9 + pow(across, 3.0) * 0.16;
    a *= smoothstep(0.0, 0.55, vUv.x) * (0.85 + 0.15 * sin(uT * 1.7 - vUv.x * 9.0));
    gl_FragColor = vec4(vec3(0.92, 0.97, 1.0) * a * uA, 1.0);
  } else {
    // the fan: hue across its width, falling off with distance, a faint shimmer travelling outward
    vec3 c = spectrum(vH * 0.78) * vec3(1.0, 0.95, 1.15);
    float a = pow(1.0 - vUv.x, 1.6) * smoothstep(0.0, 0.08, vUv.x) * smoothstep(0.0, 0.25, across);
    a *= 0.8 + 0.2 * sin(uT * 1.3 - vUv.x * 14.0);
    gl_FragColor = vec4(c * a * uA * 0.75, 1.0);
  }
}`;
function beamGeo(a: THREE.Vector3, b: THREE.Vector3, w: number) {
  const d = new THREE.Vector3().subVectors(b, a), n = new THREE.Vector3(-d.y, d.x, 0).normalize().multiplyScalar(w / 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([...a.clone().add(n).toArray(), ...a.clone().sub(n).toArray(), ...b.clone().add(n).toArray(), ...b.clone().sub(n).toArray()], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 1, 1, 0], 2));
  g.setAttribute("hue", new THREE.Float32BufferAttribute([0, 0, 0, 0], 1));
  g.setIndex([0, 1, 2, 1, 3, 2]);
  return g;
}
function fanGeo(o: THREE.Vector3, len: number, a0: number, a1: number, segs = 24) {
  const pos: number[] = [], uv: number[] = [], hue: number[] = [], idx: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const f = i / segs, a = lerp(a0, a1, f);
    pos.push(o.x, o.y, o.z, o.x + Math.cos(a) * len, o.y + Math.sin(a) * len, o.z);
    uv.push(0, f, 1, f); hue.push(f, f);
    if (i < segs) { const k = i * 2; idx.push(k, k + 1, k + 3, k, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("hue", new THREE.Float32BufferAttribute(hue, 1));
  g.setIndex(idx);
  return g;
}

const R = 1.62, H = 1.9;

function Prism() {
  const group = useRef<THREE.Group>(null!), spin = useRef<THREE.Group>(null!), lower = useRef<THREE.Mesh>(null!), inner = useRef<THREE.Mesh>(null!), glow = useRef<THREE.Sprite>(null!);
  const { size, setFrameloop } = useThree();
  const geo = useMemo(() => ({ top: pyramid(R, H, true), bottom: pyramid(R, H, false, true), core: pyramid(R * 0.52, H * 0.55, false, true) }), []);
  const u = useMemo(() => ({ uT: { value: 0 }, uDisp: { value: 1 }, uAlpha: { value: 1 }, uEdge: { value: 0.7 }, uInner: { value: 0 } }), []);
  // the core keeps its own uniform objects: sharing them would tie its fade to the shell's
  const ui = useMemo(() => ({ uT: { value: 0 }, uDisp: { value: 1 }, uAlpha: { value: 0 }, uEdge: { value: 0.5 }, uInner: { value: 1 } }), []);
  const mat = useMemo(() => new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, uniforms: u, transparent: true }), [u]);
  const innerMat = useMemo(() => new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, uniforms: ui, transparent: true, depthWrite: false, ...ADD, side: THREE.DoubleSide }), [ui]);
  const tex = useMemo(glowTexture, []);
  // entry on the left face, exit on the right face (in the crystal's resting frame)
  const light = useMemo(() => {
    const E = new THREE.Vector3(-R * 0.42, H * 0.58, 0.25), X = new THREE.Vector3(R * 0.3, H * 0.6, 0.25);
    const dir = new THREE.Vector3(1, -0.2, 0).normalize();
    const bu = { uA: { value: 0 }, uT: { value: 0 }, uFan: { value: 0 } }, fu = { uA: { value: 0 }, uT: bu.uT, uFan: { value: 1 } };
    const mk = (uniforms: Record<string, { value: number }>) => new THREE.ShaderMaterial({ vertexShader: beamVert, fragmentShader: beamFrag, uniforms, transparent: true, depthWrite: false, depthTest: false, ...ADD, side: THREE.DoubleSide });
    return {
      inGeo: beamGeo(E.clone().addScaledVector(dir, -9), E, 0.16), thruGeo: beamGeo(E, X, 0.05), fanGeo: fanGeo(X, 7, -0.03, -0.3),
      beam: mk(bu), fan: mk(fu), bu, fu,
    };
  }, []);
  const s = useRef({ h: 0, px: 0, py: 0 });
  const gone = useRef(false); // true once the crystal has fully dissolved, so the last frame drawn is an empty one

  // stop drawing once the crystal has dissolved; resume when scrolled back
  useEffect(() => {
    let on = true;
    const id = setInterval(() => { const want = scroll.hero < 0.9 || !gone.current; if (want !== on) { on = want; setFrameloop(want ? "always" : "never"); } }, 120);
    return () => clearInterval(id);
  }, [setFrameloop]);

  useFrame((st, dt) => {
    const d = Math.min(dt, 0.05), k = s.current;
    k.h = damp(k.h, scroll.hero, 9, d);
    const p = scroll.pointer, has = p.x < 5;
    k.px = damp(k.px, has ? p.x : 0, 3, d); k.py = damp(k.py, has ? p.y : 0, 3, d); // heavy, Apple-like inertia
    const h = k.h, t = st.clock.elapsedTime;
    const aspect = size.width / size.height, fit = clamp(aspect / 1.45, 0.52, 1);
    const halfH = Math.tan(THREE.MathUtils.degToRad(17.5)) * 7.5; // visible half height at z = 0

    const rise = smooth(ramp(h, 0.02, 0.5)), morph = smooth(ramp(h, 0.12, 0.5)), out = smooth(ramp(h, 0.46, 0.74));
    // anchored: base a little below the frame's bottom edge; lifted: the octahedron's centre on the middle of the screen
    const yRest = -halfH - 0.42 * fit, yUp = -0.05;
    group.current.position.y = lerp(yRest, yUp, rise) + out * 0.35;
    const sc = fit * lerp(0.82, 0.74, rise) * lerp(1, 1.9, out);
    group.current.scale.setScalar(sc);
    spin.current.rotation.set(
      lerp(0, 0.28, rise) * (1 - out) + k.py * 0.06,
      t * 0.06 + rise * Math.PI * 0.5 + out * 0.6 + k.px * 0.12,
      lerp(0, -0.08, rise) * (1 - out));
    lower.current.scale.y = Math.max(0.001, morph);
    lower.current.visible = morph > 0.002;
    inner.current.scale.setScalar(lerp(0.0001, 1, morph));

    gone.current = out > 0.999;
    // the light only plays on the resting crystal; it fades as the crystal starts to lift
    const lit = (1 - smooth(ramp(h, 0.0, 0.14))) * smooth(clamp((t - 0.6) / 1.6));
    light.bu.uT.value = t; light.bu.uA.value = lit * 0.9; light.fu.uA.value = lit;
    u.uT.value = t; u.uDisp.value = 1 + rise * 0.6 + out * 0.9; u.uAlpha.value = 1 - out; u.uEdge.value = lerp(0.7, 0.95, rise) * (1 - out);
    ui.uT.value = t; ui.uDisp.value = u.uDisp.value; ui.uEdge.value = 0.5 * (1 - out); ui.uAlpha.value = (1 - out) * lerp(0.55, 1, morph);
    // apex bloom: at the tip while resting, on the centre once lifted
    glow.current.position.set(0, lerp(H, 0, rise), 0.05);
    const gl = (0.2 + 0.03 * Math.sin(t * 0.8)) * lerp(1, 1.25, rise) * (1 - out);
    glow.current.scale.setScalar(lerp(0.9, 1.6, rise));
    (glow.current.material as THREE.SpriteMaterial).opacity = gl;
  });

  return (
    <group ref={group}>
      <mesh geometry={light.inGeo} material={light.beam} renderOrder={2} />
      <mesh geometry={light.fanGeo} material={light.fan} renderOrder={2} />
      <group ref={spin}>
        <mesh geometry={geo.top} material={mat} />
        <mesh ref={lower} geometry={geo.bottom} material={mat} />
        <mesh ref={inner} geometry={geo.core} material={innerMat} position-y={H * 0.42} />
      </group>
      <mesh geometry={light.thruGeo} material={light.beam} renderOrder={6} />
      <sprite ref={glow} renderOrder={5}>
        <spriteMaterial map={tex} transparent depthWrite={false} depthTest={false} {...ADD} />
      </sprite>
    </group>
  );
}

export default function HeroPrism3D() {
  return (
    <div className="prism-canvas" aria-hidden>
      <Canvas dpr={[1, 2]} gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }} camera={{ fov: 35, position: [0, 0, 7.5] }}
        onCreated={({ gl }) => { gl.setClearColor(0x000000, 0); gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = 0.95; }}>
        <Prism />
      </Canvas>
    </div>
  );
}
