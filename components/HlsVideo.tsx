'use client';
// <video> 그대로 쓰되 Cloudflare Stream 영상(HLS)도 틀 수 있게 (lib/hls-video)
import { useRef, type VideoHTMLAttributes } from 'react';
import { plainSrc, useVideoSource } from '@/lib/hls-video';

export default function HlsVideo({ src, ...rest }: Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src'> & { src: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useVideoSource(ref, src);
  return <video ref={ref} src={plainSrc(src)} {...rest} />;
}
