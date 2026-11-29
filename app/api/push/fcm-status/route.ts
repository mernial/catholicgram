import { fcmCheck } from '@/lib/fcm';

// 서버가 Firebase 알림을 보낼 수 있는지 점검 (2026-11-29): 열쇠가 있는지 · 구글에 로그인되는지 · 가짜 주소로 '시험 보내기(validate_only)'
// 비밀값은 내보내지 않고 된다/안 된다만. 실제로 아무에게도 알림이 가지 않음
export const dynamic = 'force-dynamic';
export async function GET() {
  return Response.json(await fcmCheck());
}
