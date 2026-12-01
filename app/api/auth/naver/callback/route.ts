import { createClient } from '@supabase/supabase-js';
import { NAVER_APP_PENDING, appHandoffUrl, clearAppCookie, readAppCookie, validAppNaverState } from '@/lib/app-login-shared';

// 네이버 로그인 완료: 네이버 회원 정보를 확인한 뒤 Supabase 계정에 로그인시킨다.
// - 네이버 회원마다 고정된 내부 이메일(naver-<네이버ID>@naver.catholicgram.app)로 계정을 만들어
//   다른 로그인 방식의 계정과 섞이지 않게 한다.
// - Supabase 의 일회용 로그인 링크(magic link)를 서버에서 만들어 바로 이동시키므로 메일은 보내지 않는다.

const fail = (origin: string, reason: string) => new Response(null, {
  status: 302,
  headers: {
    Location: `${origin}/?login_error=${reason}`,
    'Set-Cookie': 'naver_state=; Path=/api/auth/naver; Max-Age=0',
  },
});

export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = url.origin;
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (url.searchParams.get('error')) return fail(origin, 'naver_cancelled');

  const savedState = request.headers.get('cookie')?.match(/(?:^|;\s*)naver_state=([^;]+)/)?.[1];
  // 보통은 같은 브라우저의 쿠키와 견줌. 앱(웹뷰)이 콜백 주소를 직접 받은 경우엔 쿠키가 없으므로
  // 서버가 서명한 앱용 state + 웹뷰가 네이버 단추를 누를 때 심은 쿠키(10분)로 확인 (lib/app-login-shared)
  const cookieOk = !!savedState && state === savedState;
  const appPending = new RegExp(`(?:^|;\\s*)${NAVER_APP_PENDING}=1`).test(request.headers.get('cookie') || '');
  const appOk = !cookieOk && !!state && appPending && await validAppNaverState(state, process.env.NAVER_CLIENT_SECRET || '');
  if (!code || !state || !(cookieOk || appOk)) return fail(origin, 'naver_state');

  const clientId = process.env.NAVER_CLIENT_ID;
  const clientSecret = process.env.NAVER_CLIENT_SECRET;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!clientId || !clientSecret || !supabaseUrl || !serviceRoleKey) return fail(origin, 'naver_not_configured');

  // 1) 접근 토큰
  const tokenUrl = new URL('https://nid.naver.com/oauth2.0/token');
  Object.entries({ grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret, code, state })
    .forEach(([k, v]) => tokenUrl.searchParams.set(k, v));
  const tokenRes = await fetch(tokenUrl, { cache: 'no-store' }).catch(() => null);
  const token = tokenRes?.ok ? await tokenRes.json() as { access_token?: string } : null;
  if (!token?.access_token) return fail(origin, 'naver_token');

  // 2) 네이버 회원 정보
  const meRes = await fetch('https://openapi.naver.com/v1/nid/me', {
    headers: { Authorization: `Bearer ${token.access_token}` }, cache: 'no-store',
  }).catch(() => null);
  // birthday('MM-DD'): 네이버 개발자 센터에서 '생일' 항목을 켜고 교우가 동의한 경우에만 온다 → 프로필 생일이 비어 있으면 앱이 채움
  const me = meRes?.ok ? await meRes.json() as { response?: { id?: string; email?: string; nickname?: string; name?: string; birthday?: string } } : null;
  const naver = me?.response;
  if (!naver?.id) return fail(origin, 'naver_profile');

  // 3) Supabase 계정 만들기(처음이면) → 일회용 로그인 링크로 이동
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const email = `naver-${naver.id.replace(/[^A-Za-z0-9_-]/g, '').toLowerCase()}@naver.catholicgram.app`;
  const { error: createError } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    app_metadata: { naver_id: naver.id },
    user_metadata: { provider: 'naver', naver_email: naver.email || null, name: naver.name || null, nickname: naver.nickname || null, birthday: naver.birthday || null },
  });
  if (createError && !/already|registered|exists/i.test(createError.message)) return fail(origin, 'naver_account');

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email,
    options: { redirectTo: `${origin}/auth/signin-complete` },
  });
  if (linkError || !link?.properties?.action_link) return fail(origin, 'naver_account');
  // 이미 가입한 교우: 네이버가 생일을 새로 알려 주면 로그인 정보에 적어 둔다
  if (naver.birthday && link.user && link.user.user_metadata?.birthday !== naver.birthday) {
    await admin.auth.admin.updateUserById(link.user.id, { user_metadata: { ...link.user.user_metadata, birthday: naver.birthday } }).catch(() => {});
  }

  // 안드로이드 앱이 연 크롬 창이면(lib/app-login-shared): 일회용 링크를 서버에서 바로 로그인으로 바꿔 302 로 앱을 연다
  // (네이버 화면에서 누른 것에 이어진 이동이라 크롬이 앱을 열어 줌 — 2026-12-01)
  const app = readAppCookie(request.headers.get('cookie'));
  if (app && link.properties.hashed_token) {
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
    const vr = await fetch(`${supabaseUrl}/auth/v1/verify`, {
      method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'magiclink', token_hash: link.properties.hashed_token }), cache: 'no-store',
    }).catch(() => null);
    const sess = vr?.ok ? await vr.json().catch(() => null) as { access_token?: string; refresh_token?: string; expires_in?: number; expires_at?: number; token_type?: string } | null : null;
    if (sess?.access_token && sess.refresh_token) {
      const h = new Headers({ Location: appHandoffUrl(app.pkg, app.state, sess as { access_token: string; refresh_token: string }), 'Cache-Control': 'no-store' });
      h.append('Set-Cookie', 'naver_state=; Path=/api/auth/naver; Max-Age=0');
      h.append('Set-Cookie', clearAppCookie);
      return new Response(null, { status: 302, headers: h });
    }
    // 못 바꾸면 예전처럼 링크로 (화면의 '돌아가기' 단추)
  }

  const h = new Headers({ Location: link.properties.action_link });
  h.append('Set-Cookie', 'naver_state=; Path=/api/auth/naver; Max-Age=0');
  h.append('Set-Cookie', `${NAVER_APP_PENDING}=; Path=/api/auth/naver; Max-Age=0; Secure; SameSite=Lax`);
  return new Response(null, { status: 302, headers: h });
}
