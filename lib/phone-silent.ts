'use client';
// 휴대폰이 무음·진동인지 (Play 정식 앱이 알려 줌 — AppBridge ringer, 운영자 2026-12-30)
// 안드로이드는 무음이어도 음악 소리는 따로 나와서, 앱이 알려 주는 값으로 내 공간 음악·앱 안 알림 소리를 끈다.
// 예전 앱·인터넷 창·아이폰은 알 수 없음 → 'unknown' (예전처럼)
import { callNative, isNativeApp, onNative } from '@/lib/native-app';

export type Ringer = 'normal' | 'vibrate' | 'silent' | 'unknown';
let ringer: Ringer = 'unknown';
const listeners = new Set<(r: Ringer) => void>();
const set = (v: unknown) => {
  const next: Ringer = v === 'silent' || v === 'vibrate' || v === 'normal' ? v : ringer;
  if (next === ringer) return;
  ringer = next;
  listeners.forEach(f => f(ringer));
};

let started = false;
function start() {
  if (started || typeof window === 'undefined' || !isNativeApp()) return;
  started = true;
  callNative<{ ringer?: string }>('info', {}, 5000).then(d => set(d?.ringer), () => {});
  onNative('ringer', d => set(d.ringer));
  onNative('resume', d => set(d.ringer));
}

/** 무음이거나 진동이면 true (모르면 false) */
export const phoneQuiet = () => { start(); return ringer === 'silent' || ringer === 'vibrate'; };

/** 바뀔 때마다 알림 → 그만 받기 함수 */
export function onRingerChange(fn: (r: Ringer) => void): () => void {
  start();
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
