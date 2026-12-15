/**
 * Pointer gaze tracking, temperament physics, rapid-approach recoil habituation,
 * and hold-near relaxation for Telo's M4-A2 ape avatar.
 *
 * Adapted from Monkee Core (https://github.com/zxzin/monkee-core), MIT License,
 * Copyright (c) 2026 zxzin and Monkee Core contributors.
 */
import type { BotAvatarShape } from '@teachcub/shared';

export type ApeTemperament = 'curious' | 'careful' | 'playful';
export type ApePoint = { x: number; y: number };
export type ApePerformerIntent = 'idle' | 'curious' | 'recoil' | 'relax';

export interface ApePerformerFrame {
  intent: ApePerformerIntent;
  gaze: ApePoint;
  x: number;
  y: number;
  angle: number;
  ear: number;
  hat: number;
}

const TRAITS: Record<ApeTemperament, { caution: number; lean: number; spring: number }> = {
  curious: { caution: 0.68, lean: 1, spring: 1 },
  careful: { caution: 1, lean: 0.55, spring: 0.77 },
  playful: { caution: 0.36, lean: 1.3, spring: 1.28 }
};

export function shapeToTemperament(shape: BotAvatarShape): ApeTemperament {
  if (shape === 'upright') return 'careful';
  if (shape === 'chubby' || shape === 'bigear') return 'playful';
  return 'curious';
}

function createInitialState() {
  return {
    time: -Infinity,
    startleAt: -Infinity,
    nearSince: Infinity,
    previousDistance: Infinity,
    fright: 0,
    visits: 0,
    x: 0,
    y: 0,
    angle: 0,
    ear: 0,
    hat: 0,
    gaze: { x: 0, y: 0 }
  };
}

export function createApePerformer({
  temperament,
  seed
}: {
  temperament: ApeTemperament;
  seed: number;
}) {
  const trait = TRAITS[temperament] || TRAITS.curious;
  const phase = Number.isFinite(seed) ? seed * 1.794 : 0;
  let s = createInitialState();

  function reset() {
    s = createInitialState();
  }

  function step(nowMs: number, pointer?: ApePoint): ApePerformerFrame {
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    if (safeNow < s.time) reset();
    const elapsed = safeNow - s.time;
    const dt = Math.min(100, Number.isFinite(elapsed) ? Math.max(0, elapsed) : 16);
    const ease = (v: number, target: number, ms: number) =>
      target + (v - target) * Math.exp((-dt * trait.spring) / ms);
    const clock = safeNow * 0.001 + phase;
    const aim =
      pointer && Number.isFinite(pointer.x) && Number.isFinite(pointer.y)
        ? pointer
        : undefined;

    let intent: ApePerformerIntent = 'idle';
    if (safeNow - s.startleAt > 8000) s.visits = 0;

    if (aim) {
      const d = Math.hypot(aim.x, aim.y);
      const closing = ((s.previousDistance - d) * 1000) / Math.max(1, elapsed);
      if (
        elapsed <= 180 &&
        Number.isFinite(s.previousDistance) &&
        s.previousDistance > 1.45 &&
        d <= 1.45 &&
        closing > 5 &&
        safeNow - s.startleAt > 570
      ) {
        s.fright = trait.caution / (1 + 0.85 * s.visits++);
        s.startleAt = safeNow;
      }
      s.nearSince =
        d <= 1.18 && Math.abs(closing) < 3 ? Math.min(s.nearSince, safeNow) : Infinity;
      s.previousDistance = d;
      intent =
        safeNow - s.startleAt < 390
          ? 'recoil'
          : safeNow - s.nearSince > 480
            ? 'relax'
            : 'curious';
    } else {
      s.previousDistance = s.nearSince = Infinity;
    }

    const dir = Math.max(-1, Math.min(1, aim?.x ?? 0));
    const push =
      intent === 'recoil'
        ? s.fright * Math.sin(((safeNow - s.startleAt) * Math.PI) / 390)
        : 0;
    const relax = intent === 'relax';
    const tilt = relax ? 1.55 : 1;
    const previousY = s.y;

    s.x = ease(s.x, dir * (0.106 * trait.lean * tilt - push * 0.36), push ? 55 : 138);
    s.y = ease(
      s.y,
      push * 0.15 + (relax ? -0.05 : 0) + 0.015 * Math.sin(clock * 2.8),
      95
    );
    s.angle = ease(
      s.angle,
      dir * (6.2 * tilt * trait.lean - 20 * push) + Math.sin(clock * 2.2) * 0.7,
      push ? 66 : 165
    );

    const a = (s.angle * Math.PI) / 180;
    const dx = aim ? aim.x - s.x : 0;
    const dy = aim ? aim.y - s.y : 0;
    const rx = dx * Math.cos(a) + dy * Math.sin(a);
    const ry = dy * Math.cos(a) - dx * Math.sin(a);
    const dist = Math.hypot(rx, ry, 1.12);
    s.gaze = {
      x: ease(s.gaze.x, (0.24 * rx) / dist, 68),
      y: ease(s.gaze.y, (0.16 * ry) / dist, 68)
    };

    const twitch = Math.max(
      -0.09,
      Math.min(0.09, ((s.y - previousY) * 45) / Math.max(8, dt))
    );
    s.ear = ease(s.ear, -0.1 * push + (relax ? 0.05 : 0) - twitch, 41);
    s.hat = ease(s.hat, -push * 0.18 - twitch * 2.4, 72);
    s.time = safeNow;

    return {
      intent,
      gaze: { x: s.gaze.x, y: s.gaze.y },
      x: s.x,
      y: s.y,
      angle: s.angle,
      ear: s.ear,
      hat: s.hat
    };
  }

  return { step, reset };
}
