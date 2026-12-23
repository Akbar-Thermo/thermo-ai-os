-- «📤 Заказ поставщикам» из программы → Thermo Engineering_bot. Программа вставляет строку (obj, batch);
-- user_id ставит база по сессии (подделать нельзя), обновляет только бот. Применено миграцией zk_order_req (23.12.2026).
create table if not exists public.zk_order_req (
  id bigserial primary key, obj text not null, batch integer not null, user_id uuid,
  status text not null default 'new', result jsonb, created_at timestamptz not null default now()
);
create index if not exists zk_order_req_new on public.zk_order_req (status, created_at);
create or replace function public.te_zk_order_req_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if public.te_via_api() and not public.te_session_tgbot() then
      new.user_id := public.te_session_user(); new.status := 'new'; new.result := null; new.created_at := now();
    end if;
    return new;
  end if;
  if public.te_via_api() and not public.te_session_tgbot() then
    raise exception 'zk_order_req: only the bot updates requests' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists te_zk_order_req_guard on public.zk_order_req;
create trigger te_zk_order_req_guard before insert or update on public.zk_order_req for each row execute function public.te_zk_order_req_guard();
alter table public.zk_order_req enable row level security;
drop policy if exists te_session_only on public.zk_order_req;
create policy te_session_only on public.zk_order_req as permissive for all to anon, authenticated
  using ((select te_require_session())) with check ((select te_require_session()));
drop policy if exists te_perech_only on public.zk_order_req;
create policy te_perech_only on public.zk_order_req as restrictive for all to anon, authenticated
  using (not (select te_session_perech_only())) with check (not (select te_session_perech_only()));
grant select, insert, update on public.zk_order_req to anon, authenticated;
grant usage, select on sequence public.zk_order_req_id_seq to anon, authenticated;
