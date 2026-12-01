'use client';
// Play 정식 앱(웹뷰)에서 글 사진을 꾹 누르면 '사진 저장' (루비로사 신고 2026-12-01: '묵상말씀 카드를 꾸욱 눌러도 다운로드 메뉴가 안 떠요')
// 예전 앱(크롬)은 사진을 꾹 누르면 크롬이 '이미지 다운로드' 메뉴를 띄웠는데, 새 앱(웹뷰)에는 그 메뉴가 없고
// 대신 사진이 글자처럼 골라져 '번역·복사' 막대와 '글 복사' 막대가 떠서 남았음 → 사진은 고르지 못하게 하고 우리 저장 창을 띄움
import { askConfirm } from '@/components/ConfirmDialog';
import { toast } from '@/lib/chat-actions';
import { mediaResultText, saveMedia } from '@/lib/save-media';
import { isNativeApp } from '@/lib/native-app';

// 글 사진만 (프로필 사진·이모티콘·메시지 사진은 제외 — 메시지는 꾹 누르면 자기 메뉴가 있음)
const POST_PHOTO = /\/(posts|community-images)\/[^?#]+\.(jpe?g|png|webp)(?:[?#]|$)/i;
const fullUrl = (src: string) => src.replace(/_s\.jpg(?=[?#]|$)/, '_m.jpg').replace(/[?&]cgr=\d+/, '');

let installed = false;
export function installNativePhotoMenu() {
  if (installed || typeof document === 'undefined' || !isNativeApp()) return;
  installed = true;

  const style = document.createElement('style');
  style.textContent = 'img,video{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}';
  document.head.appendChild(style);

  let lastAt = 0;
  const offer = async (img: HTMLImageElement) => {
    if (Date.now() - lastAt < 1500) return; // contextmenu 와 손가락 타이머가 겹쳐도 한 번만
    lastAt = Date.now();
    try { document.getSelection()?.removeAllRanges(); } catch { /* 무시 */ }
    if (!(await askConfirm({ title: '이 사진을 저장할까요?', message: '휴대폰 사진첩(가톨릭그램)에 저장돼요.', ok: '저장', cancel: '취소', icon: 'image' }))) return;
    toast('저장하는 중…', 1500);
    toast(mediaResultText(await saveMedia([fullUrl(img.currentSrc || img.src)])), 2200);
  };
  const photoOf = (t: EventTarget | null): HTMLImageElement | null => {
    const el = t as Element | null;
    if (!el || el.tagName !== 'IMG') return null;
    const img = el as HTMLImageElement;
    return POST_PHOTO.test(img.currentSrc || img.src) ? img : null;
  };

  document.addEventListener('contextmenu', e => {
    const img = photoOf(e.target);
    if (!img) return;
    e.preventDefault();
    void offer(img);
  }, true);

  // 웹뷰가 contextmenu 를 안 보내는 휴대폰 대비: 손가락을 0.6초 가만히 대고 있으면
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sx = 0, sy = 0;
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  document.addEventListener('touchstart', e => {
    cancel();
    if (e.touches.length !== 1) return;
    const img = photoOf(e.target);
    if (!img) return;
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    timer = setTimeout(() => { timer = null; void offer(img); }, 600);
  }, { capture: true, passive: true });
  document.addEventListener('touchmove', e => {
    if (timer && (Math.abs(e.touches[0].clientX - sx) > 10 || Math.abs(e.touches[0].clientY - sy) > 10)) cancel();
  }, { capture: true, passive: true });
  document.addEventListener('touchend', cancel, { capture: true, passive: true });
  document.addEventListener('touchcancel', cancel, { capture: true, passive: true });
}
