/**
 * Shared single-requestAnimationFrame scheduler, deterministic seed hashing,
 * page visibility pause, and prefers-reduced-motion observer.
 *
 * Shared rAF clock pattern adapted from Monkee Core
 * (https://github.com/zxzin/monkee-core), MIT License,
 * Copyright (c) 2026 zxzin and Monkee Core contributors.
 */

type FrameCallback = (now: number) => void;

const liveCallbacks = new Set<FrameCallback>();
let pendingFrame = 0;
let visibilityBound = false;

function isBrowserVisible(): boolean {
  return typeof document === 'undefined' ? true : !document.hidden;
}

function tick(now: number) {
  pendingFrame = 0;
  if (!isBrowserVisible()) return;
  for (const cb of liveCallbacks) {
    cb(now);
  }
  if (liveCallbacks.size > 0 && !pendingFrame && typeof requestAnimationFrame === 'function') {
    pendingFrame = requestAnimationFrame(tick);
  }
}

function syncLoop() {
  if (typeof requestAnimationFrame !== 'function' || typeof cancelAnimationFrame !== 'function') {
    return;
  }
  const shouldRun = liveCallbacks.size > 0 && isBrowserVisible();
  if (!shouldRun && pendingFrame) {
    cancelAnimationFrame(pendingFrame);
    pendingFrame = 0;
  } else if (shouldRun && !pendingFrame) {
    pendingFrame = requestAnimationFrame(tick);
  }
}

function ensureVisibilityListener() {
  if (visibilityBound || typeof document === 'undefined') return;
  visibilityBound = true;
  document.addEventListener('visibilitychange', syncLoop);
}

export function subscribeApeFrame(cb: FrameCallback, active: boolean): () => void {
  ensureVisibilityListener();
  if (active) {
    liveCallbacks.add(cb);
  } else {
    liveCallbacks.delete(cb);
  }
  syncLoop();

  return () => {
    liveCallbacks.delete(cb);
    syncLoop();
  };
}

export function getActiveApeFrameCount(): number {
  return liveCallbacks.size;
}

export function hashSeed(input?: number | string): number {
  if (typeof input === 'number' && Number.isFinite(input) && input > 0) {
    return input;
  }
  const str = typeof input === 'string' && input.length > 0 ? input : 'telo-ape';
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 997) + 1;
}

export function isReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function subscribeReducedMotion(cb: (reduced: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  const onChange = () => cb(mq.matches);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}
