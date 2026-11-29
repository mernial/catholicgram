'use client';
// 고른 사진을 고르는 순간 알맞게 줄이기 (운영자 2026-11-29 화면 녹화: 사진 8장으로 콜라주를 하니 6칸이 비고, '효과'에서 사진이 까맣게 사라짐)
// 요즘 휴대폰 사진은 원본 한 장을 화면에 띄우는 데 메모리가 40~50MB 씩 든다. 사진 칸(최대 60장)·미리보기·콜라주·효과가 원본을 여러 번 풀어
// 안드로이드가 메모리를 아끼려 그림을 버려서 빈칸·검은 화면이 됐고, 앱도 느려졌다.
//  - 고친 것: 긴 쪽 2048px JPEG 로 줄인 사본으로 꾸미고 올린다 (올릴 때 어차피 1440px 로 줄이므로 결과 화질은 그대로)
//  - 사진 칸에는 360px 작은 그림만
// 줄이지 못하는 형식(HEIC 등 휴대폰이 못 여는 것)은 원본 그대로 둔다.

const EDIT_MAX = 2048;
const THUMB_MAX = 360;

async function draw(file: Blob, max: number, quality: number): Promise<Blob | null> {
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0, w, h);
    const out = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/jpeg', quality));
    canvas.width = canvas.height = 0; // 메모리 바로 돌려주기
    return out;
  } catch {
    return null;
  } finally {
    bmp?.close();
  }
}

/** 꾸미기·올리기용 사본 (긴 쪽 2048px). 이미 작거나 줄일 수 없으면 원본 */
export async function shrinkForEdit(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  if (file.size < 1.2 * 1024 * 1024) {
    // 작은 파일은 크기만 확인 (이미 작은 사진을 다시 압축하지 않게)
    try { const b = await createImageBitmap(file); const big = Math.max(b.width, b.height) > EDIT_MAX; b.close(); if (!big) return file; } catch { return file; }
  }
  const blob = await draw(file, EDIT_MAX, 0.9);
  if (!blob || blob.size >= file.size) return file;
  return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified });
}

/** 사진 칸에 보일 작은 그림 주소 (못 만들면 null) */
export async function thumbUrl(file: File): Promise<string | null> {
  const blob = await draw(file, THUMB_MAX, 0.8);
  return blob ? URL.createObjectURL(blob) : null;
}

/** 여러 장을 하나씩 차례로 (한꺼번에 풀면 그 자체로 메모리가 모자람) */
export async function prepPhotos(files: File[]): Promise<{ file: File; url: string; thumb: string }[]> {
  const out: { file: File; url: string; thumb: string }[] = [];
  for (const f of files) {
    const file = await shrinkForEdit(f);
    const url = URL.createObjectURL(file);
    out.push({ file, url, thumb: (await thumbUrl(file)) || url });
  }
  return out;
}

/** 여러 장을 차례로 줄이기 (파일만) */
export async function shrinkAll(files: File[]): Promise<File[]> {
  const out: File[] = [];
  for (const f of files) out.push(await shrinkForEdit(f));
  return out;
}
