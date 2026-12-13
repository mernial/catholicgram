import { createClient } from '@supabase/supabase-js';
import { ADMIN_EMAILS } from '@/lib/admin';
import { copyToStream, createDirectUpload, streamEnabled, streamHealth, streamInfo, streamUidFromUrl } from '@/lib/stream';
import { mediaKeyFromUrl } from '@/lib/media-server';

// Cloudflare Stream (영상) — lib/stream
// GET → { enabled }
// POST { action: 'upload' } → { uploadURL, uid }            : 휴대폰이 uploadURL 로 영상을 바로 올림
// POST { action: 'status', uid } → { ready, hls, pct, error } : 올린 영상이 볼 준비가 됐는지 (내 영상만)
// POST { action: 'migrate', id } (관리자) → 예전 영상 글 하나를 Stream 으로 옮김

export async function GET(request: Request) {
  // ?check=1 : 열쇠가 맞는지·최근 올린 영상 상태 (점검용, 주소·주인은 보이지 않음)
  if (new URL(request.url).searchParams.get('check') === '1') {
    return Response.json({ enabled: streamEnabled(), ...(streamEnabled() ? await streamHealth() : {}) }, { headers: { 'Cache-Control': 'no-store' } });
  }
  return Response.json({ enabled: streamEnabled() });
}

export async function POST(request: Request) {
  if (!streamEnabled()) return Response.json({ enabled: false });
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) return Response.json({ error: '서버 설정이 완료되지 않았습니다.' }, { status: 503 });
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return Response.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return Response.json({ error: '로그인이 필요합니다.' }, { status: 401 });
  const isAdmin = !!user.email && ADMIN_EMAILS.includes(user.email);
  const body = ((await request.json().catch(() => ({}))) ?? {}) as { action?: string; uid?: string; id?: string };

  try {
    if (body.action === 'upload') {
      const r = await createDirectUpload(user.id);
      return Response.json({ enabled: true, uploadURL: r.uploadURL, uid: r.uid });
    }
    if (body.action === 'status') {
      if (!body.uid || !/^[a-f0-9]{32}$/.test(body.uid)) return Response.json({ error: 'bad uid' }, { status: 400 });
      const v = await streamInfo(body.uid);
      if (v.meta?.owner !== user.id && !isAdmin) return Response.json({ error: 'not yours' }, { status: 403 });
      return Response.json({
        ready: !!v.readyToStream,
        hls: v.playback?.hls || null,
        thumbnail: v.thumbnail || null,
        pct: Number(v.status?.pctComplete || 0),
        error: v.status?.state === 'error' ? (v.status.errorReasonText || '영상을 바꾸지 못했어요') : null,
      });
    }
    if (body.action === 'migrate') {
      // 예전(R2·수파베이스) 영상 → Stream. 옮기기를 시작하고 Stream 주소로 바꿔 둠 (Cloudflare 가 몇 분 안에 다 받아 감)
      if (!isAdmin) return Response.json({ error: '관리자만 할 수 있어요.' }, { status: 403 });
      const { data: post } = await admin.from('posts').select('id,user_id,video_url').eq('id', body.id || '').maybeSingle();
      if (!post?.video_url) return Response.json({ error: '영상 글이 아니에요.' }, { status: 400 });
      if (streamUidFromUrl(post.video_url)) return Response.json({ ok: true, already: true });
      const fromOurs = !!mediaKeyFromUrl(post.video_url) || post.video_url.startsWith(`${supabaseUrl}/storage/v1/object/public/post-videos/`);
      if (!fromOurs) return Response.json({ error: '우리 저장소 영상이 아니에요.' }, { status: 400 });
      const v = await copyToStream(post.video_url, post.user_id);
      return Response.json({ ok: true, uid: v.uid, hls: v.playback?.hls || null, from: post.video_url });
    }
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : 'Stream 오류' }, { status: 502 });
  }
  return Response.json({ error: 'bad request' }, { status: 400 });
}
