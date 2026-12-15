/**
 * 48-knot closed quadratic Bezier eye contour & stateful morphing engine
 * calibrated to Telo's original M4-A2 ape avatar geometry.
 *
 * Eye-contour interpolation and open-to-smile parametric curve adapted from
 * Monkee Core (https://github.com/zxzin/monkee-core), MIT License,
 * Copyright (c) 2026 zxzin and Monkee Core contributors.
 */
import type { BotAvatarExpression } from '@teachcub/shared';

export const EYE_KNOT_COUNT = 48;
export const EYE_UNIT_SCALE = 25.67;

export const APE_EYE_SHAPES = [
  'neutral',
  'dots',
  'smile',
  'wink',
  'focused',
  'suspect',
  'surprise',
  'squeeze',
  'sad',
  'sleep',
  'love',
  'dizzy'
] as const;

export type ApeEyeShape = (typeof APE_EYE_SHAPES)[number];
export type EyeSide = -1 | 1;
export type EyePair = [number, number];

const { PI, sin, cos, abs, exp } = Math;
const NEUTRAL_HALF_WIDTH = 4.6 / EYE_UNIT_SCALE; // 9.2px width in 160x160 viewBox
const NEUTRAL_HALF_HEIGHT = 7.7 / EYE_UNIT_SCALE; // 15.4px height in 160x160 viewBox
const DOT_RADIUS = 6.2 / EYE_UNIT_SCALE; // 12.4px circle in 160x160 viewBox

const samples = (f: (i: number) => EyePair): EyePair[] =>
  Array.from({ length: EYE_KNOT_COUNT }, (_, i) => f(i));

const clampUnit = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function pill(rx: number, ry: number, angle = 0, dy = 0): EyePair[] {
  return samples((i) => {
    const a = (i * PI * 2) / EYE_KNOT_COUNT;
    const r = Math.min(rx, ry);
    const x = r * sin(a) + (rx - r) * clampUnit(10 * sin(a), -1, 1);
    const y = -r * cos(a) - (ry - r) * clampUnit(10 * cos(a), -1, 1);
    return [x * cos(angle) - y * sin(angle), x * sin(angle) + y * cos(angle) + dy];
  });
}

function sweep(nib: (u: number, theta: number) => EyePair): EyePair[] {
  return samples((i) => {
    if (i < 8) return nib(i / 8, -PI / 2);
    if (i < 16) return nib(1, ((i - 8) * PI) / 8 - PI / 2);
    if (i < 32) return nib(1 - (i - 16) / 8, PI / 2);
    if (i < 40) return nib(-1, ((i - 32) * PI) / 8 + PI / 2);
    return nib((i - 48) / 8, -PI / 2);
  });
}

function arc(bend: number, tilt = 0, width = 0.24, weight = 0.072, dy = 0): EyePair[] {
  const length = width - weight;
  return sweep((u, theta) => {
    const phi = Math.atan2(4 * bend * u + tilt, length) + theta;
    return [
      length * u + weight * cos(phi),
      bend * (2 * u * u - 1) + tilt * u + dy + weight * sin(phi)
    ];
  });
}

function chevron(side: EyeSide, spanX = 0.275, spanY = 0.232, thickness = 0.084): EyePair[] {
  return samples((i) => {
    const a = (i * 2 * PI) / EYE_KNOT_COUNT - PI / 2;
    const u = sin(a);
    return [
      side * (spanX * abs(u) - spanX * 0.49) +
        0.075 * sin(a) * 0.1 +
        (thickness * cos(a)) / Math.sqrt(1 - 0.84 * u * u),
      u * spanY
    ];
  });
}

function smileContour(side: EyeSide, amount = 1): EyePair[] {
  const dot = 0.195;
  const close = 0.24;
  if (amount <= close) {
    const t = amount / close;
    const width = NEUTRAL_HALF_WIDTH + (dot - NEUTRAL_HALF_WIDTH) * t;
    const offset = side * (width - NEUTRAL_HALF_WIDTH);
    return pill(width, NEUTRAL_HALF_HEIGHT + (dot - NEUTRAL_HALF_HEIGHT) * t).map(
      ([x, y]): EyePair => [x + offset, y]
    );
  }
  const t = (amount - close) / (1 - close);
  const tip = dot + (0.088 - dot) * t;
  const span = 0.215 * t;
  const rise = 0.125 * t ** 2.4;
  const radius = (span * span + rise * rise) / (2 * rise);
  const angle = Math.asin(span / radius);
  const tilt = -side * 0.065 * t;
  const outward = side * (span * cos(tilt) + tip - NEUTRAL_HALF_WIDTH) * 0.65;
  return sweep((u, theta) => {
    const turn = angle * u;
    const weight = tip + 0.01 * t * cos((PI * u) / 2) ** 2;
    const x = radius * sin(turn) + weight * cos(turn + theta);
    const y = radius * (1 - cos(turn)) - rise + weight * sin(turn + theta);
    return [
      outward + x * cos(tilt) - y * sin(tilt),
      0.072 * t + x * sin(tilt) + y * cos(tilt)
    ];
  });
}

function outline(name: ApeEyeShape, side: EyeSide): EyePair[] {
  switch (name) {
    case 'neutral':
      return pill(NEUTRAL_HALF_WIDTH, NEUTRAL_HALF_HEIGHT);
    case 'dots':
      return pill(DOT_RADIUS, DOT_RADIUS);
    case 'smile':
      return smileContour(side, 1);
    case 'sleep':
      return arc(-0.048, 0, 0.23, 0.058, 0.078);
    case 'wink':
      return side === 1
        ? chevron(1, 0.255, 0.205, 0.072)
        : pill(NEUTRAL_HALF_WIDTH, NEUTRAL_HALF_HEIGHT, -0.04, -0.018);
    case 'suspect':
      return side === -1
        ? pill(0.18, 0.295, -0.06, -0.035)
        : pill(0.215, 0.112, -0.17, 0.065);
    case 'focused':
      return pill(0.175, 0.235, side * 0.28, 0.03);
    case 'surprise':
      return pill(0.215, 0.332);
    case 'squeeze':
      return chevron(side);
    case 'sad':
      return arc(0.025, side * 0.095, 0.22, 0.076, 0.048);
    case 'love':
      return samples((i) => {
        const a = (2 * PI * i) / EYE_KNOT_COUNT;
        return [
          0.26 * sin(a) ** 3,
          -0.015 * (13 * cos(a) - 5 * cos(2 * a) - 2 * cos(3 * a) - cos(4 * a)) - 0.035
        ];
      });
    case 'dizzy':
      return samples((i) => {
        const f = i < 24 ? i / 23 : (47 - i) / 23;
        const a = -PI / 2 + f * PI * 3;
        const r = 0.24 - 0.18 * f + (i < 24 ? 0.035 : -0.035);
        return [cos(a) * r, sin(a) * r];
      });
  }
}

export function baseExprToEyeConfig(expr: BotAvatarExpression): {
  shape: ApeEyeShape;
  restGazeX: number;
  restGazeY: number;
} {
  switch (expr) {
    case 'dots':
      return { shape: 'dots', restGazeX: 0, restGazeY: 0 };
    case 'happy':
      return { shape: 'smile', restGazeX: 0, restGazeY: 0 };
    case 'wink':
      return { shape: 'wink', restGazeX: 0, restGazeY: 0 };
    case 'focused':
      return { shape: 'focused', restGazeX: 0, restGazeY: 0 };
    case 'look':
      return { shape: 'neutral', restGazeX: 3.2, restGazeY: -1.5 };
    case 'pills':
    default:
      return { shape: 'neutral', restGazeX: 0, restGazeY: 0 };
  }
}

const contourCache = new Map<string, EyePair[]>();

export function eyePoints(name: ApeEyeShape, side: EyeSide, flip = false): EyePair[] {
  const key = `${name}:${side}:${flip ? 1 : 0}`;
  let pts = contourCache.get(key);
  if (!pts) {
    const base = outline(name, flip ? (-side as EyeSide) : side);
    pts = flip
      ? base.map((_, i): EyePair => {
          const [x, y] = base[(EYE_KNOT_COUNT - i) % EYE_KNOT_COUNT];
          return [-x, y];
        })
      : base;
    contourCache.set(key, pts);
  }
  return pts;
}

const round4 = (x: number) => Math.round(x * 10000) / 10000;

export function eyePathOf(pts: EyePair[]): string {
  const mid = (i: number, j: number) =>
    round4((pts[i][j] + pts[(i + 1) % EYE_KNOT_COUNT][j]) * 0.5);
  let path = `M${mid(EYE_KNOT_COUNT - 1, 0)} ${mid(EYE_KNOT_COUNT - 1, 1)}Q`;
  for (let i = 0; i < EYE_KNOT_COUNT; i += 1) {
    path += `${round4(pts[i][0])} ${round4(pts[i][1])} ${mid(i, 0)} ${mid(i, 1)} `;
  }
  return `${path}Z`;
}

export function createApeLid(side: EyeSide, initialShape: ApeEyeShape = 'neutral') {
  const current: EyePair[] = eyePoints(initialShape, side).map(([x, y]) => [x, y]);
  let smileAmount: number | undefined =
    initialShape === 'smile' ? 1 : initialShape === 'neutral' ? 0 : undefined;
  let last = '';
  let active = true;
  let shape: ApeEyeShape = initialShape;
  let mirrored = false;
  let lastBlink = 0;
  let rate = 28;

  return (
    name: ApeEyeShape,
    dt: number,
    blink: number,
    flip = false,
    snap = false
  ): string => {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const safeBlink = Number.isFinite(blink) ? clampUnit(blink, 0, 1) : 0;
    const changed = name !== shape || flip !== mirrored;
    if (!snap && !active && !changed && safeBlink === 0 && last) return last;

    const goal = eyePoints(name, side, flip);
    const crease = eyePoints('sleep', side);
    if (changed) rate = shape === 'smile' && name === 'neutral' ? 18 : 28;
    const blend = snap ? 1 : 1 - exp(-safeDt * rate);
    const interrupted = changed && lastBlink > 0 && safeBlink === 0;
    const target = name === 'smile' ? 1 : name === 'neutral' ? 0 : undefined;
    if (target === undefined || interrupted) smileAmount = undefined;

    let curved: EyePair[] | undefined;
    if (target !== undefined && smileAmount !== undefined && smileAmount !== target && !snap) {
      smileAmount += (target - smileAmount) * blend;
      curved = smileContour(side, smileAmount);
    }

    let delta = 0;
    const visible = samples((i) => {
      const p = current[i];
      const g = goal[i];
      const c = crease[i];
      for (let j = 0; j < 2; j += 1) {
        if (interrupted) p[j] += ((j === 0 ? c[0] : c[1] * 0.59) - p[j]) * lastBlink;
        p[j] = curved ? curved[i][j] : p[j] + (g[j] - p[j]) * blend;
        delta = Math.max(delta, abs(g[j] - p[j]));
      }
      return [p[0] + (c[0] - p[0]) * safeBlink, p[1] + (c[1] * 0.59 - p[1]) * safeBlink];
    });

    if (delta <= 0.0003) smileAmount = target;
    active = delta > 0.0003 || safeBlink > 0;
    shape = name;
    mirrored = flip;
    lastBlink = safeBlink;
    last = eyePathOf(visible);
    return last;
  };
}
