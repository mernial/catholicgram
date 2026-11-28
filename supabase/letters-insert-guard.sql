-- 사연 보낼 때 운영자만 쓰는 칸(선물 표시·운영자 답장)을 교우가 미리 채워 넣지 못하게 (2026-11-28 코드 점검)
-- 예전엔 선물(gift)만 막아서, 자기 사연에 가짜 '운영자 답장'을 넣으면 자기 휴대폰에 운영자 답장 창이 떴음 (다른 교우에겐 영향 없음)
-- Supabase 대시보드 → SQL Editor 에서 한 번 실행하세요. (여러 번 실행해도 안전)
create or replace function public.letters_before_insert()
returns trigger language plpgsql security definer set search_path = public as $b$
begin
  if auth.uid() is null then return new; end if;
  new := jsonb_populate_record(new, jsonb_build_object('status', 'new', 'gift', false, 'reply', null, 'replied_at', null, 'created_at', now()));
  new.user_id := auth.uid();
  new.author_name := coalesce((select baptismal_name from profiles where id = auth.uid()), new.author_name);
  return new;
end $b$;
drop trigger if exists letters_before_insert on public.letters;
create trigger letters_before_insert before insert on public.letters for each row execute function public.letters_before_insert();

select '✅ 준비됨' as "사연 칸 지키기";
