// 서버 전용: Cloudflare Stream (영상 전용 서비스, 운영자 2026-11-30 '돈이 들더라도 가장 빠르게')
// 올리면 Cloudflare 가 여러 화질로 바꿔 두고, 보는 휴대폰의 인터넷 속도에 맞춰 화질을 골라 서울 서버에서 보낸다 (HLS).
// 환경 변수 (Vercel): CF_ACCOUNT_ID = Cloudflare 계정 ID, CF_STREAM_TOKEN = 'Stream 편집' 권한 API 토큰
// 영상 주소는 https://customer-…cloudflarestream.com/<uid>/manifest/video.m3u8 (글의 video_url 에 그대로 저장)

// 계정 ID 칸에 주소 뒷부분(예: '…/media/transformations')이나 빈칸이 같이 들어가도 32자리 ID 만 씀 (2026-12-13 영상이 안 올라가던 원인 의심)
const account = () => (process.env.CF_ACCOUNT_ID || '').match(/[a-f0-9]{32}/i)?.[0] || '';
const token = () => (process.env.CF_STREAM_TOKEN || '').trim();
export const streamEnabled = () => !!(account() && token());

type StreamVideo = {
  uid: string;
  readyToStream?: boolean;
  status?: { state?: string; pctComplete?: string; errorReasonText?: string };
  playback?: { hls?: string };
  thumbnail?: string;
  meta?: Record<string, string>;
};

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account()}/stream${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({})) as { success?: boolean; result?: T; errors?: { message?: string }[] };
  if (!res.ok || !json.success) throw new Error(json.errors?.[0]?.message ? `${json.errors[0].message} (${(json.errors[0] as { code?: number }).code ?? res.status})` : `Stream ${res.status} ${JSON.stringify(json).slice(0, 160)}`);
  return json.result as T;
}

/** 휴대폰이 바로 올릴 1회용 주소 (owner: 올리는 교우 id — 지울 때 주인 확인용) */
export const createDirectUpload = (owner: string) =>
  api<{ uploadURL: string; uid: string }>('/direct_upload', {
    method: 'POST',
    body: JSON.stringify({ maxDurationSeconds: 75, meta: { owner, app: 'catholicgram' } }),
  });

export const streamInfo = (uid: string) => api<StreamVideo>(`/${uid}`);

export const deleteStream = (uid: string) => api<unknown>(`/${uid}`, { method: 'DELETE' }).catch(() => null);

/** 예전 영상(주소)을 Stream 으로 옮기기 — Cloudflare 가 그 주소에서 직접 받아 감 */
export const copyToStream = (url: string, owner: string) =>
  api<StreamVideo>('/copy', { method: 'POST', body: JSON.stringify({ url, meta: { owner, app: 'catholicgram' } }) });

// Stream 영상 주소 → uid (우리 영상 주소가 아니면 null)
const STREAM_URL = /^https:\/\/(?:customer-[a-z0-9]+\.cloudflarestream\.com|videodelivery\.net)\/([a-f0-9]{32})\//;
export const streamUidFromUrl = (url: string | null | undefined) => (url ? url.match(STREAM_URL)?.[1] ?? null : null);

/** 점검용 (운영자 2026-12-13 '영상이 안 올라가'): 열쇠가 맞는지 + 최근 올린 영상들의 상태만 (주소·주인 등은 빼고) */
export async function streamHealth() {
  try {
    const list = await api<StreamVideo[]>('?limit=10');
    return {
      keyOk: true,
      recent: list.map(v => ({
        state: v.status?.state || null,
        ready: !!v.readyToStream,
        error: (v.status as { errorReasonCode?: string } | undefined)?.errorReasonCode || null,
        created: (v as { created?: string }).created || null,
      })),
    };
  } catch (e) {
    const raw = process.env.CF_ACCOUNT_ID || '';
    return { keyOk: false, error: e instanceof Error ? e.message : String(e), accountIdLooksOk: /^[a-f0-9]{32}$/i.test(raw.trim()), accountIdLength: raw.length };
  }
}
