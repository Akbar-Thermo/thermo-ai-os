-- Чат (декабрь 2026): своё сообщение можно изменить (текст, «удалено»), файлы и фото — в таблице chat_files.
-- 1) te_requests_guard: для te_chat UPDATE своего сообщения разрешён, «от кого» и автор остаются прежними.
do $mig$
declare d text; a text; b text;
begin
  d := pg_get_functiondef('public.te_requests_guard'::regproc);
  a := $x$    if tg_op = 'DELETE' then return old; end if;
    raise exception 'te_forbidden: сообщение нельзя изменить' using errcode = '42501';$x$;
  b := $x$    if tg_op = 'DELETE' then return old; end if;
    new.lines := coalesce(new.lines, '{}'::jsonb) || jsonb_build_object('from', old.lines ->> 'from', 'author', coalesce(old.lines ->> 'author', ''));
    return new;$x$;
  if position(a in d) = 0 then
    if position('''from'', old.lines ->> ''from''' in d) > 0 then return; end if; -- уже применено
    raise exception 'te_requests_guard: не найден блок te_chat';
  end if;
  execute replace(d, a, b);
end
$mig$;

-- 2) Файлы чата: фото (сжатые) и документы, base64. Читают все с сессией; удаляет только владелец (или руководитель).
create table if not exists public.chat_files (
  id uuid primary key default gen_random_uuid(),
  owner text,
  name text not null default '',
  type text not null default '',
  size integer not null default 0,
  data text not null,
  created_at timestamptz not null default now()
);
create or replace function public.te_chat_files_guard() returns trigger
language plpgsql security definer set search_path to 'public' as $f$
begin
  if not public.te_via_api() then return case when tg_op = 'DELETE' then old else new end; end if;
  if tg_op = 'INSERT' then
    new.owner := public.te_session_user()::text;
    if length(new.data) > 15000000 then raise exception 'te_forbidden: файл слишком большой' using errcode = '42501'; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then raise exception 'te_forbidden: файл нельзя изменить' using errcode = '42501'; end if;
  if public.te_session_role() = 'boss' or coalesce(old.owner, '') = public.te_session_user()::text then return old; end if;
  raise exception 'te_forbidden: чужой файл удалить нельзя' using errcode = '42501';
end $f$;
revoke all on function public.te_chat_files_guard() from public, anon, authenticated;
drop trigger if exists te_chat_files_guard on public.chat_files;
create trigger te_chat_files_guard before insert or update or delete on public.chat_files for each row execute function public.te_chat_files_guard();

alter table public.chat_files enable row level security;
drop policy if exists te_session_only on public.chat_files;
create policy te_session_only on public.chat_files as permissive for all to anon, authenticated
  using ((select te_require_session())) with check ((select te_require_session()));
grant select, insert, delete on public.chat_files to anon, authenticated;
