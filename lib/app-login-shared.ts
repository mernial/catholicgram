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
