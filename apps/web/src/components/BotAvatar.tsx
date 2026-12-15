import React, { useId, useMemo, useRef } from 'react';
import {
  BOT_AVATAR_PALETTES,
  resolveBotAvatarConfig,
  type BotAvatarAccessory,
  type BotAvatarConfig,
  type BotAvatarProp,
  type BotAvatarShape,
  type BotAvatarStyle
} from '@teachcub/shared';
import {
  EYE_UNIT_SCALE,
  baseExprToEyeConfig,
  eyePathOf,
  eyePoints
} from '../avatar/ape-eyes';
import type { ApeAction, ApeMotionState } from '../avatar/ape-motion';
import type { ApeTemperament } from '../avatar/ape-performer';
import {
  useApeMotion,
  type ApeAvatarHandle,
  type ApeFollowMode,
  type ApeMotionMode
} from '../avatar/useApeMotion';

export type {
  ApeAction,
  ApeAvatarHandle,
  ApeFollowMode,
  ApeMotionMode,
  ApeMotionState,
  ApeTemperament
};

interface ShapeGeometry {
  tilt: number;
  tx: number;
  ty: number;
  faceDx: number;
  eyeMode: 'right' | 'center' | 'left';
  earX: [number, number];
  earY: number;
  earR: number;
  body: string;
}

const SHAPE_GEOMETRY: Record<BotAvatarShape, ShapeGeometry> = {
  classic: {
    tilt: 6.5,
    tx: 77,
    ty: 94,
    faceDx: 2.5,
    eyeMode: 'right',
    earX: [30, 130],
    earY: 69,
    earR: 15,
    body: 'M 80 26 C 108 26 125 45 137 76 C 149 106 158 132 158 158 V 196 H 2 V 158 C 2 132 11 106 23 76 C 35 45 52 26 80 26 Z'
  },
  upright: {
    tilt: 0,
    tx: 80,
    ty: 95,
    faceDx: 0,
    eyeMode: 'center',
    earX: [29, 131],
    earY: 69,
    earR: 14.5,
    body: 'M 80 25 C 107 25 124 44 136 76 C 148 106 157 132 157 158 V 196 H 3 V 158 C 3 132 12 106 24 76 C 36 44 53 25 80 25 Z'
  },
  chubby: {
    tilt: -5.5,
    tx: 82,
    ty: 95,
    faceDx: -2,
    eyeMode: 'left',
    earX: [26, 134],
    earY: 71,
    earR: 15.8,
    body: 'M 80 29 C 111 29 129 48 141 79 C 153 108 162 134 162 158 V 196 H -2 V 158 C -2 134 7 108 19 79 C 31 48 49 29 80 29 Z'
  },
  tall: {
    tilt: 4.5,
    tx: 78,
    ty: 95,
    faceDx: 2,
    eyeMode: 'right',
    earX: [32, 128],
    earY: 67,
    earR: 13.5,
    body: 'M 80 22 C 105 22 121 42 133 74 C 145 105 154 132 154 158 V 196 H 6 V 158 C 6 132 15 105 27 74 C 39 42 55 22 80 22 Z'
  },
  bigear: {
    tilt: -4,
    tx: 81,
    ty: 95,
    faceDx: -1.5,
    eyeMode: 'left',
    earX: [26, 134],
    earY: 68,
    earR: 17.5,
    body: 'M 80 26 C 108 26 125 45 137 76 C 149 106 158 132 158 158 V 196 H 2 V 158 C 2 132 11 106 23 76 C 35 45 52 26 80 26 Z'
  }
};

const FACE_PATH =
  'M 58 58 H 102 C 111 58 115.5 64 115.5 72 C 115.5 79.5 111.2 84.8 104.8 86.2 C 109.5 90.8 111.5 97 110.5 105 C 108.8 117.5 98.5 123 80 123 C 61.5 123 51.2 117.5 49.5 105 C 48.5 97 50.5 90.8 55.2 86.2 C 48.8 84.8 44.5 79.5 44.5 72 C 44.5 64 49 58 58 58 Z';

const clampVal = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function getEyeCenters(eyeMode: ShapeGeometry['eyeMode']): [number, number] {
  if (eyeMode === 'center') return [64.6, 95.4];
  if (eyeMode === 'left') return [61.4, 92.4];
  return [67.6, 98.6];
}

function renderAccessoryBack(acc: BotAvatarAccessory, shape: ShapeGeometry, accent: string) {
  if (acc !== 'headphones') return null;
  const yEar = shape.earY;
  const xL = shape.earX[0] - 8;
  const xR = shape.earX[1] + 8;
  return (
    <path
      d={`M ${xL} ${yEar} C ${xL - 2} 10, ${xR + 2} 10, ${xR} ${yEar}`}
      stroke={accent}
      strokeWidth={8}
      strokeLinecap="round"
      fill="none"
    />
  );
}

function renderAccessoryFaceOrTorso(
  acc: BotAvatarAccessory,
  shape: ShapeGeometry,
  fur: string,
  accent: string
) {
  const [rawL, rawR] = getEyeCenters(shape.eyeMode);
  const cxL = rawL + shape.faceDx;
  const cxR = rawR + shape.faceDx;
  const cy = 72.4;

  switch (acc) {
    case 'glasses':
      return (
        <g stroke={fur} strokeWidth={3.2} fill="none">
          <circle cx={cxL} cy={cy} r={11.1} fill="rgba(255,255,255,0.16)" />
          <circle cx={cxR} cy={cy} r={11.1} fill="rgba(255,255,255,0.16)" />
          <line x1={cxL + 11.1} y1={cy} x2={cxR - 11.1} y2={cy} strokeLinecap="round" />
        </g>
      );
    case 'specs':
      return (
        <g stroke={fur} strokeWidth={3.2} fill="none">
          <rect x={cxL - 11} y={cy - 8.8} width={22} height={17.6} rx={5} fill="rgba(255,255,255,0.14)" />
          <rect x={cxR - 11} y={cy - 8.8} width={22} height={17.6} rx={5} fill="rgba(255,255,255,0.14)" />
          <line x1={cxL + 11} y1={cy - 0.8} x2={cxR - 11} y2={cy - 0.8} strokeLinecap="round" />
        </g>
      );
    case 'tie': {
      const cx = 80 + shape.faceDx;
      return (
        <g transform={`translate(${cx}, 135)`}>
          <path d="M -17 -7 L -2 0 L -17 7 C -19 4 -19 -4 -17 -7 Z" fill={accent} />
          <path d="M 17 -7 L 2 0 L 17 7 C 19 4 19 -4 17 -7 Z" fill={accent} />
          <circle cx={0} cy={0} r={4.8} fill="#FFFFFF" />
        </g>
      );
    }
    default:
      return null;
  }
}

function renderAccessoryTop(
  acc: BotAvatarAccessory,
  shape: ShapeGeometry,
  fur: string,
  accent: string
) {
  switch (acc) {
    case 'gradcap':
      return (
        <g transform="translate(0, 2)">
          <path d="M 58 26 H 102 V 35 C 94 39 66 39 58 35 Z" fill="#1C283B" />
          <polygon points="80,8 122,22 80,35 38,22" fill="#101827" />
          <circle cx={80} cy={21.5} r={3} fill="#F5C038" />
          <path d="M 80 21.5 Q 108 24 114 40" stroke="#F5C038" strokeWidth={3.2} strokeLinecap="round" fill="none" />
          <circle cx={114.5} cy={43} r={4.2} fill="#F5C038" />
        </g>
      );
    case 'crown':
      return (
        <g transform="translate(0, 1)">
          <path
            d="M 55 31 L 51 11 L 68 21 L 80 7 L 92 21 L 109 11 L 105 31 Z"
            fill="#F5BE32"
            stroke="#D18F10"
            strokeWidth={2}
            strokeLinejoin="round"
          />
          <rect x={55} y={28} width={50} height={6.5} rx={3.2} fill="#E09B18" />
        </g>
      );
    case 'headphones': {
      const yEar = shape.earY;
      const xL = shape.earX[0] - 13;
      const xR = shape.earX[1] - 2;
      return (
        <g>
          <rect x={xL} y={yEar - 16} width={15} height={32} rx={7.5} fill={accent} />
          <rect x={xL + 4.5} y={yEar - 10} width={4} height={20} rx={2} fill="#FFFFFF" opacity={0.55} />
          <rect x={xR} y={yEar - 16} width={15} height={32} rx={7.5} fill={accent} />
          <rect x={xR + 6.5} y={yEar - 10} width={4} height={20} rx={2} fill="#FFFFFF" opacity={0.55} />
        </g>
      );
    }
    case 'beret':
      return (
        <g transform="translate(-3, 2) rotate(-8 80 26)">
          <rect x={76} y={7} width={6.5} height={9} rx={3.2} fill={accent} />
          <path d="M 42 30 C 42 15 62 12 80 12 C 102 12 119 19 117 31 C 102 35 56 35 42 30 Z" fill={accent} />
          <path d="M 50 30 Q 80 34 111 30" stroke="rgba(0,0,0,0.22)" strokeWidth={3.5} strokeLinecap="round" fill="none" />
        </g>
      );
    case 'goggles':
      return (
        <g>
          <path d="M 44 44 Q 80 38.5 116 44" stroke={accent} strokeWidth={6.2} strokeLinecap="round" fill="none" />
          <circle cx={66} cy={43} r={10.8} fill="#FFFFFF" stroke={accent} strokeWidth={3.5} />
          <circle cx={66} cy={43} r={6.2} fill="#6FE2FA" />
          <circle cx={94} cy={43} r={10.8} fill="#FFFFFF" stroke={accent} strokeWidth={3.5} />
          <circle cx={94} cy={43} r={6.2} fill="#6FE2FA" />
        </g>
      );
    case 'hairtuft':
      return <path d="M 74 28 C 70 15 80 8 88 15 C 83 18 82 22 85 27 C 90 18 99 17 98 27 Z" fill={fur} />;
    default:
      return null;
  }
}

function renderProp(prop: BotAvatarProp, accent: string, fur: string) {
  if (!prop || prop === 'none') return null;

  const renderBadge = (inner: React.ReactNode) => (
    <g transform="translate(124, 128) scale(0.94)">
      <circle cx={0} cy={0} r={23.5} fill="#FFFFFF" stroke={fur} strokeWidth={3.3} />
      {inner}
    </g>
  );

  switch (prop) {
    case 'shield':
      return renderBadge(
        <>
          <path d="M 0 -13 L 11 -8 V 1 C 11 8 6 12 0 14 C -6 12 -11 8 -11 1 V -8 Z" fill={accent} />
          <path d="M -4.8 0.5 L -1.2 4.2 L 5.6 -3.2" stroke="#FFFFFF" strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </>
      );
    case 'book':
      return renderBadge(
        <>
          <path d="M -13 -8 C -7 -10 -2 -9 0 -6 C 2 -9 7 -10 13 -8 V 9 C 7 7 2 8 0 11 C -2 8 -7 7 -13 9 Z" fill={accent} />
          <line x1={0} y1={-6} x2={0} y2={10.5} stroke="#FFFFFF" strokeWidth={2.4} strokeLinecap="round" />
        </>
      );
    case 'slides':
      return renderBadge(
        <>
          <rect x={-13} y={-10} width={26} height={18} rx={3.5} fill={accent} />
          <rect x={-9} y={-5} width={7} height={8} rx={1.5} fill="#FFFFFF" />
          <rect x={1} y={-5} width={8} height={3} rx={1.5} fill="#FFFFFF" />
          <rect x={1} y={0} width={6} height={3} rx={1.5} fill="#FFFFFF" opacity={0.8} />
          <line x1={0} y1={8} x2={0} y2={13} stroke={fur} strokeWidth={2.8} strokeLinecap="round" />
          <line x1={-6} y1={13} x2={6} y2={13} stroke={fur} strokeWidth={2.8} strokeLinecap="round" />
        </>
      );
    case 'star':
      return renderBadge(
        <path
          d="M 0 -13 L 3.8 -4.8 L 12.8 -3.8 L 6.1 2.3 L 7.9 11.2 L 0 6.7 L -7.9 11.2 L -6.1 2.3 L -12.8 -3.8 L -3.8 -4.8 Z"
          fill={accent}
          stroke={accent}
          strokeWidth={1.5}
          strokeLinejoin="round"
        />
      );
    case 'chart':
      return renderBadge(
        <>
          <rect x={-11} y={1} width={5.6} height={10} rx={2} fill="#1FAAD1" />
          <rect x={-2.8} y={-5} width={5.6} height={16} rx={2} fill={accent} />
          <rect x={5.4} y={-11} width={5.6} height={22} rx={2} fill={fur} />
        </>
      );
    case 'magnifier':
      return renderBadge(
        <>
          <circle cx={-3} cy={-3} r={8.5} fill="#E8F9C4" stroke={fur} strokeWidth={3.6} />
          <line x1={3.5} y1={3.5} x2={11.5} y2={11.5} stroke={fur} strokeWidth={4.6} strokeLinecap="round" />
        </>
      );
    case 'flask':
      return renderBadge(
        <>
          <path
            d="M -4 -12 H 4 V -5 L 11 9 C 12 11 10.5 13 8.2 13 H -8.2 C -10.5 13 -12 11 -11 9 L -4 -5 Z"
            fill="#DDF6FD"
            stroke={fur}
            strokeWidth={2.6}
            strokeLinejoin="round"
          />
          <path d="M -7.6 3 H 7.6 L 10.2 9.2 C 10.7 10.4 9.8 11.6 8.3 11.6 H -8.3 C -9.8 11.6 -10.7 10.4 -10.2 9.2 Z" fill={accent} />
          <line x1={-6} y1={-12} x2={6} y2={-12} stroke={fur} strokeWidth={3} strokeLinecap="round" />
        </>
      );
    case 'pen':
      return renderBadge(
        <g transform="rotate(35)">
          <path d="M -4.5 -13 H 4.5 V 5 L 0 13 L -4.5 5 Z" fill={accent} />
          <rect x={-4.5} y={-13} width={9} height={5} rx={1.5} fill={fur} />
          <circle cx={0} cy={4} r={1.8} fill="#FFFFFF" />
        </g>
      );
    case 'doc':
      return renderBadge(
        <>
          <rect x={-10} y={-12} width={20} height={24} rx={3.5} fill="#F4FAF7" stroke={fur} strokeWidth={2.6} />
          <line x1={-5.5} y1={-5} x2={5.5} y2={-5} stroke={fur} strokeWidth={2.5} strokeLinecap="round" />
          <line x1={-5.5} y1={0.5} x2={3} y2={0.5} stroke={fur} strokeWidth={2.5} strokeLinecap="round" />
          <circle cx={4} cy={6.5} r={3.4} fill="#E5484D" />
        </>
      );
    case 'mic':
      return renderBadge(
        <>
          <rect x={-5.2} y={-12.5} width={10.4} height={15} rx={5.2} fill={accent} />
          <path d="M -9.5 -2 A 9.5 9.5 0 0 0 9.5 -2" stroke={fur} strokeWidth={2.8} strokeLinecap="round" fill="none" />
          <line x1={0} y1={7.5} x2={0} y2={12.5} stroke={fur} strokeWidth={2.8} strokeLinecap="round" />
          <line x1={-5.5} y1={12.5} x2={5.5} y2={12.5} stroke={fur} strokeWidth={2.8} strokeLinecap="round" />
        </>
      );
    case 'note':
      return renderBadge(
        <>
          <rect x={-11} y={-11} width={22} height={22} rx={4} fill="#FFF3C4" stroke={fur} strokeWidth={2.6} />
          <path d="M -5 1 L -1 5 L 6 -3" stroke={fur} strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </>
      );
    case 'spark':
      return renderBadge(
        <path d="M 0 -13 C 1.6 -5 5 -1.6 13 0 C 5 1.6 1.6 5 0 13 C -1.6 5 -5 1.6 -13 0 C -5 -1.6 -1.6 -5 0 -13 Z" fill={accent} />
      );
    case 'briefcase':
      return renderBadge(
        <>
          <path d="M -5 -7 V -10 C -5 -11.4 -4 -12.2 -2.5 -12.2 H 2.5 C 4 -12.2 5 -11.4 5 -10 V -7" stroke={fur} strokeWidth={2.8} fill="none" />
          <rect x={-12} y={-7} width={24} height={18} rx={4} fill={accent} />
          <rect x={-3} y={-1} width={6} height={4.5} rx={1.4} fill="#FFFFFF" />
        </>
      );
    default:
      return null;
  }
}

interface ApeSvgProps {
  cfg: BotAvatarConfig;
  size: number;
  variant: 'rounded' | 'circle';
  state: ApeMotionState;
  motion: ApeMotionMode;
  follow: ApeFollowMode;
  temperament?: ApeTemperament;
  seed?: number | string;
  avatarRef?: React.Ref<ApeAvatarHandle>;
  showAiBadge?: boolean;
  className?: string;
  ariaLabel?: string;
}

const ApeSvg: React.FC<ApeSvgProps> = ({
  cfg,
  size,
  variant,
  state,
  motion,
  follow,
  temperament,
  seed,
  avatarRef,
  showAiBadge = false,
  className,
  ariaLabel
}) => {
  const uid = useId().replace(/:/g, '');
  const shape = SHAPE_GEOMETRY[cfg.shape] || SHAPE_GEOMETRY.classic;
  const pal = BOT_AVATAR_PALETTES.find((p) => p.id === cfg.palette) || BOT_AVATAR_PALETTES[0]!;

  const shrinkForTopAcc =
    cfg.acc === 'gradcap' ||
    cfg.acc === 'crown' ||
    cfg.acc === 'beret' ||
    cfg.acc === 'headphones' ||
    cfg.acc === 'hairtuft';
  const movesHat = shrinkForTopAcc || cfg.acc === 'goggles';
  const baseScale = shrinkForTopAcc ? 0.92 : 1;
  const baseTy = shrinkForTopAcc ? shape.ty + 6 : shape.ty;
  const [cxL, cxR] = getEyeCenters(shape.eyeMode);
  const baseShiftX = (cxL + cxR) / 2 - 80;

  const blushXL = clampVal(cxL - 3.6, 55.5, 68);
  const blushXR = clampVal(cxR + 3.6, 92, 104.5);

  const restEye = baseExprToEyeConfig(cfg.expr);
  const initialEyePaths = useMemo(() => {
    return {
      left: eyePathOf(eyePoints(restEye.shape, -1)),
      right: eyePathOf(eyePoints(restEye.shape, 1))
    };
  }, [restEye.shape]);

  const initialBodyTransform = `translate(${shape.tx}, ${baseTy}) rotate(${shape.tilt}) scale(${baseScale}, ${baseScale}) translate(-80, -88)`;
  const initialEyesTransform = `translate(${shape.faceDx + restEye.restGazeX}, ${restEye.restGazeY})`;
  const initialBlushOn = restEye.shape === 'smile';

  const hostRef = useRef<HTMLSpanElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const bodyRef = useRef<SVGGElement | null>(null);
  const earLRef = useRef<SVGCircleElement | null>(null);
  const earRRef = useRef<SVGCircleElement | null>(null);
  const eyesWrapRef = useRef<SVGGElement | null>(null);
  const eyeLRef = useRef<SVGPathElement | null>(null);
  const eyeRRef = useRef<SVGPathElement | null>(null);
  const blushRef = useRef<SVGGElement | null>(null);
  const accTopRef = useRef<SVGGElement | null>(null);
  const accBackRef = useRef<SVGGElement | null>(null);

  const refs = useMemo(
    () => ({
      host: hostRef,
      svg: svgRef,
      body: bodyRef,
      earL: earLRef,
      earR: earRRef,
      eyesWrap: eyesWrapRef,
      eyeL: eyeLRef,
      eyeR: eyeRRef,
      blush: blushRef,
      accTop: accTopRef,
      accBack: accBackRef
    }),
    []
  );

  const layout = useMemo(
    () => ({
      shapeKey: cfg.shape,
      tx: shape.tx,
      baseTy,
      tilt: shape.tilt,
      baseScale,
      faceDx: shape.faceDx,
      earX: shape.earX,
      earY: shape.earY,
      cxL,
      cxR,
      baseShiftX,
      hasTopAcc: shrinkForTopAcc,
      movesHat
    }),
    [
      cfg.shape,
      shape.tx,
      baseTy,
      shape.tilt,
      baseScale,
      shape.faceDx,
      shape.earX,
      shape.earY,
      cxL,
      cxR,
      baseShiftX,
      shrinkForTopAcc,
      movesHat
    ]
  );

  const { isInteractive, containerProps } = useApeMotion({
    refs,
    layout,
    size,
    state,
    baseExpr: cfg.expr,
    motion,
    follow,
    temperament,
    seed: seed ?? uid,
    avatarRef
  });

  const badgeSize = Math.max(12, Math.round(size * 0.34));
  const combinedClass = `telo-bot-avatar${isInteractive ? ' is-interactive' : ''}${className ? ` ${className}` : ''}`;

  return (
    <span
      ref={hostRef}
      className={combinedClass}
      data-ape-motion={motion}
      data-ape-state={state}
      aria-label={isInteractive ? ariaLabel || 'Telo 小猩猩' : undefined}
      style={{
        width: size,
        height: size,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
        flexShrink: 0
      }}
      {...containerProps}
    >
      <svg
        ref={svgRef}
        width={size}
        height={size}
        viewBox="0 0 160 160"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`${uid}_bg`} x1="12" y1="8" x2="148" y2="156" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={pal.bg[0]} />
            <stop offset="100%" stopColor={pal.bg[1]} />
          </linearGradient>
          <clipPath id={`${uid}_clip`}>
            <rect width="160" height="160" rx={variant === 'circle' ? 80 : 38} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${uid}_clip)`}>
          <rect width="160" height="160" fill={`url(#${uid}_bg)`} />
          <g ref={bodyRef} data-ape-body="" transform={initialBodyTransform}>
            <g ref={accBackRef} data-ape-acc-back="">
              {renderAccessoryBack(cfg.acc, shape, pal.accent)}
            </g>
            <circle ref={earLRef} data-ape-ear="left" cx={shape.earX[0]} cy={shape.earY} r={shape.earR} fill={pal.fur} />
            <circle ref={earRRef} data-ape-ear="right" cx={shape.earX[1]} cy={shape.earY} r={shape.earR} fill={pal.fur} />
            <path data-ape-face="" d={shape.body} fill={pal.fur} />
            <g data-ape-face="" transform={`translate(${shape.faceDx}, 0)`}>
              <path d={FACE_PATH} fill="#FFFFFF" />
            </g>
            <g ref={eyesWrapRef} data-ape-eyes="" transform={initialEyesTransform}>
              <g ref={blushRef} data-ape-blush="" display={initialBlushOn ? 'inline' : 'none'}>
                <ellipse cx={blushXL} cy={84} rx={5.4} ry={2.7} fill="#FF9697" opacity={0.58} />
                <ellipse cx={blushXR} cy={84} rx={5.4} ry={2.7} fill="#FF9697" opacity={0.58} />
              </g>
              <path
                ref={eyeLRef}
                data-ape-eye-side="left"
                d={initialEyePaths.left}
                fill={pal.fur}
                transform={`translate(${cxL}, 72.4) scale(${EYE_UNIT_SCALE}, ${EYE_UNIT_SCALE})`}
              />
              <path
                ref={eyeRRef}
                data-ape-eye-side="right"
                d={initialEyePaths.right}
                fill={pal.fur}
                transform={`translate(${cxR}, 72.4) scale(${EYE_UNIT_SCALE}, ${EYE_UNIT_SCALE})`}
              />
            </g>
            {renderAccessoryFaceOrTorso(cfg.acc, shape, pal.fur, pal.accent)}
            <g ref={accTopRef} data-ape-acc-top="">
              {renderAccessoryTop(cfg.acc, shape, pal.fur, pal.accent)}
            </g>
          </g>
          <g data-ape-prop="">{renderProp(cfg.prop, pal.accent, pal.fur)}</g>
        </g>
      </svg>
      {showAiBadge && (
        <span
          className="telo-avatar-ai-badge"
          aria-hidden="true"
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: badgeSize,
            height: badgeSize,
            borderRadius: '999px',
            background: '#16a34a',
            border: '1.8px solid #ffffff',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 1px 2px rgba(15, 23, 42, 0.16)'
          }}
        >
          <svg
            width={Math.max(7, Math.round(badgeSize * 0.56))}
            height={Math.max(7, Math.round(badgeSize * 0.56))}
            viewBox="0 0 12 12"
            fill="none"
          >
            <rect x="2" y="2.2" width="8" height="2" rx="1" fill="#FFFFFF" />
            <rect x="5" y="3.8" width="2" height="6" rx="1" fill="#FFFFFF" />
          </svg>
        </span>
      )}
    </span>
  );
};

const TELO_BRAND_CONFIG: BotAvatarConfig = {
  shape: 'classic',
  palette: 'brand',
  expr: 'pills',
  acc: 'none',
  prop: 'none'
};

export interface TeloLogoProps {
  size?: number;
  className?: string;
  state?: ApeMotionState;
  motion?: ApeMotionMode;
  follow?: ApeFollowMode;
  temperament?: ApeTemperament;
  seed?: number | string;
  avatarRef?: React.Ref<ApeAvatarHandle>;
}

export const TeloLogo: React.FC<TeloLogoProps> = ({
  size = 28,
  className,
  state = 'idle',
  motion,
  follow,
  temperament,
  seed,
  avatarRef
}) => {
  const resolvedMotion: ApeMotionMode = motion ?? (state !== 'idle' ? 'alive' : 'static');
  const resolvedFollow: ApeFollowMode =
    follow ?? (resolvedMotion === 'interactive' ? 'local' : 'none');

  return (
    <ApeSvg
      cfg={TELO_BRAND_CONFIG}
      size={size}
      variant="rounded"
      state={state}
      motion={resolvedMotion}
      follow={resolvedFollow}
      temperament={temperament}
      seed={seed}
      avatarRef={avatarRef}
      className={className ? `telo-brand-mark ${className}` : 'telo-brand-mark'}
      ariaLabel="Telo 官方小猩猩"
    />
  );
};

export interface BotAvatarProps {
  styleKey?: BotAvatarStyle;
  avatarConfig?: Partial<BotAvatarConfig> | null;
  text?: string;
  size?: number;
  isCoordinator?: boolean;
  thinking?: boolean;
  state?: ApeMotionState;
  motion?: ApeMotionMode;
  follow?: ApeFollowMode;
  temperament?: ApeTemperament;
  seed?: number | string;
  avatarRef?: React.Ref<ApeAvatarHandle>;
  variant?: 'rounded' | 'circle';
  showAiBadge?: boolean;
  className?: string;
}

export const BotAvatar: React.FC<BotAvatarProps> = ({
  styleKey = 'bot-blue',
  avatarConfig,
  size = 34,
  isCoordinator = false,
  thinking = false,
  state,
  motion,
  follow,
  temperament,
  seed,
  avatarRef,
  variant = 'rounded',
  showAiBadge = false,
  className
}) => {
  const cfg = resolveBotAvatarConfig(styleKey, avatarConfig, isCoordinator);
  const resolvedState: ApeMotionState = state ?? (thinking ? 'thinking' : 'idle');
  const resolvedMotion: ApeMotionMode =
    motion ?? (thinking || (state !== undefined && state !== 'idle') ? 'alive' : 'static');
  const resolvedFollow: ApeFollowMode =
    follow ?? (resolvedMotion === 'interactive' ? 'local' : 'none');

  return (
    <ApeSvg
      cfg={cfg}
      size={size}
      variant={variant}
      state={resolvedState}
      motion={resolvedMotion}
      follow={resolvedFollow}
      temperament={temperament}
      seed={seed}
      avatarRef={avatarRef}
      showAiBadge={showAiBadge}
      className={className}
    />
  );
};

export interface GroupAvatarMember {
  id: string;
  avatarStyle?: BotAvatarStyle;
  avatarConfig?: Partial<BotAvatarConfig> | null;
  avatarText?: string;
  name?: string;
  roleType?: string;
}

/**
 * WeChat / Teamily-style circular multi-avatar collage for group chats:
 * renders up to 4 real circular mini BotAvatars inside a clean circular disc.
 */
export const GroupAvatarCollage: React.FC<{
  members: GroupAvatarMember[];
  size?: number;
}> = ({ members, size = 40 }) => {
  const tiles = members.slice(0, 4);
  if (tiles.length <= 1) {
    const only = tiles[0];
    return (
      <BotAvatar
        styleKey={only?.avatarStyle || 'grad-sky'}
        avatarConfig={only?.avatarConfig}
        text={only?.avatarText || only?.name?.slice(0, 1) || '群'}
        size={size}
        variant="circle"
        motion="static"
        isCoordinator={only?.roleType === 'coordinator'}
      />
    );
  }

  const pad = Math.max(4, Math.round(size * 0.11));
  const gap = Math.max(2, Math.round(size * 0.05));
  const inner = size - pad * 2;
  const cell = Math.floor((inner - gap) / 2);

  const renderTile = (m: GroupAvatarMember) => (
    <BotAvatar
      key={m.id}
      styleKey={m.avatarStyle || 'bot-blue'}
      avatarConfig={m.avatarConfig}
      text={m.avatarText || m.name?.slice(0, 1) || 'T'}
      size={cell}
      variant="circle"
      motion="static"
      isCoordinator={m.roleType === 'coordinator'}
    />
  );

  return (
    <span
      className="telo-group-collage"
      data-member-count={tiles.length}
      style={{
        width: size,
        height: size,
        borderRadius: '999px',
        background: '#e3e8f0',
        border: '1px solid rgba(26, 28, 31, 0.1)',
        padding: pad,
        display: 'inline-flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap,
        flexShrink: 0,
        boxSizing: 'border-box'
      }}
    >
      {tiles.length === 2 ? (
        <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap }}>
          {tiles.map(renderTile)}
        </span>
      ) : tiles.length === 3 ? (
        <>
          <span style={{ display: 'inline-flex', justifyContent: 'center' }}>{renderTile(tiles[0]!)}</span>
          <span style={{ display: 'inline-flex', justifyContent: 'center', gap }}>
            {renderTile(tiles[1]!)}
            {renderTile(tiles[2]!)}
          </span>
        </>
      ) : (
        <>
          <span style={{ display: 'inline-flex', justifyContent: 'center', gap }}>
            {renderTile(tiles[0]!)}
            {renderTile(tiles[1]!)}
          </span>
          <span style={{ display: 'inline-flex', justifyContent: 'center', gap }}>
            {renderTile(tiles[2]!)}
            {renderTile(tiles[3]!)}
          </span>
        </>
      )}
    </span>
  );
};
