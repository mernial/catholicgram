import webpush from 'web-push';
import { PUSH_OPTIONS } from '@/lib/push-devices';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { VAPID_PUBLIC_KEY } from '@/lib/push';
import { ADMIN_EMAILS } from '@/lib/admin';
import { extractMentions } from '@/lib/mentions';
import { STICKER_PACKS, chatPreview, postPlainText } from '@/lib/stickers';
import { badgeOf } from '@/lib/badges';
import { onePerDevice, type PushSub } from '@/lib/push-devices';
import { postMentionTargets } from '@/lib/push-send';

// 새 댓글/메시지가 생겼을 때 받는 사람의 휴대폰으로 푸시 알림을 보낸다.
// 클라이언트는 방금 자신이 작성한 댓글/메시지의 id만 보내고,
// 받는 사람과 내용은 서버가 DB에서 직접 확인한다.

export const maxDuration = 30; // 테스트 알림은 10초 기다렸다 보낸다

// 지금 그 대화방을 보고 있는 교우에게는 애플 기기(아이폰·아이패드·맥 사파리) 휴대폰 알림을 보내지 않는다.
// 애플은 푸시가 오면 알림을 꼭 띄워야 해서(안 띄우면 알림 권한을 거둠) 서비스 워커가 소리 없이 띄우고 바로 닫아도 배너가 잠깐 보였음(운영자: 아이패드).
// 대화방을 보고 있으면 앱이 몇 초 안에 읽음 표시를 하므로(1:1 은 3초마다 새 메시지 확인, 단체방은 받자마자 1.5초 뒤) 애플 기기에는
// 메시지가 생긴 뒤 5초까지 기다렸다가 아직 안 읽었을 때만 보낸다. 안드로이드·컴퓨터는 바로 보내고 서비스 워커가 보고 있으면 띄우지 않음
const VIEW_WAIT_MS = 5000;
const isApplePush = (endpoint: string) => { try { return /(^|\.)push\.apple\.com$/.test(new URL(endpoint).hostname); } catch { return false; } };

const MAX_AGE_MS = 2 * 60 * 1000; // 오래된 글로 알림을 반복 발송하는 것을 막기 위함

type NotifyBody = { type?: 'badge' | 'sticker_gift' | 'music_gift' | 'group_message' | 'test' | 'lounge_call' | 'lounge_mention' | 'letter_gift' | 'letter_reply' | 'comment' | 'post' | 'story' | 'anon_reply' | 'letter' | 'message' | 'follow' | 'feedback' | 'feedback_reply' | 'report' | 'report_reply' | 'tester_added' | 'tester_remind' | 'tester_restart' | 'tester_attend' | 'tester_attend_good' | 'tester_switch'; id?: string };
// group: 같은 tag 로 여러 알림이 오면 휴대폰에서 'group.title N개' 하나로 합침 (public/sw.js combined). 누르면 가장 최근 것으로
// icon·image: 휴대폰 알림의 그림 (선물 상자 등, public/sw.js 가 그대로 씀)
type Payload = { title: string; body: string; url: string; tag: string; group?: { title: string }; icon?: string; image?: string };
// 관리자의 선물 알림: 선물 상자 그림, 누르면 앱에서 상자를 열어 무슨 선물인지 확인 (components/GiftBox)
const giftPayload = (key: string): Payload => ({
  title: '🎁 관리자의 선물이 도착했습니다', body: '눌러서 어떤 선물인지 확인해 보세요',
  url: `/?gift=${encodeURIComponent(key)}`, tag: `gift-${key}`, icon: '/gift-icon-192.png', image: '/gift-banner.jpg',
});

const truncate = (text: string, max = 80) => (text.length > max ? `${text.slice(0, /[\uDC00-\uDFFF]/.test(text[max] || '') ? max - 1 : max)}…` : text); // 이모티콘 반쪽 '�' 막기

// 지금 그 대화방을 화면에 띄우고 있는 교우 (앱이 8초마다 적음, 20초 지나면 안 봄). 표가 없으면(SQL 전) 아무도 없음
const PRESENCE_TTL_MS = 20_000;
async function viewingNow(admin: SupabaseClient, who: { userId: string; room: string }[]) {
  const rooms = Array.from(new Set(who.map(w => w.room)));
  const { data, error } = await admin.from('chat_presence').select('user_id, room')
    .in('user_id', who.map(w => w.userId)).in('room', rooms).gt('seen_at', new Date(Date.now() - PRESENCE_TTL_MS).toISOString());
  if (error || !data) return new Set<string>();
  const wanted = new Set(who.map(w => `${w.userId}|${w.room}`));
  return new Set(data.filter(r => wanted.has(`${r.user_id}|${r.room}`)).map(r => r.user_id as string));
}

// 채팅방 알림을 끈 교우 (supabase/chat-settings.sql 의 chat_mutes — 방 이름은 chat_presence 와 같음). 표가 없으면(SQL 전) 아무도 없음
async function mutedNow(admin: SupabaseClient, who: { userId: string; room: string }[]) {
  const rooms = Array.from(new Set(who.map(w => w.room)));
  const { data, error } = await admin.from('chat_mutes').select('user_id, room').in('user_id', who.map(w => w.userId)).in('room', rooms);
  if (error || !data) return new Set<string>();
  const wanted = new Set(who.map(w => `${w.userId}|${w.room}`));
  return new Set(data.filter(r => wanted.has(`${r.user_id}|${r.room}`)).map(r => r.user_id as string));
}

// 테스터 출석(lib/tester-attendance): 한국 날짜로 오늘·어제 Play 테스트 앱으로 들어왔는지 — 관리자 화면과 같은 기준
// (tester_signups.play_opened_at + app_sessions.app_kind='play', app-sessions-kind.sql 전이면 play_opened_at 만)
async function testerPlayDays(admin: SupabaseClient, rows: { user_id: unknown; play_opened_at?: unknown }[]) {
  const kst = (ms: number) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
  const today = kst(Date.now()), yesterday = kst(Date.now() - 86400e3);
  const days = new Map<string, Set<string>>();
  const add = (u: string, iso: string) => { if (!days.has(u)) days.set(u, new Set()); days.get(u)!.add(kst(Date.parse(iso))); };
  rows.forEach(r => { if (r.play_opened_at) add(r.user_id as string, r.play_opened_at as string); });
  const ids = rows.map(r => r.user_id as string);
  if (ids.length) {
    const since = new Date(Date.parse(yesterday + 'T00:00:00+09:00')).toISOString();
    const { data, error } = await admin.from('app_sessions').select('user_id, started_at, last_seen_at').in('user_id', ids).eq('app_kind', 'play').gte('last_seen_at', since).limit(5000);
    if (!error) (data || []).forEach(x => { add(x.user_id as string, x.started_at as string); if (x.last_seen_at) add(x.user_id as string, x.last_seen_at as string); });
  }
  return { today, yesterday, has: (u: string, d: string) => !!days.get(u)?.has(d) };
}

export async function POST(request: Request) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const vapidPublicKey = VAPID_PUBLIC_KEY;
  const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
  if (!supabaseUrl || !serviceRoleKey || !vapidPublicKey || !vapidPrivateKey) {
    return Response.json({ skipped: 'push is not configured' });
  }

  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return Response.json({ error: 'unauthorized' }, { status: 401 });

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return Response.json({ error: 'unauthorized' }, { status: 401 });

  const { type, id } = ((await request.json().catch(() => ({}))) ?? {}) as NotifyBody;
  if (!id || !type || !['badge', 'sticker_gift', 'music_gift', 'group_message', 'test', 'lounge_call', 'lounge_mention', 'letter_gift', 'letter_reply', 'comment', 'post', 'story', 'anon_reply', 'letter', 'message', 'follow', 'feedback', 'feedback_reply', 'report', 'report_reply', 'tester_added', 'tester_remind', 'tester_restart', 'tester_attend', 'tester_attend_good', 'tester_switch'].includes(type)) {
    return Response.json({ error: 'bad request' }, { status: 400 });
  }

  let recipientId: string | null = null;
  let payload: Payload | null = null;
  let readersOf: (() => Promise<Set<string>>) | null = null; // 1:1·단체방 메시지: 이미 읽은(= 그 대화방을 보고 있는) 받는 사람
  let messageAt = 0;
  // 대화방 알림: 받는 교우가 지금 그 방을 보고 있으면(supabase/chat-presence.sql, 20초 안) 어느 기기로도 보내지 않는다
  let presenceRoom: ((recipientId: string) => string) | null = null;
  // 댓글 답글: 글쓴이 외에 답글 받은 사람에게도 따로 보낸다
  // 댓글·글은 여러 사람에게(글쓴이, 답글 받은 사람, @태그된 사람) 보낼 수 있다
  const list: { recipientId: string; payload: Payload }[] = [];
  let postAudience: Set<string> | null = null; // 댓글 알림: 글 공개 범위로 알림을 받을 수 있는 교우 (null = 누구나)
  // 글·댓글에서 @태그된 회원 (이미 알림 받는 사람·본인 제외)
  const mentionedIds = async (text: string | null | undefined, skip: Set<string>) => {
    const handles = extractMentions(text);
    if (handles.length === 0) return [];
    const { data } = await admin.from('profiles').select('id').in('handle', handles.slice(0, 20));
    return (data || []).map(p => p.id as string).filter(pid => !skip.has(pid));
  };

  if (type === 'badge') {
    // 관리자가 교우 뱃지를 달아 줌 → 받은 교우에게 (관리자만, lib/badges.ts)
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: row } = await admin.from('member_badges').select('user_id, badge_key, note, created_at').eq('id', id).maybeSingle();
    if (!row) return Response.json({ error: 'not found' }, { status: 404 });
    if (Date.now() - new Date(row.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const def = badgeOf(row.badge_key as string);
    if (!def) return Response.json({ error: 'not found' }, { status: 404 });
    list.push({ recipientId: row.user_id as string, payload: {
      title: `🏅 '${def.label}' 뱃지를 받았어요`,
      body: row.note ? `${def.desc} · “${row.note}”` : `${def.desc} — 내 공간에서 확인해 보세요`,
      url: `/?profile=${row.user_id}`, tag: `badge-${row.user_id}`,
    } });
  } else if (type === 'sticker_gift') {
    // 관리자가 전용 이모티콘을 선물 → 받은 교우에게 (관리자만 보낼 수 있음)
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: grant } = await admin.from('sticker_grants').select('user_id, pack_id, created_at').eq('id', id).maybeSingle();
    if (!grant) return Response.json({ error: 'not found' }, { status: 404 });
    if (Date.now() - new Date(grant.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    if (!STICKER_PACKS.some(p => p.id === grant.pack_id)) return Response.json({ error: 'not found' }, { status: 404 });
    list.push({ recipientId: grant.user_id as string, payload: giftPayload(`sticker:${grant.pack_id}`) });
  } else if (type === 'music_gift') {
    // 관리자가 보관 음악(노래)을 선물 → 받은 교우에게 (관리자만 보낼 수 있음, 선물 상자로 열림)
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: grant } = await admin.from('music_grants').select('user_id, track_id, created_at').eq('id', id).maybeSingle();
    if (!grant) return Response.json({ error: 'not found' }, { status: 404 });
    if (Date.now() - new Date(grant.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    list.push({ recipientId: grant.user_id as string, payload: giftPayload(`music:${grant.track_id}`) });
  } else if (type === 'group_message') {
    // 단체 채팅방 새 메시지 → 그 방의 다른 교우들에게 (보낸 교우를 차단한 교우는 빼고, 방에 없는 관리자에게는 가지 않음)
    const { data: msg } = await admin.from('group_chat_messages').select('id, chat_id, user_id, content, kind, created_at').eq('id', id).maybeSingle();
    if (!msg || msg.user_id !== user.id || msg.kind !== 'text') return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(msg.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const [{ data: chat }, { data: members }, { data: sender }, { data: blockers }] = await Promise.all([
      admin.from('group_chats').select('name').eq('id', msg.chat_id).maybeSingle(),
      admin.from('group_chat_members').select('user_id').eq('chat_id', msg.chat_id),
      admin.from('profiles').select('baptismal_name').eq('id', user.id).maybeSingle(),
      admin.from('blocks').select('blocker_id').eq('blocked_id', user.id),
    ]);
    const blockedBy = new Set((blockers || []).map(b => b.blocker_id as string));
    (members || []).filter(m => m.user_id !== user.id && !blockedBy.has(m.user_id)).forEach(m => list.push({
      recipientId: m.user_id,
      payload: { title: `👥 ${chat?.name || '단체 채팅방'}`, body: truncate(`${sender?.baptismal_name || '교우'}: ${chatPreview(msg.content)}`), url: `/?group=${msg.chat_id}`, tag: `group-${msg.chat_id}` },
    }));
    messageAt = new Date(msg.created_at).getTime();
    presenceRoom = () => `group:${msg.chat_id}`;
    readersOf = async () => {
      const { data } = await admin.from('group_chat_members').select('user_id, last_read_at').eq('chat_id', msg.chat_id);
      return new Set((data || []).filter(m => m.last_read_at && new Date(m.last_read_at).getTime() >= messageAt).map(m => m.user_id as string));
    };
    if (list.length === 0) return Response.json({ sent: 0 });
  } else if (type === 'tester_added') {
    // 관리자가 테스터 신청자를 구글 플레이 테스터 목록에 등록함 → 신청한 분께 참여 방법 안내
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: signup } = await admin.from('tester_signups').select('user_id, status').eq('user_id', id).maybeSingle();
    if (!signup || signup.status !== 'added') return Response.json({ skipped: 'not added' });
    list.push({ recipientId: signup.user_id, payload: { title: '🎉 안드로이드 테스터 등록이 끝났어요', body: '눌러서 테스트 앱 설치 방법을 확인해 주세요 🙏', url: '/?tester=1', tag: 'tester-added' } });
  } else if (type === 'tester_remind') {
    // 관리자: 구글에 등록했는데('등록함') 아직 Play 테스트 앱을 한 번도 열지 않은(설치 확인 전) 테스터에게만 설치 안내 (id = 'all' 또는 한 사람)
    // 설치 확인은 tester-installs.sql 의 play_first_at — 그 칸이 없으면 누가 설치했는지 몰라 보내지 않는다
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    let query = admin.from('tester_signups').select('user_id').eq('status', 'added').is('play_first_at', null);
    if (id !== 'all') query = query.eq('user_id', id);
    const { data: rows, error } = await query;
    if (error) return Response.json({ error: 'install tracking not set up' }, { status: 409 });
    (rows || []).forEach(r => list.push({ recipientId: r.user_id as string, payload: {
      title: '📱 가톨릭그램 앱 설치를 기다리고 있어요',
      body: '테스터 교우님, 아직 Play 스토어 앱 설치가 확인되지 않았어요. 눌러서 설치 방법을 확인해 주세요 🙏',
      url: '/?tester=1', tag: 'tester-added',
    } }));
    if (list.length === 0) return Response.json({ sent: 0, targets: 0, missed: [] });
  } else if (type === 'tester_restart') {
    // 관리자: 비공개 테스트 다시 14일 — 구글 '등록함' 테스터 모두에게 '앱을 열어 안내를 확인해 주세요' (자세한 말은 앱이 어느 앱으로 열었는지에 따라 다르게 보여 줌: components/TesterRestartNotice)
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: rows } = await admin.from('tester_signups').select('user_id').eq('status', 'added');
    (rows || []).forEach(r => list.push({ recipientId: r.user_id as string, payload: {
      title: '📱 가톨릭그램 테스트가 14일 더 이어져요',
      body: '테스터 교우님, 앱을 열어 안내를 꼭 확인해 주세요 🙏',
      url: '/', tag: 'tester-restart',
    } }));
    if (list.length === 0) return Response.json({ sent: 0, targets: 0, missed: [] });
  } else if (type === 'tester_attend') {
    // 관리자: 출석 도장(lib/tester-attendance) — 구글 '등록함' 테스터 중 오늘(한국 날짜) 아직 Play 테스트 앱을 열지 않은 분께 (id = 'all' 또는 한 사람)
    // 오늘 열었는지는 tester-installs.sql 의 play_opened_at — 칸이 없으면 보내지 않음
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    let query = admin.from('tester_signups').select('user_id, play_opened_at').eq('status', 'added');
    if (id !== 'all') query = query.eq('user_id', id);
    const { data: rows, error } = await query;
    if (error) return Response.json({ error: 'install tracking not set up' }, { status: 409 });
    // 오늘 출석 도장을 이미 찍은 분(오늘 Play 앱으로 들어옴)은 빼고 (운영자 2026-11-15 '오늘 출석체크하지 않은 사람에게만')
    const pd = await testerPlayDays(admin, rows || []);
    (rows || []).filter(r => !pd.has(r.user_id as string, pd.today)).forEach(r => list.push({ recipientId: r.user_id as string, payload: {
      title: '📅 오늘 출석 도장 찍으러 오세요',
      body: '테스터 교우님, Play 테스트 앱을 열면 오늘 도장이 쾅! 찍혀요 🙏',
      url: '/', tag: 'tester-attend',
    } }));
    if (list.length === 0) return Response.json({ sent: 0, targets: 0, missed: [] });
  } else if (type === 'tester_attend_good') {
    // 관리자: '출석 잘 하는 분'(어제 Play 테스트 앱을 연 분) 중 오늘 아직 안 연 분께 '오늘도 출석해 주세요' (운영자 2026-11-15, id = 'all')
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: rows, error } = await admin.from('tester_signups').select('user_id, play_opened_at').eq('status', 'added');
    if (error) return Response.json({ error: 'install tracking not set up' }, { status: 409 });
    // 어제는 왔고(출석 잘 하는 분) 오늘은 아직 출석 도장이 없는 분만
    const pd = await testerPlayDays(admin, rows || []);
    (rows || []).filter(r => pd.has(r.user_id as string, pd.yesterday) && !pd.has(r.user_id as string, pd.today)).forEach(r => list.push({ recipientId: r.user_id as string, payload: {
      title: '📅 오늘도 출석 도장 찍으러 오세요',
      body: '어제도 와 주셔서 감사해요! 오늘도 Play 테스트 앱을 열면 도장이 쾅! 찍혀요 🙏',
      url: '/', tag: 'tester-attend',
    } }));
    if (list.length === 0) return Response.json({ sent: 0, targets: 0, missed: [] });
  } else if (type === 'tester_switch') {
    // 관리자: Play 테스트 앱은 깔았는데 예전 아이콘·인터넷 창으로만 들어오는 테스터에게 'Play 테스트 앱으로 들어와 주세요' (id = 'all')
    // 고르는 법: 구글 '등록함' + 설치 확인(play_first_at) + 오늘(한국 날짜) Play 앱을 안 엶 + 마지막 접속(app_sessions)이 Play 앱을 마지막으로 연 때보다 2시간 넘게 뒤
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: rows, error } = await admin.from('tester_signups').select('user_id, play_first_at, play_opened_at').eq('status', 'added').not('play_first_at', 'is', null);
    if (error) return Response.json({ error: 'install tracking not set up' }, { status: 409 });
    const kst = (ms: number) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
    const today = kst(Date.now());
    const cand = (rows || []).filter(r => !r.play_opened_at || kst(Date.parse(r.play_opened_at as string)) !== today);
    const lastSeen = new Map<string, number>();
    if (cand.length) {
      const { data: sess } = await admin.from('app_sessions').select('user_id, last_seen_at, started_at')
        .in('user_id', cand.map(r => r.user_id as string)).gte('last_seen_at', new Date(Date.now() - 14 * 86400e3).toISOString()).limit(5000);
      (sess || []).forEach(x => { const t = Date.parse((x.last_seen_at || x.started_at) as string); const u = x.user_id as string; if (!lastSeen.has(u) || t > lastSeen.get(u)!) lastSeen.set(u, t); });
    }
    cand.filter(r => { const seen = lastSeen.get(r.user_id as string); const play = r.play_opened_at ? Date.parse(r.play_opened_at as string) : 0; return seen && seen > play + 2 * 3600e3; })
      .forEach(r => list.push({ recipientId: r.user_id as string, payload: {
        title: '📱 Play 테스트 앱으로 들어와 주세요',
        body: '예전 아이콘이나 인터넷 창으로 들어오시면 테스트 출석이 되지 않아요. 눌러서 Play 테스트 앱으로 여는 법을 확인해 주세요 🙏',
        url: '/', tag: 'tester-switch',
      } }));
    if (list.length === 0) return Response.json({ sent: 0, targets: 0, missed: [] });
  } else if (type === 'letter_gift') {
    // 관리자가 사연을 선물 대상으로 뽑음 → 보낸 분께
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: letter } = await admin.from('letters').select('id, user_id, gift').eq('id', id).maybeSingle();
    if (!letter || !letter.gift) return Response.json({ skipped: 'not a gift' });
    list.push({ recipientId: letter.user_id, payload: giftPayload(`letter:${letter.id}`) });
  } else if (type === 'letter_reply') {
    // 관리자가 사연함에서 답장 → 보낸 분께 ('보낸 사연'에서 봄)
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: letter } = await admin.from('letters').select('id, user_id, reply, replied_at').eq('id', id).maybeSingle();
    if (!letter || !letter.reply || !letter.replied_at) return Response.json({ error: 'bad request' }, { status: 400 });
    if (Date.now() - new Date(letter.replied_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    list.push({ recipientId: letter.user_id, payload: { title: '💌 운영자가 사연에 답장했어요', body: truncate(letter.reply), url: '/?letters=1', tag: `letter-reply-${letter.id}` } });
  } else if (type === 'lounge_call') {
    // 사랑방에서 '@관리자'로 부름 → 관리자에게만 (사랑방의 다른 대화는 알림 없음)
    const { data: msg } = await admin.from('lounge_messages').select('id, user_id, content, created_at').eq('id', id).maybeSingle();
    if (!msg || msg.user_id !== user.id || !String(msg.content).includes('@관리자')) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(msg.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    // 자정부터 아침 8시(한국 시간)까지는 관리자를 부르지 않는다 (앱에서도 막음)
    if (new Date(Date.now() + 9 * 3600e3).getUTCHours() < 8) return Response.json({ skipped: 'quiet hours' });
    // 같은 교우는 5분에 한 번만 (여러 번 불러도 알림이 쏟아지지 않게)
    const { count } = await admin.from('lounge_messages').select('id', { count: 'exact', head: true })
      .eq('user_id', user.id).neq('id', msg.id).like('content', '%@관리자%')
      .gt('created_at', new Date(Date.now() - 5 * 60 * 1000).toISOString());
    if ((count || 0) > 0) return Response.json({ skipped: 'called recently' });
    const { data: adminProfile } = await admin.from('profiles').select('id').in('email', ADMIN_EMAILS).limit(1).maybeSingle();
    if (!adminProfile || adminProfile.id === user.id) return Response.json({ skipped: 'admin not found' });
    const { data: caller } = await admin.from('profiles').select('baptismal_name').eq('id', user.id).maybeSingle();
    presenceRoom = () => 'lounge';
    list.push({ recipientId: adminProfile.id, payload: { title: '🙋 사랑방에서 관리자를 불렀어요', body: `${caller?.baptismal_name || '교우'}님: ${truncate(chatPreview(String(msg.content)).replace(/@관리자\s*/g, '').trim() || '관리자님!')}`, url: `/?lounge=${msg.id}`, tag: `lounge-call-${msg.id}` } });
  } else if (type === 'lounge_mention') {
    // 사랑방에서 '@아이디'로 부름 → 부른 교우에게만 (누르면 사랑방 그 대화로)
    const { data: msg } = await admin.from('lounge_messages').select('id, user_id, content, created_at').eq('id', id).maybeSingle();
    if (!msg || msg.user_id !== user.id) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(msg.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const handles = extractMentions(String(msg.content)).filter(h => h !== '관리자').slice(0, 5); // 한 번에 다섯 분까지
    if (handles.length === 0) return Response.json({ skipped: 'no mention' });
    // 1분에 세 번까지만 (여러 번 불러 알림이 쏟아지지 않게)
    const { count } = await admin.from('lounge_messages').select('id', { count: 'exact', head: true })
      .eq('user_id', user.id).neq('id', msg.id).like('content', '%@%')
      .gt('created_at', new Date(Date.now() - 60 * 1000).toISOString());
    if ((count || 0) >= 3) return Response.json({ skipped: 'too many' });
    const { data: people } = await admin.from('profiles').select('id').in('handle', handles);
    let ids = (people || []).map(p => p.id as string).filter(pid => pid !== user.id);
    if (ids.length === 0) return Response.json({ skipped: 'nobody' });
    // 서로 차단한 사이는 보내지 않는다
    const [{ data: b1 }, { data: b2 }] = await Promise.all([
      admin.from('blocks').select('blocker_id').in('blocker_id', ids).eq('blocked_id', user.id),
      admin.from('blocks').select('blocked_id').eq('blocker_id', user.id).in('blocked_id', ids),
    ]);
    const blocked = new Set([...(b1 || []).map(b => b.blocker_id as string), ...(b2 || []).map(b => b.blocked_id as string)]);
    ids = ids.filter(pid => !blocked.has(pid));
    const { data: caller } = await admin.from('profiles').select('baptismal_name').eq('id', user.id).maybeSingle();
    presenceRoom = () => 'lounge';
    ids.forEach(pid => list.push({ recipientId: pid, payload: { title: '💬 사랑방에서 회원님을 불렀어요', body: `${caller?.baptismal_name || '교우'}님: ${truncate(chatPreview(String(msg.content)))}`, url: `/?lounge=${msg.id}`, tag: `lounge-mention-${msg.id}` } }));
    if (list.length === 0) return Response.json({ skipped: 'nobody' });
  } else if (type === 'test') {
    // 알림 확인용 (관리자만): 나에게만, 10초 뒤 (그사이 앱을 홈 화면으로 내려 두면 휴대폰 알림으로 온다)
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    // 댓글 알림처럼 그 글의 가장 최근 댓글로 가는지 확인한다. 그 글에 댓글이 없으면 최근 댓글이 달린 다른 공개 글로.
    const { data: post } = await admin.from('posts').select('id').eq('id', id).maybeSingle();
    if (!post) return Response.json({ error: 'not found' }, { status: 404 });
    let target: { postId: string; commentId: string | null } = { postId: post.id, commentId: null };
    const { data: own } = await admin.from('comments').select('id').eq('post_id', post.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (own) target.commentId = own.id;
    else {
      const { data: recent } = await admin.from('comments').select('id, post_id').order('created_at', { ascending: false }).limit(20);
      const ids = Array.from(new Set((recent || []).map(c => c.post_id as string)));
      const { data: open } = ids.length ? await admin.from('posts').select('id, visibility, is_story').in('id', ids) : { data: [] };
      const ok = new Set((open || []).filter(p => (p.visibility ?? 'public') === 'public' && !p.is_story).map(p => p.id as string));
      const c = (recent || []).find(x => ok.has(x.post_id as string));
      if (c) target = { postId: c.post_id as string, commentId: c.id as string };
    }
    await new Promise(r => setTimeout(r, 10 * 1000));
    list.push({ recipientId: user.id, payload: {
      title: '🔔 테스트 알림',
      body: target.commentId ? '눌러서 그 글의 최근 댓글로 바로 가는지 확인해 보세요' : '눌러서 이 글이 열리는지 확인해 보세요',
      url: target.commentId ? `/?post=${target.postId}&comment=${target.commentId}` : `/?post=${target.postId}`,
      tag: `test-${Date.now()}`,
    } });
  } else if (type === 'comment') {
    const { data: comment } = await admin.from('comments').select('*').eq('id', id).single();
    if (!comment || comment.user_id !== user.id) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(comment.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const { data: post } = await admin.from('posts').select('user_id').eq('id', comment.post_id).single();
    let replyTo = comment.reply_to_user_id as string | null | undefined;
    // 답글 대상은 앱이 적어 보내므로 그 글의 글쓴이나 그 글에 댓글을 단 교우일 때만 믿는다 (아무에게나 알림을 보내지 못하게, 2026-11-28 점검)
    if (replyTo && replyTo !== post?.user_id) {
      const { data: hasComment } = await admin.from('comments').select('id').eq('post_id', comment.post_id).eq('user_id', replyTo).limit(1).maybeSingle();
      if (!hasComment) replyTo = null;
    }
    // 공개 범위: 나만 보기 글은 글쓴이만, 팔로워만 글은 글쓴이·그 팔로워만 알림을 받는다 (댓글 내용이 글을 못 보는 교우에게 새지 않게)
    const { data: visRow2, error: visErr2 } = await admin.from('posts').select('visibility').eq('id', comment.post_id).maybeSingle();
    const cvis = visErr2 ? 'public' : ((visRow2 as { visibility?: string } | null)?.visibility || 'public');
    if (cvis !== 'public' && post) {
      const owner = post.user_id as string;
      let allowed = new Set<string>([owner]);
      if (cvis === 'followers') {
        const { data: fl } = await admin.from('follows').select('follower_id').eq('following_id', owner).eq('status', 'accepted').limit(5000);
        allowed = new Set([owner, ...(fl || []).map(x => x.follower_id as string)]);
      }
      postAudience = allowed;
    }
    const body = `${comment.author_name}님: ${truncate(postPlainText(comment.content))}`;
    const url = `/?post=${comment.post_id}&comment=${comment.id}`; // 그 글의 댓글 창을 열고 이 댓글로
    const notified = new Set<string>([user.id]);
    // 댓글·답글 알림은 글이 달라도 휴대폰에서 '💬 새 댓글 N개' 하나로 합침 (누르면 가장 최근 댓글의 글로)
    const group = { title: '💬 새 댓글' };
    // 내 글에 댓글이 달리면 글쓴이에게 알림 (운영자 2026-11-19 다시 켬 — 11-16 에 답글·태그만으로 줄였던 것)
    if (post && !notified.has(post.user_id)) {
      list.push({ recipientId: post.user_id, payload: { title: replyTo === post.user_id ? '↩ 새 답글' : '💬 새 댓글', body, url, tag: 'post-comments', group } });
      notified.add(post.user_id);
    }
    if (replyTo && !notified.has(replyTo)) {
      list.push({ recipientId: replyTo, payload: { title: '↩ 새 답글', body, url, tag: 'post-comments', group } });
      notified.add(replyTo);
    }
    for (const pid of await mentionedIds(comment.content, notified)) {
      list.push({ recipientId: pid, payload: { title: '🏷️ 댓글에서 회원님을 언급했어요', body, url, tag: `mention-${comment.id}` } });
    }
    if (list.length === 0) return Response.json({ skipped: 'nobody to notify' });
  } else if (type === 'post') {
    // 새 글에서 @태그된 사람에게
    const { data: post } = await admin.from('posts').select('id, user_id, author_name, content, created_at').eq('id', id).single();
    if (!post || post.user_id !== user.id) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(post.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    // 공개 범위(post-visibility.sql): 나만 보기 글은 태그 알림을 보내지 않고(글 내용이 알림으로 새지 않게), 팔로워만 글은 나를 팔로우하는 교우에게만
    const { data: visRow, error: visErr } = await admin.from('posts').select('visibility').eq('id', id).maybeSingle();
    const vis = visErr ? 'public' : ((visRow as { visibility?: string } | null)?.visibility || 'public');
    if (vis === 'private') return Response.json({ skipped: 'private post' });
    let targets = await postMentionTargets(admin, post); // 외부 자동 게시(/api/autopost)와 같은 알림
    if (vis === 'followers' && targets.length) {
      const { data: fl } = await admin.from('follows').select('follower_id').eq('following_id', user.id).eq('status', 'accepted').in('follower_id', targets.map(t => t.recipientId));
      const ok = new Set((fl || []).map(f => f.follower_id as string));
      targets = targets.filter(t => ok.has(t.recipientId));
    }
    list.push(...targets);
    if (list.length === 0) return Response.json({ skipped: 'no mentions' });
  } else if (type === 'story') {
    // 새 스토리 → 나를 팔로우하는 교우들에게
    const { data: story } = await admin.from('posts').select('id, user_id, author_name, is_story, created_at').eq('id', id).single();
    if (!story || story.user_id !== user.id || !story.is_story) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(story.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const { data: me } = await admin.from('profiles').select('baptismal_name').eq('id', user.id).single();
    const { data: followers } = await admin.from('follows').select('follower_id').eq('following_id', user.id).eq('status', 'accepted').limit(1000);
    const name = me?.baptismal_name || story.author_name || '교우';
    for (const f of followers || []) {
      if (f.follower_id === user.id) continue;
      list.push({ recipientId: f.follower_id, payload: { title: '📸 새 스토리', body: `${name}님이 새 스토리를 올렸어요`, url: `/?story=${user.id}`, tag: `story-${user.id}` } });
    }
    if (list.length === 0) return Response.json({ skipped: 'no followers' });
  } else if (type === 'anon_reply') {
    // 고민글 답글 → 글쓴이에게 (글쓴이가 답하면 그 글에 답글을 단 교우들에게). 누가 썼는지는 알리지 않음
    const { data: reply } = await admin.from('anon_replies').select('id, post_id, user_id, content, created_at').eq('id', id).single();
    if (!reply || reply.user_id !== user.id) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(reply.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const { data: anonPost } = await admin.from('anon_posts').select('id, user_id').eq('id', reply.post_id).single();
    if (!anonPost) return Response.json({ skipped: 'post gone' });
    const url = `/?anon=${anonPost.id}&reply=${reply.id}`; // 그 답글로
    const body = truncate(reply.content || '');
    if (anonPost.user_id !== user.id) {
      list.push({ recipientId: anonPost.user_id, payload: { title: '🕊 내 고민글에 답글이 달렸어요', body, url, tag: `anon-${anonPost.id}` } });
    } else {
      const { data: others } = await admin.from('anon_replies').select('user_id').eq('post_id', anonPost.id).neq('user_id', user.id).limit(200);
      for (const uid of Array.from(new Set((others || []).map(o => o.user_id)))) {
        list.push({ recipientId: uid, payload: { title: '🕊 고민글 작성자가 답글을 남겼어요', body, url, tag: `anon-${anonPost.id}` } });
      }
    }
    if (list.length === 0) return Response.json({ skipped: 'nobody to notify' });
  } else if (type === 'letter') {
    // 새 사연 → 관리자에게
    const { data: letter } = await admin.from('letters').select('id, user_id, author_name, name_display, content, created_at').eq('id', id).single();
    if (!letter || letter.user_id !== user.id) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(letter.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const { data: adminProfile } = await admin.from('profiles').select('id').in('email', ADMIN_EMAILS).limit(1).maybeSingle();
    if (!adminProfile) return Response.json({ skipped: 'admin not found' });
    recipientId = adminProfile.id;
    payload = {
      title: `💌 새 사연 (${letter.name_display === 'name' ? `${letter.author_name || '교우'}님` : '익명'})`,
      body: truncate(letter.content || ''),
      url: '/?letters=1',
      tag: `letter-${letter.id}`,
    };
  } else if (type === 'feedback') {
    // 새 건의 → 관리자에게
    const { data: fb } = await admin.from('feedback').select('id, user_id, author_name, content, created_at').eq('id', id).single();
    if (!fb || fb.user_id !== user.id) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(fb.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const { data: adminProfile } = await admin.from('profiles').select('id').in('email', ADMIN_EMAILS).limit(1).maybeSingle();
    if (!adminProfile) return Response.json({ skipped: 'admin not found' });
    recipientId = adminProfile.id;
    payload = {
      title: '📮 새 건의사항',
      body: `${fb.author_name || '교우'}님: ${truncate(fb.content || '')}`,
      url: '/?feedback=1',
      tag: `feedback-${fb.id}`,
    };
  } else if (type === 'feedback_reply') {
    // 관리자 답변 → 건의한 사람에게
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: fb } = await admin.from('feedback').select('id, user_id, admin_reply, replied_at').eq('id', id).single();
    if (!fb || !fb.admin_reply || !fb.replied_at) return Response.json({ error: 'bad request' }, { status: 400 });
    if (Date.now() - new Date(fb.replied_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    recipientId = fb.user_id;
    payload = {
      title: '📮 운영자 답변이 도착했어요',
      body: truncate(fb.admin_reply),
      url: '/?feedback=1',
      tag: `feedback-${fb.id}`,
    };
  } else if (type === 'report') {
    // 새 신고 → 관리자에게 바로
    const { data: rp } = await admin.from('reports').select('id, reporter_id, target_type, target_preview, reason, created_at').eq('id', id).single();
    if (!rp || rp.reporter_id !== user.id) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(rp.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const { data: adminProfile } = await admin.from('profiles').select('id').in('email', ADMIN_EMAILS).limit(1).maybeSingle();
    if (!adminProfile) return Response.json({ skipped: 'admin not found' });
    const what: Record<string, string> = { post: '게시글', comment: '댓글', anon_post: '고민글', anon_reply: '고민 답글', user: '사용자', message: '메시지', lounge: '사랑방 대화' };
    recipientId = adminProfile.id;
    payload = {
      title: `🚨 새 신고 (${what[rp.target_type] || rp.target_type})`,
      body: truncate(rp.target_preview || '신고 내용을 확인해 주세요'),
      url: '/?reports=1',
      tag: `report-${rp.id}`,
    };
  } else if (type === 'report_reply') {
    // 관리자 처리 답변 → 신고한 사람에게
    if (!user.email || !ADMIN_EMAILS.includes(user.email)) return Response.json({ error: 'forbidden' }, { status: 403 });
    const { data: rp } = await admin.from('reports').select('id, reporter_id, admin_reply, replied_at').eq('id', id).single();
    if (!rp || !rp.admin_reply || !rp.replied_at) return Response.json({ error: 'bad request' }, { status: 400 });
    if (Date.now() - new Date(rp.replied_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    recipientId = rp.reporter_id;
    payload = {
      title: '🚨 신고 처리 결과를 알려드려요',
      body: truncate(rp.admin_reply),
      url: '/?reports=1',
      tag: `report-${rp.id}`,
    };
  } else if (type === 'follow') {
    const { data: follow } = await admin.from('follows').select('*').eq('id', id).single();
    if (!follow || follow.follower_id !== user.id) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (follow.created_at && Date.now() - new Date(follow.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const { data: follower } = await admin.from('profiles').select('baptismal_name').eq('id', user.id).single();
    recipientId = follow.following_id;
    payload = {
      title: '👤 새 팔로워',
      body: `${follower?.baptismal_name || '교우'}님이 회원님을 팔로우하기 시작했어요`,
      url: `/?profile=${user.id}`, // 팔로우한 교우의 공간으로
      tag: `follow-${user.id}`,
    };
  } else {
    const { data: message } = await admin.from('messages')
      .select('id, sender_id, receiver_id, content, created_at').eq('id', id).single();
    if (!message || message.sender_id !== user.id) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (Date.now() - new Date(message.created_at).getTime() > MAX_AGE_MS) return Response.json({ skipped: 'too old' });
    const { data: sender } = await admin.from('profiles').select('baptismal_name').eq('id', user.id).single();
    recipientId = message.receiver_id;
    messageAt = new Date(message.created_at).getTime();
    presenceRoom = () => `dm:${user.id}`; // 받는 교우가 보낸 교우와의 대화방을 보고 있는지
    readersOf = async () => {
      const { data } = await admin.from('messages').select('read_at').eq('id', message.id).maybeSingle();
      return new Set(data?.read_at ? [message.receiver_id as string] : []);
    };
    payload = {
      title: `✉️ ${sender?.baptismal_name || '교우'}님의 메시지`,
      body: truncate(chatPreview(message.content)),
      url: `/?chat=${user.id}`,
      tag: `chat-${user.id}`,
    };
  }

  // 차단: 서로 차단한 교우에게는 보내지 않고, 글 공개 범위로 받을 수 있는 교우만 (댓글) — 2026-11-28 점검
  if (postAudience) { const aud = postAudience; for (let k = list.length - 1; k >= 0; k--) if (!aud.has(list[k].recipientId)) list.splice(k, 1); }
  if (postAudience && list.length === 0) return Response.json({ skipped: 'not visible' });
  if (['comment', 'post', 'story', 'anon_reply', 'follow'].includes(type) && list.length > 0) {
    const ids = Array.from(new Set(list.map(t => t.recipientId)));
    const [{ data: b1 }, { data: b2 }] = await Promise.all([
      admin.from('blocks').select('blocker_id').in('blocker_id', ids).eq('blocked_id', user.id),
      admin.from('blocks').select('blocked_id').eq('blocker_id', user.id).in('blocked_id', ids),
    ]);
    const blocked = new Set([...(b1 || []).map(r => r.blocker_id as string), ...(b2 || []).map(r => r.blocked_id as string)]);
    for (let k = list.length - 1; k >= 0; k--) if (blocked.has(list[k].recipientId)) list.splice(k, 1);
    if (list.length === 0) return Response.json({ skipped: 'blocked' });
  }
  // (글쓴이 확인을 마친 뒤에) 같은 글·메시지로 알림을 여러 번 보내지 못하게 (같은 요청을 되풀이해 교우들 휴대폰을 계속 울리는 것 막기, 2026-11-28 점검)
  // supabase/push-sends.sql 의 표에 (종류, id) 를 먼저 적고, 이미 있으면 보내지 않음. 표가 없으면(SQL 전) 예전처럼 보냄
  if (['comment', 'post', 'story', 'anon_reply', 'message', 'group_message', 'lounge_mention', 'letter', 'feedback', 'report'].includes(type)) {
    const { error: claimErr } = await admin.from('push_sends').insert({ kind: type, ref_id: String(id).slice(0, 100) });
    if (claimErr && claimErr.code === '23505') return Response.json({ skipped: 'already sent' });
  }
  let targets = list.length > 0 ? list : [{ recipientId: recipientId!, payload: payload! }];
  if (presenceRoom) {
    const roomOf = presenceRoom;
    const viewing = await viewingNow(admin, targets.map(t => ({ userId: t.recipientId, room: roomOf(t.recipientId) })));
    targets = targets.filter(t => !viewing.has(t.recipientId));
    if (targets.length === 0) return Response.json({ sent: 0, skipped: 'viewing' });
  }
  // 1:1·단체방: 그 채팅방 알림을 끈 교우에게는 보내지 않는다 (사랑방 부르기는 그대로)
  if (presenceRoom && (type === 'message' || type === 'group_message')) {
    const roomOf = presenceRoom;
    const muted = await mutedNow(admin, targets.map(t => ({ userId: t.recipientId, room: roomOf(t.recipientId) })));
    targets = targets.filter(t => !muted.has(t.recipientId));
    if (targets.length === 0) return Response.json({ sent: 0, skipped: 'muted' });
  }
  // 알림마다 주소에 고유 표시(n)를 붙인다 → 앱이 같은 알림 주소로 두 번 열리지 않게 (휴대폰이 예전 주소로 앱을 다시 띄우는 경우)
  const nonce = Date.now().toString(36);
  targets.forEach(t => { t.payload = { ...t.payload, url: `${t.payload.url}${t.payload.url.includes('?') ? '&' : '?'}n=${nonce}` }; });
  const payloadByUser = new Map(targets.map(t => [t.recipientId, t.payload]));
  const { data: rows } = await admin.from('push_subscriptions')
    .select('*').in('user_id', targets.map(t => t.recipientId));
  const subscriptions = onePerDevice((rows || []) as (PushSub & { user_id: string })[]); // 같은 기기에는 한 번만
  // 설치 안내는 알림을 못 받은 테스터(알림을 끄거나 허락하지 않음)를 관리자 화면에 알려 준다 → 카카오톡 등으로 따로 연락
  const missedOf = (reached: Set<string>) => (type === 'tester_remind' || type === 'tester_restart' || type === 'tester_attend' || type === 'tester_attend_good' || type === 'tester_switch' ? { targets: targets.length, missed: targets.map(t => t.recipientId).filter(u => !reached.has(u)) } : {});
  if (subscriptions.length === 0) return Response.json({ sent: 0, ...missedOf(new Set()) });

  webpush.setVapidDetails('mailto:yunho-jo@casuwon.or.kr', vapidPublicKey, vapidPrivateKey);
  const send = (subs: typeof subscriptions) => Promise.allSettled(subs.map(sub =>
    webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payloadByUser.get(sub.user_id)), PUSH_OPTIONS)
  ));
  // 메시지면 애플 기기는 잠깐 기다렸다가 아직 안 읽은 사람에게만 (위 VIEW_WAIT_MS), 나머지는 바로
  const waitApple = readersOf ? subscriptions.filter(s => isApplePush(s.endpoint)) : [];
  let sentSubs = subscriptions.filter(s => !waitApple.includes(s));
  let results = await send(sentSubs);
  if (waitApple.length > 0 && readersOf) {
    const wait = Math.max(0, Math.min(VIEW_WAIT_MS, messageAt + VIEW_WAIT_MS - Date.now()));
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    const read = await readersOf().catch(() => new Set<string>());
    const later = waitApple.filter(s => !read.has(s.user_id));
    sentSubs = [...sentSubs, ...later];
    results = [...results, ...(await send(later))];
  }

  // 만료되었거나 해지된 구독은 정리
  const expired = sentSubs.filter((_, i) => {
    const r = results[i];
    const status = r.status === 'rejected' ? (r.reason as { statusCode?: number })?.statusCode : undefined;
    return status === 404 || status === 410;
  });
  if (expired.length > 0) await admin.from('push_subscriptions').delete().in('id', expired.map(s => s.id));

  return Response.json({
    sent: results.filter(r => r.status === 'fulfilled').length,
    ...missedOf(new Set(sentSubs.filter((_, i) => results[i].status === 'fulfilled').map(s => s.user_id))),
  });
}
