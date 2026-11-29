import { createClient } from '@supabase/supabase-js';

// 이 기기의 알림 구독을 지금 로그인한 교우 것으로 옮기기 (2026-11-28 점검)
// 같은 휴대폰에서 로그아웃 없이 계정을 바꾸면 구독 줄이 예전 계정 것으로 남아(권한상 앱이 고쳐 쓸 수 없음) 예전 계정 알림이 이 휴대폰에 계속 갔음.
// 구독 주소(endpoint)와 열쇠는 이 기기만 아는 값이라, 그것을 가진 로그인한 교우에게 줄을 넘긴다.
export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return Response.json({ skipped: 'not configured' });
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const b = await request.json().catch(() => null) as { endpoint?: string; p256dh?: string; auth?: string; device?: string | null } | null;
  if (!b?.endpoint || !/^(https:\/\/|fcm:)/.test(b.endpoint) || b.endpoint.length > 2000 || !b.p256dh || !b.auth) return Response.json({ error: 'bad request' }, { status: 400 });
  const row = { user_id: user.id, endpoint: b.endpoint, p256dh: b.p256dh, auth: b.auth, device: typeof b.device === 'string' ? b.device.slice(0, 120) : null, last_seen: new Date().toISOString() };
  let { error } = await admin.from('push_subscriptions').upsert(row, { onConflict: 'endpoint' });
  if (error && (error.code === 'PGRST204' || error.code === '42703')) ({ error } = await admin.from('push_subscriptions').upsert({ user_id: row.user_id, endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth }, { onConflict: 'endpoint' }));
  return error ? Response.json({ error: error.message }, { status: 500 }) : Response.json({ ok: true });
}
