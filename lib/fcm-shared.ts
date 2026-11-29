// 앱(하이브리드) 알림 주소 표시 — 화면·서버 함께 씀 (lib/fcm 은 서버 전용)
export const FCM_PREFIX = 'fcm:';
export const isFcmEndpoint = (endpoint: string) => endpoint.startsWith(FCM_PREFIX);
