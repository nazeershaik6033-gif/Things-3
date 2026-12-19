import { createSpring, type Spring, type SpringOpts } from '../../gestures/springs';
import { motionLevel } from '../../app/motion';

/** Every moving property of a note is its own spring: where it is, how big,
 *  how tilted, how lifted, and how far its corner has curled. A layout change,
 *  a drag, a peel and the editor all just aim these springs somewhere new, so
 *  any motion can be interrupted mid-flight by the next one and carry its
 *  speed into it. That's what makes it feel like paper and not like slides. */

export interface NoteRect {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  scale?: number;
}

/** Springs by motion level: a soft overshoot on rich, critically damped on
 *  subtle; off jumps. */
export function noteSpring(kind: 'move' | 'lift' | 'peel' = 'move'): SpringOpts | null {
  const l = motionLevel();
  if (l === 'off') return null;
  if (kind === 'lift') return l === 'rich' ? { stiffness: 620, damping: 30 } : { stiffness: 620, damping: 50 };
  if (kind === 'peel') return { stiffness: 260, damping: 26 };
  return l === 'rich'
    ? { stiffness: 330, damping: 25, restDelta: 0.3, restSpeed: 4 }
    : { stiffness: 420, damping: 42, restDelta: 0.3, restSpeed: 4 };
}

export class NoteMotion {
  readonly el: HTMLElement;
  x: Spring;
  y: Spring;
  w: Spring;
  h: Spring;
  rot: Spring;
  scale: Spring;
  peel: Spring;
  private raf = 0;
  /** True once the note has been placed at least once (first placement jumps). */
  placed = false;

  constructor(el: HTMLElement) {
    this.el = el;
    const dirty = () => this.schedule();
    this.x = createSpring(0, dirty);
    this.y = createSpring(0, dirty);
    this.w = createSpring(140, dirty);
    this.h = createSpring(140, dirty);
    this.rot = createSpring(0, dirty);
    this.scale = createSpring(1, dirty);
    this.peel = createSpring(0, dirty);
  }

  /** Springs step in one shared rAF loop; batch our style writes into one
   *  per frame however many springs moved. */
  private schedule(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.paint();
    });
  }

  paint(): void {
    const s = this.el.style;
    const w = this.w.value;
    s.setProperty('--w', `${w.toFixed(2)}px`);
    s.height = `${this.h.value.toFixed(2)}px`;
    s.transform = `translate3d(${this.x.value.toFixed(2)}px, ${this.y.value.toFixed(2)}px, 0) rotate(${this.rot.value.toFixed(2)}deg) scale(${this.scale.value.toFixed(4)})`;
    const p = this.peel.value;
    s.setProperty('--peel', `${Math.max(0, p).toFixed(2)}px`);
    this.el.classList.toggle('peeling', p > 0.5);
  }

  /** Jump there with no animation. */
  set(r: NoteRect): void {
    this.x.set(r.x);
    this.y.set(r.y);
    this.w.set(r.w);
    this.h.set(r.h);
    this.rot.set(r.rot);
    this.scale.set(r.scale ?? 1);
    this.placed = true;
    this.paint();
  }

  /** Spring there. `delay` staggers a cascade (layout switches). */
  to(r: NoteRect, opts: { delay?: number; velocity?: { x?: number; y?: number }; spring?: SpringOpts | null; onRest?: () => void } = {}): void {
    const sp = opts.spring === undefined ? noteSpring() : opts.spring;
    if (!sp || !this.placed) {
      this.set(r);
      opts.onRest?.();
      return;
    }
    const go = () => {
      for (const s of [this.x, this.y, this.w, this.h, this.rot, this.scale]) s.tune(sp);
      this.x.to(r.x, { velocity: opts.velocity?.x, onRest: opts.onRest });
      this.y.to(r.y, { velocity: opts.velocity?.y });
      this.w.to(r.w);
      this.h.to(r.h);
      this.rot.to(r.rot);
      this.scale.to(r.scale ?? 1);
    };
    if (opts.delay && opts.delay > 0) setTimeout(go, opts.delay);
    else go();
  }

  get rect(): NoteRect {
    return { x: this.x.value, y: this.y.value, w: this.w.value, h: this.h.value, rot: this.rot.value, scale: this.scale.value };
  }

  stop(): void {
    for (const s of [this.x, this.y, this.w, this.h, this.rot, this.scale, this.peel]) s.stop();
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
}

/** A promise for "after this many ms", for sequencing the multi-step motions. */
export function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
