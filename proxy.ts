// 안드로이드 앱 로그인 마무리 (lib/app-login-shared, 2026-12-01 교우 신고 '구글로 로그인이 안 돼요')
// 앱이 연 크롬 창에서 카카오·구글 로그인이 끝나 /auth/signin-complete?code=… 로 돌아오면, 화면을 그리기 전에 서버가
// code 를 로그인으로 바꾸고(PKCE) 302 로 앱을 연다. 구글·카카오 화면에서 누른 것에 이어진 이동이라 크롬이 앱을 열어 준다
// (화면의 자바스크립트로 옮기면 크롬이 막는 경우가 많아 '가톨릭그램으로 돌아가기'를 눌러야 했음).
// cg_app 쿠키가 없으면(웹 로그인) 아무것도 하지 않는다.
import { NextResponse, type NextRequest } from 'next/server';
import { appHandoffUrl, clearAppCookie, readAppCookie } from '@/lib/app-login-shared';

export async function proxy(request: NextRequest) {
  const url = request.nextUrl;
  const code = url.searchParams.get('code');
  const app = readAppCookie(request.headers.get('cookie'));
  if (!code || !app?.v) return NextResponse.next();

  const fail = () => new Response(null, { status: 302, headers: { Location: new URL('/auth/signin-complete?app_failed=1', request.url).toString(), 'Set-Cookie': clearAppCookie, 'Cache-Control': 'no-store' } });
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!base || !anon) return fail();
  try {
    const res = await fetch(`${base}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      headers: { apikey: anon, 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth_code: code, code_verifier: app.v }),
      cache: 'no-store',
    });
    const s = await res.json().catch(() => null) as { access_token?: string; refresh_token?: string; expires_in?: number; expires_at?: number; token_type?: string } | null;
    if (!res.ok || !s?.access_token || !s.refresh_token) return fail();
    return new Response(null, {
      status: 302,
      headers: { Location: appHandoffUrl(app.pkg, app.state, s as { access_token: string; refresh_token: string }), 'Set-Cookie': clearAppCookie, 'Cache-Control': 'no-store' },
    });
  } catch {
    return fail();
  }
}

export const config = { matcher: '/auth/signin-complete' };
