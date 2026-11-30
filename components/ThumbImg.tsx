'use client';
// 작은 칸(내 공간·탐색 바둑판)에 쓰는 사진: 작은 사본(lib/thumb)이 있으면 그것을, 못 받으면 원본으로
import { hasThumb, thumbOf } from '@/lib/thumb';

export default function ThumbImg({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const small = hasThumb(src) ? thumbOf(src) : src;
  return (
    <img loading="lazy" decoding="async" src={small} alt={alt} className={className}
      onError={e => { const el = e.currentTarget; if (small !== src && el.dataset.full !== '1') { el.dataset.full = '1'; el.src = src; } }} />
  );
}
