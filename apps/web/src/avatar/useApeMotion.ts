import type React from 'react';
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotAvatarExpression, BotAvatarShape } from '@teachcub/shared';
import {
  EYE_UNIT_SCALE,
  baseExprToEyeConfig,
  createApeLid,
  type EyeSide
} from './ape-eyes';
import {
  createApeMotion,
  type ApeAction,
  type ApeMotionState
} from './ape-motion';
import {
  shapeToTemperament,
  type ApePoint,
  type ApeTemperament
} from './ape-performer';
import {
  hashSeed,
  isReducedMotion,
  subscribeApeFrame,
  subscribeReducedMotion
} from './ape-clock';

export type ApeMotionMode = 'static' | 'alive' | 'interactive';
export type ApeFollowMode = 'none' | 'local' | 'page';

export interface ApeAvatarHandle {
  play: (action: ApeAction, side?: EyeSide) => boolean;
  stopAction: () => void;
}

export interface ApeSvgRefs {
  host: React.RefObject<HTMLSpanElement | null>;
  svg: React.RefObject<SVGSVGElement | null>;
  body: React.RefObject<SVGGElement | null>;
  earL: React.RefObject<SVGCircleElement | null>;
  earR: React.RefObject<SVGCircleElement | null>;
  eyesWrap: React.RefObject<SVGGElement | null>;
  eyeL: React.RefObject<SVGPathElement | null>;
  eyeR: React.RefObject<SVGPathElement | null>;
  blush: React.RefObject<SVGGElement | null>;
  accTop: React.RefObject<SVGGElement | null>;
  accBack: React.RefObject<SVGGElement | null>;
}

export interface ApeLayoutParams {
  shapeKey: BotAvatarShape;
  tx: number;
  baseTy: number;
  tilt: number;
  baseScale: number;
  faceDx: number;
  earX: [number, number];
  earY: number;
  cxL: number;
  cxR: number;
  baseShiftX: number;
  hasTopAcc: boolean;
  movesHat: boolean;
}

export interface UseApeMotionOptions {
  refs: ApeSvgRefs;
  layout: ApeLayoutParams;
  size: number;
  state: ApeMotionState;
  baseExpr: BotAvatarExpression;
  motion: ApeMotionMode;
  follow: ApeFollowMode;
  temperament?: ApeTemperament;
  seed?: number | string;
  avatarRef?: React.Ref<ApeAvatarHandle>;
}

const round4 = (x: number) => Math.round(x * 10000) / 10000;

export function useApeMotion(opts: UseApeMotionOptions): {
  isInteractive: boolean;
  containerProps: React.HTMLAttributes<HTMLSpanElement>;
} {
  const {
    refs,
    layout,
    size,
    state,
    baseExpr,
    motion,
    follow,
    temperament,
    seed,
    avatarRef
  } = opts;

  const isDynamic = motion !== 'static';
  const isInteractive = motion === 'interactive';
  const resolvedTemperament = temperament || shapeToTemperament(layout.shapeKey);
  const numericSeed = useMemo(() => hashSeed(seed), [seed]);

  const [reduced, setReduced] = useState<boolean>(() => isReducedMotion());
  const [visible, setVisible] = useState<boolean>(true);

  const latestRef = useRef({
    layout,
    size,
    state,
    baseExpr,
    motion,
    follow,
    reduced
  });
  latestRef.current = { layout, size, state, baseExpr, motion, follow, reduced };

  const engineRef = useRef<{
    motion: ReturnType<typeof createApeMotion>;
    lidL: ReturnType<typeof createApeLid>;
    lidR: ReturnType<typeof createApeLid>;
    temperament: ApeTemperament;
    seed: number;
  } | null>(null);

  const pointerRef = useRef<{
    pt?: ApePoint;
    until: number;
    press?: { id: number; part: 'face' | 'ear' | 'hat'; start: number; side: EyeSide; pet: boolean };
    taps: number;
    lastTap: number;
  }>({ until: 0, taps: 0, lastTap: -Infinity });

  const renderStateRef = useRef<{ lastNow: number; width: number; lastBlushKey: number }>({
    lastNow: 0,
    width: size,
    lastBlushKey: -1
  });
  renderStateRef.current.width = Math.max(renderStateRef.current.width || size, 12);

  function ensureEngine() {
    const cur = engineRef.current;
    if (cur && cur.temperament === resolvedTemperament && cur.seed === numericSeed) {
      return cur;
    }
    const initShape = baseExprToEyeConfig(latestRef.current.baseExpr).shape;
    const next = {
      motion: createApeMotion(resolvedTemperament, numericSeed),
      lidL: createApeLid(-1, initShape),
      lidR: createApeLid(1, initShape),
      temperament: resolvedTemperament,
      seed: numericSeed
    };
    engineRef.current = next;
    return next;
  }

  function localCoord(clientX: number, clientY: number): ApePoint | undefined {
    const svg = refs.svg.current;
    if (!svg) return undefined;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return undefined;
    const k = 2.6 / Math.min(rect.width, rect.height);
    return {
      x: (clientX - rect.left - rect.width / 2) * k,
      y: (clientY - rect.top - rect.height / 2) * k
    };
  }

  function paintFrame(dt: number, snap: boolean) {
    const cur = latestRef.current;
    const bodyEl = refs.body.current;
    const eyeLEl = refs.eyeL.current;
    const eyeREl = refs.eyeR.current;
    if (!bodyEl || !eyeLEl || !eyeREl) return;

    const eng = ensureEngine();
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const ptrState = pointerRef.current;
    if (
      ptrState.press &&
      ptrState.press.part === 'face' &&
      now - ptrState.press.start > 195 &&
      !ptrState.press.pet
    ) {
      ptrState.press.pet = true;
    }

    const usePointer =
      cur.motion === 'interactive' &&
      cur.follow !== 'none' &&
      !cur.reduced &&
      ptrState.pt &&
      now < ptrState.until;

    const pointer = usePointer ? localCoord(ptrState.pt!.x, ptrState.pt!.y) : undefined;
    const fixed = cur.motion === 'static' || cur.reduced;

    const pose = eng.motion.step(
      dt,
      {
        state: cur.state,
        baseExpr: cur.baseExpr,
        pointer,
        pressing: Boolean(ptrState.press?.pet),
        reduced: cur.reduced,
        preview: cur.motion === 'static',
        hasTopAcc: cur.layout.hasTopAcc,
        baseShiftX: cur.layout.baseShiftX
      },
      snap
    );

    const { layout: lay } = cur;
    const sx = lay.baseScale * (1 + pose.squash + 0.005 * pose.breath);
    const sy = lay.baseScale * (1 - pose.squash + 0.014 * pose.breath);
    bodyEl.setAttribute(
      'transform',
      `translate(${round4(lay.tx + pose.dx)}, ${round4(lay.baseTy + pose.dy)}) rotate(${round4(lay.tilt + pose.angle)}) scale(${round4(sx)}, ${round4(sy)}) translate(-80, -88)`
    );

    const earLEl = refs.earL.current;
    const earREl = refs.earR.current;
    if (earLEl && earREl) {
      earLEl.setAttribute('cx', String(round4(lay.earX[0] + Math.abs(pose.earL) * 0.22)));
      earLEl.setAttribute('cy', String(round4(lay.earY + pose.earL)));
      earREl.setAttribute('cx', String(round4(lay.earX[1] - Math.abs(pose.earR) * 0.22)));
      earREl.setAttribute('cy', String(round4(lay.earY + pose.earR)));
    }

    const eyesWrapEl = refs.eyesWrap.current;
    if (eyesWrapEl) {
      eyesWrapEl.setAttribute(
        'transform',
        `translate(${round4(lay.faceDx + pose.gx)}, ${round4(pose.gy)})`
      );
    }

    const dL = eng.lidL(pose.face, dt, pose.blinkL, pose.flip, snap || fixed);
    const dR = eng.lidR(pose.face, dt, pose.blinkR, pose.flip, snap || fixed);
    if (eyeLEl.getAttribute('d') !== dL) eyeLEl.setAttribute('d', dL);
    if (eyeREl.getAttribute('d') !== dR) eyeREl.setAttribute('d', dR);
    eyeLEl.setAttribute(
      'transform',
      `translate(${lay.cxL}, 72.4) scale(${EYE_UNIT_SCALE}, ${round4(EYE_UNIT_SCALE * pose.eyeScaleL)})`
    );
    eyeREl.setAttribute(
      'transform',
      `translate(${lay.cxR}, 72.4) scale(${EYE_UNIT_SCALE}, ${round4(EYE_UNIT_SCALE * pose.eyeScaleR)})`
    );

    const blushEl = refs.blush.current;
    if (blushEl) {
      const bKey = Math.round(pose.blush * 100);
      if (bKey !== renderStateRef.current.lastBlushKey) {
        blushEl.setAttribute('display', pose.blush > 0.01 ? 'inline' : 'none');
        if (pose.blush > 0.01) {
          const cyB = String(round4(85.5 - 1.5 * pose.blush));
          const rxB = String(round4(5.4 * pose.blush));
          const ryB = String(round4(2.7 * pose.blush));
          const ellipses = blushEl.children;
          for (let i = 0; i < ellipses.length; i += 1) {
            ellipses[i]!.setAttribute('cy', cyB);
            ellipses[i]!.setAttribute('rx', rxB);
            ellipses[i]!.setAttribute('ry', ryB);
          }
        }
        renderStateRef.current.lastBlushKey = bKey;
      }
    }

    if (lay.movesHat) {
      const hatTransform = `translate(0, ${round4(pose.hatY)}) rotate(${round4(pose.hatAngle)}, 80, 32)`;
      refs.accTop.current?.setAttribute('transform', hatTransform);
      refs.accBack.current?.setAttribute('transform', hatTransform);
    }
  }

  // Subscribe to prefers-reduced-motion only when dynamic
  useEffect(() => {
    if (!isDynamic) return;
    setReduced(isReducedMotion());
    return subscribeReducedMotion((next) => setReduced(next));
  }, [isDynamic]);

  // Observe viewport visibility & size only when dynamic
  useEffect(() => {
    if (!isDynamic) return;
    const host = refs.host.current;
    if (!host) return;

    let io: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(([entry]) => {
        if (entry) setVisible(entry.isIntersecting);
      });
      io.observe(host);
    }

    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(([entry]) => {
        if (entry && entry.contentRect.width > 0) {
          renderStateRef.current.width = entry.contentRect.width;
        }
      });
      ro.observe(host);
    } else {
      renderStateRef.current.width = size;
    }

    return () => {
      io?.disconnect();
      ro?.disconnect();
    };
  }, [isDynamic, refs.host, size]);

  // Snap representative pose immediately on static non-idle, reduced, or layout/config change
  useLayoutEffect(() => {
    if (!isDynamic && state === 'idle') return;
    renderStateRef.current.lastBlushKey = -1;
    paintFrame(0, !isDynamic || reduced);
  }, [
    isDynamic,
    reduced,
    state,
    baseExpr,
    layout.shapeKey,
    layout.hasTopAcc,
    layout.movesHat,
    layout.baseScale,
    layout.baseTy,
    resolvedTemperament,
    numericSeed
  ]);

  // Shared single-rAF subscription
  useEffect(() => {
    const active = isDynamic && visible && !reduced;
    if (!active) {
      renderStateRef.current.lastNow = 0;
      return;
    }

    const onFrame = (now: number) => {
      const st = renderStateRef.current;
      const delta = st.lastNow ? now - st.lastNow : 16.67;
      if (st.lastNow && st.width < 100 && delta < 32) return;
      st.lastNow = now;
      paintFrame(Math.min(delta, 58) * 0.001, false);
    };

    const unsubscribe = subscribeApeFrame(onFrame, true);
    return () => {
      unsubscribe();
      renderStateRef.current.lastNow = 0;
    };
  }, [isDynamic, visible, reduced]);

  // Window pointer tracking for interactive page-follow mode
  useEffect(() => {
    if (!isInteractive || follow !== 'page' || reduced || !visible) return;
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      pointerRef.current.pt = { x: e.clientX, y: e.clientY };
      pointerRef.current.until = performance.now() + 1650;
    };
    const onBlur = () => {
      pointerRef.current.pt = undefined;
      pointerRef.current.press = undefined;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('blur', onBlur);
    };
  }, [isInteractive, follow, reduced, visible]);

  // Expose imperative handle (play / stopAction)
  useImperativeHandle(
    avatarRef,
    () => ({
      play(action: ApeAction, side: EyeSide = 1) {
        if (!isDynamic || latestRef.current.reduced) return false;
        ensureEngine().motion.play(action, side);
        return true;
      },
      stopAction() {
        engineRef.current?.motion.stopAction();
      }
    }),
    [isDynamic, resolvedTemperament, numericSeed]
  );

  const containerProps: React.HTMLAttributes<HTMLSpanElement> = useMemo(() => {
    if (!isInteractive) return {};

    const endPress = (e: React.PointerEvent<HTMLSpanElement>) => {
      const grab = pointerRef.current.press;
      if (!grab || e.pointerId !== grab.id) return;
      pointerRef.current.press = undefined;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore pointer capture cleanup errors
      }
      if (e.type === 'pointerup' && grab.part === 'face') {
        const eng = ensureEngine();
        if (grab.pet) {
          eng.motion.play('pet', grab.side);
        } else {
          const now = performance.now();
          const p = pointerRef.current;
          p.taps = now - p.lastTap < 410 ? p.taps + 1 : 1;
          p.lastTap = now;
          if (p.taps >= 3) {
            p.taps = 0;
            eng.motion.play('dizzy', grab.side);
          } else {
            eng.motion.play('tap', grab.side);
          }
        }
      }
      if (e.pointerType === 'touch') {
        pointerRef.current.pt = undefined;
      }
    };

    return {
      role: 'button',
      tabIndex: 0,
      onPointerMove: (e) => {
        if (latestRef.current.reduced || latestRef.current.follow === 'none') return;
        if (e.pointerType === 'touch' && !pointerRef.current.press) return;
        pointerRef.current.pt = { x: e.clientX, y: e.clientY };
        pointerRef.current.until = performance.now() + 1650;
      },
      onPointerLeave: () => {
        if (latestRef.current.follow === 'local' && !pointerRef.current.press) {
          pointerRef.current.pt = undefined;
        }
      },
      onPointerDown: (e) => {
        if (e.button !== 0 || !e.isPrimary || latestRef.current.reduced) return;
        const target = e.target as Element | null;
        const part: 'ear' | 'hat' | 'face' = target?.closest?.('[data-ape-ear]')
          ? 'ear'
          : target?.closest?.('[data-ape-acc-top]')
            ? 'hat'
            : 'face';
        const loc = localCoord(e.clientX, e.clientY);
        const side: EyeSide = loc && loc.x < 0 ? -1 : 1;
        const eng = ensureEngine();

        if (latestRef.current.state === 'sleeping') {
          eng.motion.play('tap', side);
          return;
        }
        if (part === 'ear') {
          eng.motion.play('ear', side);
          return;
        }
        if (part === 'hat') {
          eng.motion.play('hat', side);
          return;
        }
        pointerRef.current.press = {
          id: e.pointerId,
          part: 'face',
          start: performance.now(),
          side,
          pet: false
        };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore pointer capture failures in synthetic environments
        }
      },
      onPointerUp: endPress,
      onPointerCancel: endPress,
      onKeyDown: (e) => {
        if (e.repeat || latestRef.current.reduced) return;
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          ensureEngine().motion.play(e.key === ' ' ? 'jump' : 'wink', 1);
        }
      }
    };
  }, [isInteractive, resolvedTemperament, numericSeed]);

  return { isInteractive, containerProps };
}
