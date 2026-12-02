// Scroll state shared with the 3D prism without React renders. Read in useFrame.
// hero: 0..1 through the hero → features morph. pointer: -1..1, 9 = never moved.
// vel: smooth-scroll velocity in px per frame, signed.
// lenis: the smooth scroller, when running (null with reduced motion).
export const scroll: { hero: number; vel: number; pointer: { x: number; y: number }; lenis: { scrollTo: (t: number, o?: object) => void } | null } = { hero: 0, vel: 0, pointer: { x: 9, y: 9 }, lenis: null };

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const smooth = (t: number) => t * t * (3 - 2 * t);
export const ramp = (p: number, a: number, b: number) => clamp((p - a) / (b - a));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const damp = (cur: number, to: number, k: number, dt: number) => cur + (to - cur) * (1 - Math.exp(-k * dt));
