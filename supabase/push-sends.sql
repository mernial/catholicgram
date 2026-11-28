-- 알림 한 번만 보내기 (2026-11-28 코드 점검): 같은 글·댓글·메시지 id 로 /api/push/notify 를 되풀이해 불러
-- 교우들 휴대폰을 계속 울리는 것을 막는다. 서버(서비스 키)만 쓰는 표 — 앱(교우)은 읽고 쓸 수 없음.
-- Supabase 대시보드 → SQL Editor 에서 한 번 실행하세요. (여러 번 실행해도 안전)
create table if not exists public.push_sends (
  kind text not null,
  ref_id text not null,
  created_at timestamptz not null default now(),
  primary key (kind, ref_id)
);
alter table public.push_sends enable row level security;
-- 정책 없음 = 앱에서는 접근 불가 (서버의 서비스 키만)

-- 오래된 기록은 지워도 됨 (알림은 글을 쓴 뒤 2분 안에만 보냄) — 표가 커지지 않게 30일 지난 것 정리
delete from public.push_sends where created_at < now() - interval '30 days';

select '✅ 준비됨' as "알림 한 번만";
