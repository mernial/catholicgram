'use client';
// Cloudflare Stream 영상(…/manifest/video.m3u8) 틀기 (lib/stream, 운영자 2026-11-30)
// 아이폰·맥 사파리는 HLS 를 바로 틀고, 안드로이드·크롬은 hls.js 로 튼다 (보는 휴대폰의 인터넷 속도에 맞춰 화질을 저절로 고름).
// hls.js 는 버전을 고정하고 무결성 값(SRI)을 붙여 CDN 에서 받는다 (값은 npm hls.js@1.5.20 dist/hls.min.js 와 같음)
import { useEffect, type RefObject } from 'react';

const HLS_VERSION = '1.5.20';
const HLS_SRI = 'sha384-V5ruNBgmYcC3SJRUQeNykAAAgde5gOFq/Hu0CZj7bygDP0yRIhkvX8+w0u/7mRvr';
const HLS_CDNS = [
  `https://cdn.jsdelivr.net/npm/hls.js@${HLS_VERSION}/dist/hls.min.js`,
  `https://unpkg.com/hls.js@${HLS_VERSION}/dist/hls.min.js`,
];

export const isHls = (url?: string | null) => !!url && /\.m3u8(?=[?#]|$)/i.test(url);

type HlsInstance = { levels: { height?: number; bitrate?: number }[]; startLevel: number; loadSource(src: string): void; attachMedia(v: HTMLMediaElement): void; destroy(): void; on(ev: string, fn: (e: unknown, d: { fatal?: boolean; type?: string; levels?: { height?: number }[] }) => void): void; recoverMediaError(): void; startLoad(): void };
type HlsCtor = { new (cfg?: Record<string, unknown>): HlsInstance; isSupported(): boolean; Events: { ERROR: string; MANIFEST_PARSED: string; FRAG_BUFFERED: string } };

let loading: Promise<HlsCtor | null> | null = null;
function loadScript(src: string): Promise<boolean> {
  return new Promise(resolve => {
    const s = document.createElement('script');
    s.src = src; s.async = true; s.integrity = HLS_SRI; s.crossOrigin = 'anonymous';
    s.onload = () => resolve(true);
    s.onerror = () => { s.remove(); resolve(false); };
    document.head.appendChild(s);
  });
}
export function loadHls(): Promise<HlsCtor | null> {
  const w = window as unknown as { Hls?: HlsCtor };
  if (w.Hls) return Promise.resolve(w.Hls);
  if (!loading) loading = (async () => {
    for (const src of HLS_CDNS) if (await loadScript(src)) return w.Hls ?? null;
    loading = null; // 다음에 다시 시도
    return null;
  })();
  return loading;
}

const nativeHls = (v: HTMLVideoElement) => {
  const ua = navigator.userAgent;
  const apple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua));
  return apple && !!v.canPlayType('application/vnd.apple.mpegurl');
};

/** <video ref> 에 영상 주소를 건다. HLS 가 아니면 그냥 src. enabled=false 면 아직 걸지 않음(멀리 있는 영상) */
export function useVideoSource(ref: RefObject<HTMLVideoElement | null>, src: string, enabled = true) {
  useEffect(() => {
    const v = ref.current;
    if (!v || !isHls(src) || !enabled) return;
    if (nativeHls(v)) { v.src = src; return; }
    let hls: HlsInstance | null = null;
    let dead = false;
    const cleanups: (() => void)[] = [];
    loadHls().then(Hls => {
      if (dead) return;
      if (!Hls || !Hls.isSupported()) { v.src = src; return; } // 마지막 수단: 휴대폰이 직접
      // 높은 화질로 시작 + 끊김 없이 (운영자 2026-12-06 '낮은 화질로 시작하지 말고 높은 화질로, 그래도 끊기지 않게'):
      //  - 화면 크기에 맞는 가장 높은 화질부터 받음 (capLevelToPlayerSize: 휴대폰 화면보다 큰 화질은 받지 않음)
      //  - 재생은 앞으로 2.5초 이상 받아 둔 뒤에 시작 (그 전엔 표지 그림이 보임) → 시작하자마자 멈칫하지 않음
      //  - 넉넉히 30초까지 미리 받음. 인터넷이 정말 느려지면 멈추는 대신 화질을 잠시 낮춤(그대로 둠)
      hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 30, backBufferLength: 10, startFragPrefetch: true, abrEwmaDefaultEstimate: 8_000_000, abrBandWidthFactor: 0.9 });
      const h = hls;
      h.on(Hls.Events.MANIFEST_PARSED, (_e, d) => {
        const n = d?.levels?.length ?? h.levels.length;
        if (n > 0) h.startLevel = n - 1; // 가장 높은 화질(화면 크기로 잘림)부터
      });
      // 2.5초 받아 둘 때까지 재생을 미룸: 그사이 play() 를 부르면 기억해 두었다가 준비되면 틂
      const realPlay = v.play.bind(v);
      let ready = false, wanted = false;
      const holdPlay = () => { wanted = true; return Promise.resolve(); };
      (v as HTMLVideoElement & { play: () => Promise<void> }).play = holdPlay;
      // 기다리는 동안 화면 밖으로 나가 멈춤(pause)을 부르면 '틀어 달라'를 취소
      const realPause = v.pause.bind(v);
      const holdPause = () => { wanted = false; realPause(); };
      v.pause = holdPause;
      const release = () => {
        if (ready || dead) return;
        if (v.pause === holdPause) v.pause = realPause;
        ready = true;
        if (v.play === holdPlay) (v as HTMLVideoElement & { play: () => Promise<void> }).play = realPlay;
        if (wanted) realPlay().catch(() => { v.muted = true; realPlay().catch(() => {}); });
      };
      const ahead = () => { try { for (let k = 0; k < v.buffered.length; k++) if (v.buffered.start(k) <= v.currentTime + 0.1 && v.buffered.end(k) > v.currentTime) return v.buffered.end(k) - v.currentTime; } catch { /* 무시 */ } return 0; };
      h.on(Hls.Events.FRAG_BUFFERED, () => { if (!ready && (ahead() >= 2.5 || (v.duration && ahead() >= v.duration - v.currentTime - 0.2))) release(); });
      setTimeout(release, 6000); // 아주 느린 인터넷이면 6초 뒤엔 그냥 시작
      cleanups.push(() => { if (v.play === holdPlay) (v as HTMLVideoElement & { play: () => Promise<void> }).play = realPlay; if (v.pause === holdPause) v.pause = realPause; });
      h.on(Hls.Events.ERROR, (_e, d) => {
        if (!d?.fatal) return;
        if (d.type === 'mediaError') h.recoverMediaError(); else h.startLoad();
      });
      hls.loadSource(src);
      hls.attachMedia(v);
    });
    return () => { dead = true; cleanups.forEach(f => f()); hls?.destroy(); };
  }, [ref, src, enabled]);
}

/** <video src=…> 에 넣을 값: HLS 는 useVideoSource 가 붙이므로 비워 둠 */
export const plainSrc = (src: string, suffix = '') => (isHls(src) ? undefined : `${src}${suffix}`);

/** 앱을 연 뒤 한가할 때 미리: 재생 프로그램(hls.js)을 받아 두고 영상 서버에 길을 열어 둠 → 첫 영상을 누르면 바로 시작
 *  (예전엔 첫 영상을 누를 때에야 약 400KB 프로그램을 받아서 첫 영상만 늦었음). 아이폰·맥 사파리는 필요 없음 */
let warmed = false;
export function warmUpVideo(sampleUrl?: string | null) {
  if (warmed || typeof window === 'undefined') return;
  warmed = true;
  const go = () => {
    try {
      const host = sampleUrl && isHls(sampleUrl) ? new URL(sampleUrl).origin : null;
      for (const origin of [host, 'https://cdn.jsdelivr.net'].filter(Boolean) as string[]) {
        const l = document.createElement('link'); l.rel = 'preconnect'; l.href = origin; l.crossOrigin = 'anonymous'; document.head.appendChild(l);
      }
    } catch { /* 무시 */ }
    const v = document.createElement('video');
    if (!nativeHls(v)) void loadHls();
  };
  const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (ric) ric(go, { timeout: 4000 }); else setTimeout(go, 2500);
}
