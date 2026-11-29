// 안드로이드 앱(하이브리드, android-app/)으로 보내는 휴대폰 알림 — Firebase Cloud Messaging (HTTP v1) (2026-11-29)
// 앱의 알림 주소(FCM 토큰)는 웹 알림 구독과 같은 push_subscriptions 표에 endpoint = 'fcm:<토큰>' 으로 들어간다
// → 같은 기기에는 하나만(onePerDevice)·알림 잠시 끄기·계정 바꿀 때 옮기기가 웹 알림과 똑같이 된다.
// 서버 열쇠: Vercel 환경 변수 FIREBASE_SERVICE_ACCOUNT (Firebase → 프로젝트 설정 → 서비스 계정 → 새 비공개 키 의 JSON 전체)
import { createSign } from 'crypto';

import { FCM_PREFIX } from '@/lib/fcm-shared';
export { FCM_PREFIX, isFcmEndpoint } from '@/lib/fcm-shared';

type ServiceAccount = { project_id: string; client_email: string; private_key: string };
let account: ServiceAccount | null | undefined;
const serviceAccount = (): ServiceAccount | null => {
  if (account !== undefined) return account;
  try {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    const j = raw ? JSON.parse(raw) as Partial<ServiceAccount> : null;
    account = j?.project_id && j.client_email && j.private_key ? { project_id: j.project_id, client_email: j.client_email, private_key: j.private_key.replace(/\\n/g, '\n') } : null;
  } catch { account = null; }
  return account;
};
export const fcmConfigured = () => !!serviceAccount();

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

// 구글 접근 토큰 (1시간짜리) — 55분 동안 다시 씀
let cached: { token: string; until: number } | null = null;
async function accessToken(sa: ServiceAccount): Promise<string> {
  if (cached && Date.now() < cached.until) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${head}.${claim}`);
  const jwt = `${head}.${claim}.${b64url(signer.sign(sa.private_key))}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  });
  const j = await res.json().catch(() => ({})) as { access_token?: string; expires_in?: number };
  if (!res.ok || !j.access_token) throw Object.assign(new Error('fcm auth failed'), { statusCode: 500 });
  cached = { token: j.access_token, until: Date.now() + Math.min(55 * 60, (j.expires_in || 3600) - 60) * 1000 };
  return j.access_token;
}

export type FcmPayload = { title?: string; body?: string; url?: string; tag?: string; group?: { title?: string; url?: string } };

// 알림 한 개 보내기. 받을 수 없는 토큰(앱 지움 등)이면 statusCode 410 으로 실패 → 보내는 쪽이 웹 알림처럼 구독을 지움
export async function sendFcm(endpoint: string, payload: FcmPayload): Promise<void> {
  const sa = serviceAccount();
  if (!sa) throw Object.assign(new Error('fcm not configured'), { statusCode: 503 });
  const token = endpoint.slice(FCM_PREFIX.length);
  const data: Record<string, string> = {
    title: payload.title || '가톨릭그램', body: payload.body || '', url: payload.url || '/', tag: payload.tag || '',
    ...(payload.group?.title ? { group_title: payload.group.title } : {}), ...(payload.group?.url ? { group_url: payload.group.url } : {}),
  };
  // 데이터 메시지 + 높은 우선순위: 앱(PushService)이 직접 알림을 만들고(합치기·소리), 잠자기 중에도 바로 깨움. 하루 지나면 버림
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken(sa)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { token, data, android: { priority: 'HIGH', ttl: '86400s' } } }),
  });
  if (res.ok) return;
  const err = await res.json().catch(() => ({})) as { error?: { status?: string; details?: { errorCode?: string }[] } };
  const code = err.error?.details?.find(d => d.errorCode)?.errorCode || err.error?.status || '';
  const gone = res.status === 404 || code === 'UNREGISTERED';
  throw Object.assign(new Error(`fcm ${res.status} ${code}`), { statusCode: gone ? 410 : res.status });
}

// 점검: 열쇠 → 구글 로그인 → 가짜 토큰으로 validate_only 보내기 (구글이 '토큰이 틀렸다'고 답하면 로그인·권한은 정상)
export async function fcmCheck(): Promise<{ configured: boolean; project?: string; auth?: 'ok' | 'fail'; send?: string }> {
  const sa = serviceAccount();
  if (!sa) return { configured: false };
  let token: string;
  try { token = await accessToken(sa); } catch { return { configured: true, project: sa.project_id, auth: 'fail' }; }
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ validate_only: true, message: { token: 'cg-check-invalid-token', data: { title: 'check' } } }),
  }).catch(() => null);
  const j = res ? await res.json().catch(() => ({})) as { error?: { status?: string } } : {};
  // 400 INVALID_ARGUMENT(토큰이 틀림) = 보낼 권한은 있음 · 403 = 권한 없음(FCM API 꺼짐 등) · 401 = 로그인 문제
  const send = !res ? 'network' : res.ok ? 'ok' : res.status === 400 || res.status === 404 ? 'ok (가짜 토큰이라 거절 — 정상)' : `${res.status} ${j.error?.status || ''}`.trim();
  return { configured: true, project: sa.project_id, auth: 'ok', send };
}
