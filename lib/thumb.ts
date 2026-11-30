// 작은 칸용 사진 (운영자 2026-11-30 '사진이 바로 뜨게'): 글 사진을 올릴 때 긴 쪽 480px 작은 사본을 함께 올린다.
// 이름 약속: 원본 …_m.jpg ↔ 작은 사진 …_s.jpg (예전 사진은 _m 이 없어 원본 그대로)
const MAIN = /_m\.jpg(?=[?#]|$)/;
export const hasThumb = (url?: string | null) => !!url && MAIN.test(url);
export const thumbOf = (url: string) => url.replace(MAIN, '_s.jpg');
export const THUMB_OPTIONS = { maxSizeMB: 0.08, maxWidthOrHeight: 480, initialQuality: 0.78, useWebWorker: true };
