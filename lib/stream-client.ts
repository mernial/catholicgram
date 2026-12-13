'use client';
// 휴대폰 쪽: 영상을 Cloudflare Stream 으로 바로 올리기 (서버 lib/stream · /api/stream, 운영자 2026-11-30)
// Stream 이 켜져 있으면 휴대폰에서 영상을 줄이지 않는다 — Cloudflare 가 여러 화질로 바꿔 줌
import { supabase } from '@/lib/supabase';

export const STREAM_MAX_MB = 190; // 한 번에 올리는 크기 한도 (Stream 기본 올리기 200MB)

let enabledCache: Promise<boolean> | null = null;
export function streamOn(): Promise<boolean> {
  if (!enabledCache) enabledCache = fetch('/api/stream').then(r => r.json()).then(j => !!j.enabled).catch(() => { enabledCache = null; return false; });
  return enabledCache;
}

async function call(body: object) {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch('/api/stream', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`앱 서버 ${res.status}: ${json.error || (res.status === 403 ? '보안 확인에 막힘' : '오류')}`);
  return json;
}

function putFile(url: string, file: Blob, onPct: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onPct(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`영상 서버가 받지 않음 ${xhr.status} ${(xhr.responseText || '').slice(0, 100)}`)));
    xhr.onerror = () => reject(new Error('영상 서버로 보내다 인터넷이 끊김'));
    const form = new FormData();
    form.append('file', file, 'video.mp4');
    xhr.send(form);
  });
}

/** 올리고 볼 준비가 될 때까지 기다림 → { hls, thumbnail } (onStatus: 화면에 보일 안내) */
export async function uploadToStream(file: Blob, onStatus: (s: string) => void): Promise<{ uid: string; hls: string; thumbnail: string | null }> {
  const { uploadURL, uid } = await call({ action: 'upload' }) as { uploadURL: string; uid: string };
  await putFile(uploadURL, file, p => onStatus(`영상 올리는 중... ${p}%`));
  return waitReady(uid, onStatus);
}

export async function waitReady(uid: string, onStatus: (s: string) => void, maxMs = 5 * 60_000) {
  const until = Date.now() + maxMs;
  for (;;) {
    const s = await call({ action: 'status', uid }).catch(() => null) as { ready?: boolean; hls?: string; thumbnail?: string | null; pct?: number; error?: string | null } | null;
    if (s?.error) throw new Error(s.error);
    if (s?.ready && s.hls) return { uid, hls: s.hls, thumbnail: s.thumbnail ?? null };
    if (Date.now() > until) throw new Error('영상 준비가 너무 오래 걸려요');
    onStatus(`영상을 여러 화질로 바꾸는 중... ${Math.round(s?.pct || 0)}%`);
    await new Promise(r => setTimeout(r, 2500));
  }
}
