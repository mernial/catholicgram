// 안드로이드 앱 로그인(lib/app-login) 중 서버(proxy.ts·네이버 콜백)와 화면이 같이 쓰는 부분 — supabase 클라이언트를 부르지 않는 순수 함수만
// 2026-12-01: 로그인 뒤 크롬이 앱으로 저절로 돌아오지 않던 것(사람이 누르지 않은 자바스크립트 이동은 크롬이 앱을 열어 주지 않음) →
// 로그인 끝을 서버에서 마무리하고 서버 302 로 앱을 연다 (구글·카카오·네이버 화면에서 누른 것에 이어진 이동이라 크롬이 열어 줌)

export const APP_PACKAGES = ['com.catholicgram.android', 'com.catholicgram.android.dev'];
export const APP_COOKIE = 'cg_app';
export const APP_COOKIE_MAX_AGE = 20 * 60;

export type AppCookie = { pkg: string; state: string; v?: string }; // v: PKCE code_verifier (카카오·구글)

const b64urlEncode = (s: string) =>
  (typeof btoa === 'function' ? btoa(unescape(encodeURIComponent(s))) : Buffer.from(s, 'utf8').toString('base64'))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlDecode = (s: string) => {
  const b = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return typeof atob === 'function' ? decodeURIComponent(escape(atob(b))) : Buffer.from(b, 'base64').toString('utf8');
};

export const encodeAppCookie = (c: AppCookie) => b64urlEncode(JSON.stringify(c));

export function readAppCookie(cookieHeader: string | null | undefined): AppCookie | null {
  const raw = cookieHeader?.match(new RegExp(`(?:^|;\\s*)${APP_COOKIE}=([^;]+)`))?.[1];
  if (!raw) return null;
  try {
    const c = JSON.parse(b64urlDecode(raw)) as AppCookie;
    if (!APP_PACKAGES.includes(c.pkg) || !/^[\w-]{8,64}$/.test(c.state)) return null;
    if (c.v !== undefined && !/^[\w~.-]{43,128}$/.test(c.v)) return null;
    return c;
  } catch { return null; }
}

export const clearAppCookie = `${APP_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`;

type Tokens = { access_token: string; refresh_token: string; expires_in?: number; expires_at?: number; token_type?: string };

/** 로그인을 앱에 넘길 주소 (그 패키지의 앱만 열림) — 앱 AppBridge.handleLoginReturn 이 받음 */
export function appHandoffUrl(pkg: string, state: string, t: Tokens): string {
  const hash = new URLSearchParams({
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    expires_in: String(t.expires_in ?? 3600),
    expires_at: String(t.expires_at ?? Math.floor(Date.now() / 1000) + (t.expires_in ?? 3600)),
    token_type: t.token_type || 'bearer',
    type: 'app',
  }).toString();
  return `intent://auth#Intent;scheme=catholicgram;package=${pkg};S.cg_state=${encodeURIComponent(state)};S.cg_hash=${encodeURIComponent(hash)};end`;
}

// ---- 네이버: 앱이 네이버 콜백 주소를 직접 받는 경우 (2026-12-01) ----
// 앱이 사이트 주소 전체를 맡아서, 네이버가 돌려보낸 /api/auth/naver/callback 을 안드로이드가 크롬 대신 앱(웹뷰)에 넘길 수 있다.
// 웹뷰에는 크롬의 naver_state 쿠키가 없으므로: 앱 로그인으로 시작한 state 는 서버가 서명해 두고('a.시각.무작위.서명'),
// 웹뷰가 네이버 단추를 누를 때 심어 둔 쿠키(NAVER_APP_PENDING, 10분)가 있을 때만 쿠키 없는 콜백을 받아 준다.
export const NAVER_APP_PENDING = 'naver_app_pending';
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
async function sign(text: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))).slice(0, 40);
}
export async function makeAppNaverState(secret: string) {
  const body = `a.${Date.now()}.${crypto.randomUUID().replace(/-/g, '')}`;
  return `${body}.${await sign(body, secret)}`;
}
export async function validAppNaverState(state: string, secret: string) {
  const m = state.match(/^(a\.(\d{13})\.[a-f0-9]{32})\.([a-f0-9]{40})$/);
  if (!m || Date.now() - Number(m[2]) > 10 * 60 * 1000 || Date.now() < Number(m[2]) - 60_000) return false;
  return (await sign(m[1], secret)) === m[3];
}
