import assert from 'node:assert/strict';
import test from 'node:test';
import {
  APE_EYE_SHAPES,
  EYE_KNOT_COUNT,
  EYE_UNIT_SCALE,
  baseExprToEyeConfig,
  createApeLid,
  eyePoints
} from '../src/avatar/ape-eyes';
import {
  APE_ACTIONS,
  APE_STATES,
  MAX_GAZE_X,
  MAX_GAZE_Y,
  createApeMotion,
  type ApeCues
} from '../src/avatar/ape-motion';
import { getActiveApeFrameCount, hashSeed, subscribeApeFrame } from '../src/avatar/ape-clock';
import { shapeToTemperament } from '../src/avatar/ape-performer';
import { deriveAuthApeState, deriveChannelApeState } from '../src/avatar/ape-state';

test('all 12 eye shapes produce 48 valid finite knots and closed quadratic SVG paths', () => {
  for (const side of [-1, 1] as const) {
    const lid = createApeLid(side);
    const seen = new Set<string>();
    for (const shape of APE_EYE_SHAPES) {
      const pts = eyePoints(shape, side);
      assert.equal(pts.length, EYE_KNOT_COUNT);
      const mid = lid(shape, 1 / 60, 0);
      const settled = lid(shape, 0, 0, false, true);
      assert.equal((settled.match(/Q/g) || []).length, 1);
      assert.equal(/NaN|Infinity/.test(settled), false);
      assert.ok(settled.endsWith('Z'));
      assert.equal(lid('neutral', 0, 0), settled);
      if (shape !== 'neutral') assert.notEqual(mid, settled);
      seen.add(settled);
    }
    assert.equal(seen.size, 12);
  }
});

test('neutral and dots eye contours match M4-A2 static pixel dimensions (9.2x15.4 and r=6.2)', () => {
  const measure = (shape: 'neutral' | 'dots') => {
    const pts = eyePoints(shape, -1);
    const xs = pts.map(([x]) => x * EYE_UNIT_SCALE);
    const ys = pts.map(([, y]) => y * EYE_UNIT_SCALE);
    return {
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys)
    };
  };
  const pill = measure('neutral');
  assert.ok(Math.abs(pill.width - 9.2) < 0.25, `expected pill width ~9.2, got ${pill.width}`);
  assert.ok(Math.abs(pill.height - 15.4) < 0.25, `expected pill height ~15.4, got ${pill.height}`);

  const dot = measure('dots');
  assert.ok(Math.abs(dot.width - 12.4) < 0.25, `expected dot diameter ~12.4, got ${dot.width}`);
  assert.ok(Math.abs(dot.height - 12.4) < 0.25, `expected dot height ~12.4, got ${dot.height}`);
});

test('baseExprToEyeConfig maps all 6 Telo BotAvatarExpression presets accurately', () => {
  assert.deepEqual(baseExprToEyeConfig('pills'), { shape: 'neutral', restGazeX: 0, restGazeY: 0 });
  assert.deepEqual(baseExprToEyeConfig('dots'), { shape: 'dots', restGazeX: 0, restGazeY: 0 });
  assert.deepEqual(baseExprToEyeConfig('happy'), { shape: 'smile', restGazeX: 0, restGazeY: 0 });
  assert.deepEqual(baseExprToEyeConfig('wink'), { shape: 'wink', restGazeX: 0, restGazeY: 0 });
  assert.deepEqual(baseExprToEyeConfig('focused'), { shape: 'focused', restGazeX: 0, restGazeY: 0 });
  assert.deepEqual(baseExprToEyeConfig('look'), { shape: 'neutral', restGazeX: 3.2, restGazeY: -1.5 });
});

test('smile contour keeps symmetric inner gap and morphs continuously without reopening when interrupting a blink', () => {
  const leftPts = eyePoints('smile', -1);
  const rightPts = eyePoints('smile', 1);
  const leftMaxX = Math.max(...leftPts.map(([x]) => x * EYE_UNIT_SCALE));
  const rightMinX = Math.min(...rightPts.map(([x]) => x * EYE_UNIT_SCALE));
  const gapPx = 31 - leftMaxX + rightMinX;
  assert.ok(gapPx > 10, `expected smile gap > 10px, got ${gapPx}`);

  const lid = createApeLid(-1);
  const midBlink = lid('neutral', 1 / 60, 0.92);
  assert.equal(lid('smile', 0, 0), midBlink);
});

const baseCues: ApeCues = {
  state: 'idle',
  baseExpr: 'pills',
  pressing: false,
  reduced: false,
  preview: false,
  hasTopAcc: false
};

test('all 8 one-shot actions complete and settle into a new state changed mid-flight', () => {
  const m = createApeMotion('curious', 9);
  for (const action of APE_ACTIONS) {
    m.play(action, 1);
    m.step(0.03, baseCues);
    const nextCues: ApeCues = { ...baseCues, state: 'sleeping' };
    let pose = m.step(1 / 60, nextCues);
    for (let i = 0; i < 120; i += 1) pose = m.step(1 / 60, nextCues);
    assert.equal(pose.action, undefined);
    assert.equal(pose.face, 'sleep');
  }
});

test('gaze stays strictly inside FACE_PATH bounds (including asymmetric right eyeMode) and top-acc jump scales down', () => {
  const m = createApeMotion('playful', 3);
  const extremeRight: ApeCues = {
    ...baseCues,
    baseExpr: 'look',
    baseShiftX: 3.1,
    pointer: { x: 999, y: -999 }
  };
  for (let i = 0; i < 60; i += 1) {
    const p = m.step(1 / 60, extremeRight);
    assert.ok(p.gx <= 5.8 - 3.1 + 1e-6, `right-shifted gx=${p.gx} must respect asymmetric white face margin`);
    assert.ok(Math.abs(p.gx) <= MAX_GAZE_X + 1e-6, `gx=${p.gx} exceeded ${MAX_GAZE_X}`);
    assert.ok(Math.abs(p.gy) <= MAX_GAZE_Y + 1e-6, `gy=${p.gy} exceeded ${MAX_GAZE_Y}`);
  }

  const measurePeakJumpDy = (hasTopAcc: boolean) => {
    const actor = createApeMotion('curious', 7);
    actor.play('jump');
    let minDy = 0;
    for (let i = 0; i < 70; i += 1) {
      minDy = Math.min(minDy, actor.step(1 / 60, { ...baseCues, hasTopAcc }).dy);
    }
    return minDy;
  };
  const plainPeak = measurePeakJumpDy(false);
  const hatPeak = measurePeakJumpDy(true);
  assert.ok(plainPeak < -7 && plainPeak >= -16, `expected plain jump peak in [-16, -7], got ${plainPeak}`);
  assert.ok(hatPeak > plainPeak && hatPeak >= -12, `expected top-acc jump gentler than plain: hat=${hatPeak}, plain=${plainPeak}`);
});

test('reduced motion locks representative pose per state and survives extreme dt or NaN pointer', () => {
  for (const state of APE_STATES) {
    const m = createApeMotion('playful', 2);
    const cues: ApeCues = { ...baseCues, state, reduced: true, pointer: { x: Number.NaN, y: Infinity } };
    const first = m.step(1 / 60, cues, true);
    const second = m.step(10, cues);
    assert.deepEqual(second, first);
    assert.equal(first.blinkL, 0);
    assert.equal(first.blinkR, 0);
    for (const v of Object.values(first)) {
      if (typeof v === 'number') assert.equal(Number.isFinite(v), true);
    }
  }
});

test('distinct seeds stagger blink timings and idle preserves bot configured baseExpr', () => {
  const m1 = createApeMotion('curious', hashSeed('bot-a'));
  const m2 = createApeMotion('curious', hashSeed('bot-b'));
  const firstBlinkFrame = (m: ReturnType<typeof createApeMotion>) => {
    for (let i = 0; i < 360; i += 1) {
      if (m.step(1 / 60, baseCues).blinkL > 0.1) return i;
    }
    return -1;
  };
  const f1 = firstBlinkFrame(m1);
  const f2 = firstBlinkFrame(m2);
  assert.ok(f1 > 0 && f2 > 0 && f1 !== f2, `expected staggered blinks, got f1=${f1}, f2=${f2}`);

  const winker = createApeMotion(shapeToTemperament('chubby'), 5);
  assert.equal(winker.step(0, { ...baseCues, baseExpr: 'wink' }, true).face, 'wink');
  assert.equal(winker.step(0, { ...baseCues, baseExpr: 'happy', reduced: true }, true).blush, 1);
});

test('shared frame clock cleans up completely when all subscribers unsubscribe', () => {
  const before = getActiveApeFrameCount();
  const u1 = subscribeApeFrame(() => {}, true);
  const u2 = subscribeApeFrame(() => {}, true);
  assert.equal(getActiveApeFrameCount(), before + 2);
  u1();
  u2();
  assert.equal(getActiveApeFrameCount(), before);
});

test('deriveChannelApeState enforces strict priority across streaming, waiting, tools, error, success, and composing', () => {
  const idle = {
    isStreaming: false,
    hasPendingClarity: false,
    hasPendingApproval: false,
    hasRunningToolOrDelegate: false,
    hasStreamingContent: false,
    hasStreamError: false,
    justCompleted: false,
    isComposing: false
  };
  assert.equal(deriveChannelApeState(idle), 'idle');
  assert.equal(deriveChannelApeState({ ...idle, isComposing: true }), 'listening');
  assert.equal(deriveChannelApeState({ ...idle, justCompleted: true, isComposing: true }), 'success');
  assert.equal(deriveChannelApeState({ ...idle, hasStreamError: true, justCompleted: true }), 'error');
  assert.equal(deriveChannelApeState({ ...idle, isStreaming: true }), 'thinking');
  assert.equal(deriveChannelApeState({ ...idle, isStreaming: true, hasStreamingContent: true }), 'speaking');
  assert.equal(
    deriveChannelApeState({ ...idle, isStreaming: true, hasStreamingContent: true, hasRunningToolOrDelegate: true }),
    'working'
  );
  assert.equal(
    deriveChannelApeState({ ...idle, isStreaming: true, hasRunningToolOrDelegate: true, hasPendingApproval: true }),
    'listening'
  );
  assert.equal(
    deriveChannelApeState({ ...idle, isStreaming: true, hasPendingClarity: true }),
    'listening'
  );
});

test('deriveAuthApeState prioritizes submitting > error > passwordFocused > idle', () => {
  assert.equal(deriveAuthApeState({ submitting: false, hasError: false, passwordFocused: false }), 'idle');
  assert.equal(deriveAuthApeState({ submitting: false, hasError: false, passwordFocused: true }), 'sleeping');
  assert.equal(deriveAuthApeState({ submitting: false, hasError: true, passwordFocused: true }), 'error');
  assert.equal(deriveAuthApeState({ submitting: true, hasError: true, passwordFocused: true }), 'thinking');
});
