import { createClient } from '@supabase/supabase-js';
import { fcmCheck } from '@/lib/fcm';

// 서버가 Firebase 알림을 보낼 수 있는지 점검 (2026-11-29): 열쇠가 있는지 · 구글에 로그인되는지 · 가짜 주소로 '시험 보내기(validate_only)'
// + 알림 받기로 등록된 안드로이드 앱(하이브리드) 기기 수·마지막 등록 시각 (누구인지는 내보내지 않음). 실제로 아무에게도 알림이 가지 않음
export const dynamic = 'force-dynamic';
export async function GET() {
  const check = await fcmCheck();
  let appDevices: number | null = null, lastAppSeen: string | null = null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (url && key) {
    const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { count } = await admin.from('push_subscriptions').select('id', { count: 'exact', head: true }).like('endpoint', 'fcm:%');
    appDevices = count ?? null;
    const { data } = await admin.from('push_subscriptions').select('last_seen').like('endpoint', 'fcm:%').order('last_seen', { ascending: false }).limit(1).maybeSingle();
    lastAppSeen = (data as { last_seen?: string } | null)?.last_seen || null;
  }
  return Response.json({ ...check, appDevices, lastAppSeen });
}
