// 알림 한 개를 그 구독에 맞는 길로 보내기 (서버 전용, 2026-11-29)
//  - 웹 알림 구독(크롬·삼성 인터넷·아이폰·Play TWA 앱): web-push
//  - 안드로이드 앱(하이브리드)의 알림 주소 'fcm:<토큰>': Firebase (lib/fcm)
// 실패하면 statusCode 를 단 오류로 — 404·410 이면 보내는 쪽이 그 구독을 지운다 (예전과 같음)
import webpush from 'web-push';
import { PUSH_OPTIONS } from '@/lib/push-devices';
import { sendFcm, type FcmPayload } from '@/lib/fcm';
import { isFcmEndpoint } from '@/lib/fcm-shared';

export function deliverPush(sub: { endpoint: string; p256dh: string; auth: string }, payload: string | FcmPayload) {
  if (isFcmEndpoint(sub.endpoint)) {
    const p = typeof payload === 'string' ? (JSON.parse(payload) as FcmPayload) : payload;
    return sendFcm(sub.endpoint, p);
  }
  return webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, typeof payload === 'string' ? payload : JSON.stringify(payload), PUSH_OPTIONS);
}
