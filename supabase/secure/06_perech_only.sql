-- Право «Только перечисление» (Аккаунты → права, te_perms.lines.<id>.perms.perechOnly или права роли; роль «Бухгалтер» (accountant) — всегда) — в самой базе.
-- Такой аккаунт получает из базы только мир перечисления, даже если обращаться к базе в обход программы:
--   products — только perech = true; objects — только perech.on = true;
--   finance_ops — оплаты перечисления и операции по объектам перечисления;
--   warehouse, wh_moves — ничего (Склад Thermo — только наличные);
--   audit_log — только свои записи журнала;
--   requests — только служебные записи, нужные программе (права, роли, чат, заметки, реквизиты перечисления)
--     и заявки по объектам перечисления.
-- Это ограничительные (RESTRICTIVE) правила: они добавляются к правилу «нужна живая сессия», ничего не открывают.
-- Руководитель и «как руководитель» — без ограничений. Скрипты в самой базе (не через сайт) — без ограничений.

create or replace function public.te_session_perech_only() returns boolean
language sql stable security definer set search_path = public as $$
  with u as (select id, role from public.users where id = public.te_session_user()),
  own as (select x.lines -> ((select id from u)::text) as o from public.requests x
          where x.mode = 'te_perms' and jsonb_typeof(x.lines) = 'object' limit 1),
  rl as (select e as r from public.requests x, jsonb_array_elements(x.lines) e
         where x.mode = 'te_roles' and jsonb_typeof(x.lines) = 'array' and e ->> 'id' = (select role from u) limit 1)
  select coalesce((
    select u.role is distinct from 'boss' and not public.te_user_full(u.id) and (u.role = 'accountant' or
      case when jsonb_typeof((select o from own)) = 'object'
           then ((select o from own) -> 'perms' ->> 'perechOnly') = 'true'
           else ((select r from rl) -> 'perms' ->> 'perechOnly') = 'true' end)
    from u), false)
$$;
grant execute on function public.te_session_perech_only() to anon, authenticated;
grant execute on function public.te_session_name() to anon, authenticated; -- только своё имя (журнал: свои записи)

do $$
begin
  execute 'drop policy if exists te_perech_only on public.products';
  execute $p$create policy te_perech_only on public.products as restrictive for all to anon, authenticated
    using (not (select public.te_session_perech_only()) or perech is true)
    with check (not (select public.te_session_perech_only()) or perech is true)$p$;

  execute 'drop policy if exists te_perech_only on public.objects';
  execute $p$create policy te_perech_only on public.objects as restrictive for all to anon, authenticated
    using (not (select public.te_session_perech_only()) or (perech ->> 'on') = 'true')
    with check (not (select public.te_session_perech_only()) or (perech ->> 'on') = 'true')$p$;

  execute 'drop policy if exists te_perech_only on public.finance_ops';
  execute $p$create policy te_perech_only on public.finance_ops as restrictive for all to anon, authenticated
    using (not (select public.te_session_perech_only()) or perech is true
           or object_id in (select o.id from public.objects o where (o.perech ->> 'on') = 'true'))
    with check (not (select public.te_session_perech_only()) or perech is true
           or object_id in (select o.id from public.objects o where (o.perech ->> 'on') = 'true'))$p$;

  execute 'drop policy if exists te_perech_only on public.warehouse';
  execute $p$create policy te_perech_only on public.warehouse as restrictive for all to anon, authenticated
    using (not (select public.te_session_perech_only())) with check (not (select public.te_session_perech_only()))$p$;

  execute 'drop policy if exists te_perech_only on public.wh_moves';
  execute $p$create policy te_perech_only on public.wh_moves as restrictive for all to anon, authenticated
    using (not (select public.te_session_perech_only())) with check (not (select public.te_session_perech_only()))$p$;

  execute 'drop policy if exists te_perech_only on public.audit_log';
  execute $p$create policy te_perech_only on public.audit_log as restrictive for all to anon, authenticated
    using (not (select public.te_session_perech_only()) or user_name = (select public.te_session_name()))
    with check (not (select public.te_session_perech_only()) or user_name = (select public.te_session_name()))$p$;

  execute 'drop policy if exists te_perech_only on public.requests';
  execute $p$create policy te_perech_only on public.requests as restrictive for all to anon, authenticated
    using (not (select public.te_session_perech_only())
           or mode in ('te_perms', 'te_roles', 'te_2fa', 'te_chat', 'te_seen', 'te_note', 'te_noteord', 'te_perech', 'te_migr')
           or (mode = 'manual' and object_id in (select o.id from public.objects o where (o.perech ->> 'on') = 'true')))
    with check (not (select public.te_session_perech_only())
           or mode in ('te_perms', 'te_roles', 'te_2fa', 'te_chat', 'te_seen', 'te_note', 'te_noteord', 'te_perech', 'te_migr')
           or (mode = 'manual' and object_id in (select o.id from public.objects o where (o.perech ->> 'on') = 'true')))$p$;
end $$;

notify pgrst, 'reload schema';
