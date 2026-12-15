/**
 * AI lifecycle state machine, one-shot interactive reactions, natural 12ms-staggered
 * blinking, and secondary ear/headwear springs for Telo's M4-A2 ape avatar
 * (calibrated to the approved "灵动伙伴" lively profile).
 *
 * State blending, blink scheduling, and secondary spring logic adapted from
 * Monkee Core (https://github.com/zxzin/monkee-core), MIT License,
 * Copyright (c) 2026 zxzin and Monkee Core contributors.
 */
import type { BotAvatarExpression } from '@teachcub/shared';
import { baseExprToEyeConfig, type ApeEyeShape, type EyeSide } from './ape-eyes';
import { createApePerformer, type ApePoint, type ApeTemperament } from './ape-performer';

export const APE_STATES = [
  'idle',
  'listening',
  'thinking',
  'working',
  'speaking',
  'success',
  'error',
  'sleeping'
] as const;

export type ApeMotionState = (typeof APE_STATES)[number];

export const APE_ACTIONS = [
  'tap',
  'pet',
  'ear',
  'hat',
  'wink',
  'nod',
  'jump',
  'dizzy'
] as const;

export type ApeAction = (typeof APE_ACTIONS)[number];

export const MAX_GAZE_X = 5.2;
export const MAX_GAZE_Y = 3.6;

export interface ApeCues {
  state: ApeMotionState;
  baseExpr: BotAvatarExpression;
  pointer?: ApePoint;
  pressing: boolean;
  reduced: boolean;
  preview: boolean;
  hasTopAcc: boolean;
  /** Static horizontal eye center shift relative to x=80 (e.g., +3.1 for right, 0 for center, -3.1 for left). */
  baseShiftX?: number;
}

export interface ApePose {
  dx: number;
  dy: number;
  angle: number;
  squash: number;
  breath: number;
  gx: number;
  gy: number;
  earL: number;
  earR: number;
  hatY: number;
  hatAngle: number;
  face: ApeEyeShape;
  flip: boolean;
  eyeScaleL: number;
  eyeScaleR: number;
  blush: number;
  blinkL: number;
  blinkR: number;
  action: ApeAction | undefined;
}

const { PI, sin, cos, exp, abs } = Math;

const ACTION_DURATIONS: Record<ApeAction, number> = {
  tap: 0.62,
  pet: 0.98,
  ear: 0.72,
  hat: 0.72,
  wink: 0.56,
  nod: 0.72,
  jump: 0.9,
  dizzy: 1.55
};

const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
const ramp = (t: number) => {
  const c = clamp(t);
  return c * c * (3 - 2 * c);
};
const bell = (t: number) => sin(PI * clamp(t));
const damp = (t: number, f: number, k: number) => (t < 0 ? 0 : sin(f * t) * exp(-k * t));
const blinkAt = (t: number) => ramp(t / 0.055) * (1 - ramp((t - 0.078) / 0.102));

export function createApeMotion(temperament: ApeTemperament, seed: number) {
  const safeSeed = Number.isFinite(seed) ? seed : 1;
  const actor = createApePerformer({ temperament, seed: safeSeed });
  const phase = safeSeed * 1.37;

  let time = 0;
  let entered = 0;
  let mode: ApeMotionState | undefined;
  let action: ApeAction | undefined;
  let at = 0;
  let side: EyeSide = 1;

  let blink = -1;
  let blinks = 0;
  let warmth = 0;
  let nextBlink = 1.6 + 1.5 * abs(sin(safeSeed * 12.87));

  let earL = 0;
  let earR = 0;
  let hatY = 0;
  let hatAngle = 0;
  let prevY = 0;
  let prevAngle = 0;

  const body = {
    dx: 0,
    dy: 0,
    angle: 0,
    squash: 0,
    gx: 0,
    gy: 0
  };

  function play(name: ApeAction, direction: EyeSide = 1) {
    if (!(name in ACTION_DURATIONS)) return;
    action = name;
    at = time;
    side = direction === -1 ? -1 : 1;
  }

  function stopAction() {
    action = undefined;
  }

  function resetInput() {
    actor.reset();
    action = undefined;
  }

  function step(rawDt: number, c: ApeCues, snap = false): ApePose {
    const dt = Number.isFinite(rawDt) ? clamp(rawDt, 0, 0.058) : 0;
    const fixed = Boolean(c.reduced || c.preview);
    if (!fixed) time += dt;

    if (mode !== c.state) {
      entered = time;
      mode = c.state;
    }

    const t = fixed ? 0 : time;
    const age = fixed ? 1.12 : t - entered;
    const elapsed = t - at;
    if (action && elapsed >= ACTION_DURATIONS[action]) {
      action = undefined;
    }

    const isSleep = mode === 'sleeping';
    const rawPointer =
      !fixed &&
      !isSleep &&
      c.pointer &&
      Number.isFinite(c.pointer.x) &&
      Number.isFinite(c.pointer.y)
        ? c.pointer
        : undefined;
    const p = actor.step(t * 1000, rawPointer);
    const follow = Boolean(rawPointer);

    const restEye = baseExprToEyeConfig(c.baseExpr);
    let gx = follow ? p.gaze.x * 24 : restEye.restGazeX;
    let gy = follow ? p.gaze.y * 22 : restEye.restGazeY;
    let dx = follow ? p.x * 22 : 0;
    let dy = follow ? p.y * 20 : 0;
    let angle = follow ? p.angle : 0;
    let ear = follow ? p.ear * 20 : 0;
    let split = 0;
    let hatLift = follow ? p.hat * 20 : 0;
    let squash = 0;
    let eyeScaleL = 1;
    let eyeScaleR = 1;
    let face: ApeEyeShape = restEye.shape;
    let flip = false;

    const breath = fixed ? 0 : sin(t * 2.45 + phase);
    const jumpScale = c.hasTopAcc ? 0.72 : 1;

    switch (mode) {
      case 'idle': {
        if (!follow && !fixed) {
          const cycle = (t + phase * 0.3) % 7.9;
          const glance = ramp((cycle - 3.1) / 0.14) * (1 - ramp((cycle - 4.07) / 0.2));
          const dir = Math.floor((t + phase * 0.3) / 7.9) % 2 ? -1 : 1;
          gx = restEye.restGazeX + 3.1 * glance * dir;
          gy = restEye.restGazeY - 1.3 * glance;
          angle = 1.15 * sin(t * 1.65 + phase) + dir * glance * 3.1;
          split = 2.4 * damp(cycle - 3.15, 22, 5);
        } else if (follow && p.intent === 'recoil') {
          face = 'surprise';
        }
        break;
      }
      case 'listening': {
        angle += -6.5 + 1.3 * breath;
        dx -= 2.0;
        dy -= 1.2;
        split = -2.6 - 1.1 * sin(age * 5.6);
        if (!follow) {
          gx = -2.8;
          gy = -1.3;
        }
        eyeScaleL = 1.05;
        eyeScaleR = 0.9;
        break;
      }
      case 'thinking': {
        const shift = fixed ? 1 : Math.tanh(3 * cos(age * 2.08));
        gx = 4.2 * shift;
        gy = -2.4;
        angle = 6.2 * shift;
        face = 'suspect';
        flip = shift < 0;
        break;
      }
      case 'working': {
        const scan = Math.tanh(2.1 * sin(age * 4.25 + 0.41));
        gx = 4.0 * scan;
        gy = 1.9;
        angle = 3.4 * scan;
        dy = 1.4;
        face = 'focused';
        split = 1.4 * scan;
        break;
      }
      case 'speaking': {
        const beat = fixed
          ? 0.55
          : 0.45 + 0.45 * sin(age * 8.2) * (0.65 + 0.35 * sin(age * 3.1));
        squash = 0.045 * (beat - 0.4);
        dy = -beat * 2.6;
        angle += sin(age * 5.2) * 2.8;
        split = -1.5 * beat;
        eyeScaleL = 1 + 0.08 * beat;
        eyeScaleR = 1 - 0.14 * beat;
        break;
      }
      case 'success': {
        face = 'smile';
        dy = -1.8;
        angle = -5.2;
        ear = -2.2;
        if (!fixed) {
          dy -= 8.5 * bell((age - 0.06) / 0.45) * jumpScale;
          squash += 0.07 * damp(age, 15, 3.4);
        }
        break;
      }
      case 'error': {
        face = 'sad';
        angle = 5.5;
        dy = 2.0;
        ear = 4.2;
        gx *= 0.45;
        gy = 1.6;
        squash = 0.025;
        if (!fixed) {
          dx += 6.2 * damp(age, 28, 4.6);
          angle += 10.5 * damp(age, 26, 4.5);
        }
        break;
      }
      case 'sleeping': {
        const sb = fixed ? 0 : sin(age * 1.85);
        face = 'sleep';
        angle = 8.5 + 1.6 * sb;
        dy = 3.4 + 0.9 * sb;
        ear = 3.2;
        gx = 0;
        gy = 1.2;
        squash = 0.048 + 0.014 * sb;
        break;
      }
    }

    if (action && !fixed) {
      const u = elapsed / ACTION_DURATIONS[action];
      const env = ramp(u * 7) * (1 - ramp((u - 0.72) / 0.28));
      switch (action) {
        case 'tap':
          squash += 0.11 * damp(elapsed, 21, 6);
          dy += 4.2 * damp(elapsed, 17, 5.9);
          angle += side * 9.5 * damp(elapsed, 15, 4.9);
          if (u < 0.19) face = 'squeeze';
          else if (u < 0.78) face = 'smile';
          break;
        case 'pet':
          if (u < 0.88) face = 'smile';
          angle += 4 * env;
          ear += 2.2 * env;
          break;
        case 'ear':
        case 'wink':
          if (u < 0.7) {
            face = 'wink';
            flip = side < 0;
          }
          angle += side * 8.5 * env;
          split += side * 8.0 * damp(elapsed, 22, 4.7);
          ear += 1.5 * env;
          break;
        case 'hat':
          hatLift -= 8.8 * bell(u * 1.62) * jumpScale;
          angle += 6.2 * env;
          gy = -2.8;
          if (u < 0.46) face = 'surprise';
          break;
        case 'nod':
          dy += 4.4 * bell(u * 2.3) + 2.8 * bell((u - 0.434) * 2.3);
          angle += 3.5 * env;
          gy += 2.2 * env;
          squash += 0.04 * env;
          break;
        case 'jump': {
          const flight = clamp((elapsed - 0.13) / 0.44);
          dy += (2.4 * bell(elapsed / 0.13) - 48 * flight * (1 - flight)) * jumpScale;
          squash +=
            0.095 * bell(elapsed / 0.13) -
            0.055 * bell(flight) +
            0.12 * damp(elapsed - 0.57, 23, 9);
          angle += 7.5 * sin(2 * PI * flight);
          hatLift -= 5.8 * bell((elapsed - 0.21) / 0.48) * jumpScale;
          if (u < 0.14 || (elapsed > 0.56 && elapsed < 0.7)) face = 'squeeze';
          else if (elapsed <= 0.56) face = 'smile';
          break;
        }
        case 'dizzy':
          face = 'dizzy';
          gx = 1.6 * cos(t * 13);
          gy = 1.2 * sin(t * 13);
          angle = 11.5 * sin(elapsed * 12) * env;
          dx = 3.2 * cos(elapsed * 12) * env;
          split = 3.0 * sin(elapsed * 15);
          break;
      }
    }

    if (c.pressing && !fixed) {
      face = 'smile';
      angle = clamp((rawPointer?.x ?? 0) * 10, -10, 10);
      dy = 2.2;
      gx *= 0.48;
      gy *= 0.58;
      ear = 2.4;
    }

    const smiling = face === 'smile';
    warmth = fixed || snap ? Number(smiling) : clamp(warmth + dt * (smiling ? 4 : -6));
    const blush = ramp((warmth - 0.24) / 0.76);
    gx *= 1 - 0.45 * blush;
    gy = lerp(gy, 0.4 * gy - 0.7, blush);
    ear -= 1.6 * blush;

    // Asymmetric white FACE_PATH safe gaze clamp
    const shiftX = Number.isFinite(c.baseShiftX) ? c.baseShiftX! : 0;
    const minGx = Math.max(-MAX_GAZE_X, -5.8 - shiftX);
    const maxGx = Math.min(MAX_GAZE_X, 5.8 - shiftX);
    gx = clamp(gx, minGx, maxGx);
    gy = clamp(gy, -3.4, 3.2);

    if (fixed) {
      dx *= 0.45;
      dy *= 0.55;
      angle *= 0.7;
    }

    const move = (a: number, b: number, rate: number) =>
      snap || fixed ? b : lerp(a, b, 1 - exp(-dt * rate));

    const target = { dx, dy, angle, squash, gx, gy };
    for (const key of Object.keys(body) as (keyof typeof body)[]) {
      const rate =
        key === 'gx' || key === 'gy'
          ? 41
          : key === 'squash'
            ? 42
            : key === 'angle'
              ? 16
              : key === 'dy'
                ? 32
                : 20;
      body[key] = move(body[key], target[key], rate);
    }

    const vertVel = fixed || snap ? 0 : clamp((body.dy - prevY) / Math.max(dt, 0.008), -70, 70);
    const turnVel =
      fixed || snap ? 0 : clamp((body.angle - prevAngle) / Math.max(dt, 0.008), -130, 130);
    earL = move(earL, ear - split - vertVel * 0.08 + turnVel * 0.025, 21);
    earR = move(earR, ear + split - vertVel * 0.08 - turnVel * 0.025, 24);
    hatY = move(hatY, hatLift - Math.max(0, vertVel) * 0.085, 21);
    hatAngle = move(hatAngle, -turnVel * 0.055, 15);
    prevY = body.dy;
    prevAngle = body.angle;

    const canBlink =
      !fixed &&
      !c.pressing &&
      (face === 'neutral' || face === 'dots' || face === 'focused' || face === 'suspect');
    if (!canBlink) {
      blink = -1;
      nextBlink = Math.max(nextBlink, t + 0.22);
    } else if (t >= nextBlink) {
      blink = t;
      blinks += 1;
      nextBlink = t + 2.25 + 2.4 * abs(sin(phase + blinks * 8.9));
      if (blinks % 4 === 2) nextBlink = t + 0.275;
    }

    return {
      dx: body.dx,
      dy: body.dy,
      angle: body.angle,
      squash: body.squash,
      breath,
      gx: body.gx,
      gy: body.gy,
      earL: clamp(earL, -7.5, 7.5),
      earR: clamp(earR, -7.5, 7.5),
      hatY: clamp(hatY, -10, 6),
      hatAngle: clamp(hatAngle, -12, 12),
      face,
      flip,
      eyeScaleL,
      eyeScaleR,
      blush,
      blinkL: canBlink ? blinkAt(t - blink) : 0,
      blinkR: canBlink ? blinkAt(t - blink - 0.012) : 0,
      action: fixed ? undefined : action
    };
  }

  return { step, play, stopAction, resetInput };
}
