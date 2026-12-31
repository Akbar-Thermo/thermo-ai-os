-- Подтверждённая сверка с поставщиком закрывает прошлое (просьба руководителя 31.12.2026).
-- «Сверка подтверждена» — строка requests, mode = 'te_akt': lines = { supplier_id, perech, date, balance, received, returns, paid, note,
--   ids (что закрыто в сам день сверки или отгружено позже даты накладной), by, at, off / off_by / off_at — отменена }.
-- После неё у этого поставщика (наличные и перечисление — отдельно) нельзя менять, удалять и добавлять задним числом то, что входит в долг:
--   · позиции объектов (кол-во, себестоимость, поставщик, дата, название, отгрузка, статус объекта «Черновик», удаление объекта);
--   · приходы на склад в долг, возвраты поставщику и оплаты (finance_ops).
-- Закрыто = дата раньше дня сверки, а в сам день сверки — то, что уже было записано в момент подтверждения (ids). Товар со старой датой накладной,
-- отгруженный ПОСЛЕ сверки, — новый долг, его отгружать можно. Цены продажи, статусы оплаты, заметки не закрываются.
-- Одинаково для всех, руководителю тоже: сначала «Отменить сверку» (только руководитель). Прямое подключение к базе не ограничивается.
-- То же правило в программе — aktClosedItem / aktClosedOp в src/App.jsx: менять вместе.
begin;

create or replace function public.te_akt_num(p text) returns numeric language sql immutable as $$
  select case when p ~ '^\s*-?\d+(\.\d+)?([eE][-+]?\d+)?\s*$' then round(p::numeric, 6) else 0 end
$$;
create or replace function public.te_akt_dt(p text) returns text language sql immutable as $$
  select to_char(p::date, 'DD.MM.YYYY')
$$;
-- последняя действующая сверка каждого поставщика
create or replace function public.te_akt_last() returns table (sup text, world boolean, day text, ids jsonb)
language sql stable security definer set search_path = public as $$
  select distinct on (1, 2) r.lines ->> 'supplier_id', coalesce(r.lines ->> 'perech', '') = 'true', r.lines ->> 'date',
    case when jsonb_typeof(r.lines -> 'ids') = 'array' then r.lines -> 'ids' else '[]'::jsonb end
  from public.requests r
  where r.mode = 'te_akt' and coalesce(r.lines ->> 'off', '') <> 'true'
  order by 1, 2, r.lines ->> 'date' desc, r.created_at desc
$$;
create index if not exists requests_te_akt_idx on public.requests (mode) where mode = 'te_akt';

-- позиции объекта, входящие в долг поставщикам
create or replace function public.te_akt_items(o public.objects) returns table (id text, sup text, qty numeric, cost numeric, day text, ship text, name text, unit text)
language sql stable set search_path = public as $$
  select i ->> 'id', i ->> 'supplier_id', public.te_akt_num(i ->> 'qty'), public.te_akt_num(i ->> 'cost'),
    left(coalesce(nullif(i ->> 'batch_date', ''), nullif(i ->> 'shipped_date', ''), to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD')), 10),
    left(nullif(i ->> 'shipped_date', ''), 10), coalesce(i ->> 'name', ''), coalesce(i ->> 'unit', '')
  from jsonb_array_elements(case when jsonb_typeof(o.items) = 'array' then o.items else '[]'::jsonb end) i
  where coalesce(o.status, 'draft') not in ('draft', 'approved', 'tender', 'cancelled')
    and coalesce(i ->> 'supplier_id', '') <> '' and coalesce(i ->> 'from_warehouse', '') <> 'true' and coalesce(i ->> 'shipped', '') <> 'false'
$$;
create or replace function public.te_akt_items_closed(o public.objects) returns table (k jsonb, sup text, name text, akt text)
language sql stable security definer set search_path = public as $$
  select jsonb_build_array(t.id, t.sup, t.qty, t.cost, t.day, t.name, t.unit), t.sup, t.name, a.day
  from public.te_akt_items(o) t
  join public.te_akt_last() a on a.sup = t.sup and a.world = (coalesce(o.perech ->> 'on', '') = 'true')
  where a.ids ? t.id or (t.day < a.day and coalesce(t.ship, t.day) < a.day)
$$;

create or replace function public.te_akt_op_world(o public.finance_ops) returns boolean
language sql stable security definer set search_path = public as $$
  select o.perech is true or coalesce((select x.perech ->> 'on' = 'true' from public.objects x where x.id = o.object_id), false)
$$;
create or replace function public.te_akt_op_counts(o public.finance_ops) returns boolean language sql immutable as $$
  select o.supplier_id is not null and o.voided is not true and coalesce(o.type, '') in ('supplier_payment', 'wh_purchase', 'return')
$$;
create or replace function public.te_akt_op_closed(o public.finance_ops) returns table (k jsonb, sup text, akt text)
language sql stable security definer set search_path = public as $$
  select jsonb_build_array(o.id, o.type, o.supplier_id, t.day,
      case when o.type = 'supplier_payment' then round(coalesce(o.amount, 0), 6) else round(coalesce(o.cost_amount, 0), 6) end,
      case when o.type = 'supplier_payment' then to_jsonb(coalesce(o.reason, '')) else to_jsonb(round(coalesce(o.qty, 0), 6)) end,
      case when o.type = 'return' then coalesce(o.product_name, '') else '' end), a.sup, a.day
  from (select coalesce(o.op_date::text, to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD')) as day) t
  join public.te_akt_last() a on a.sup = o.supplier_id::text and a.world = public.te_akt_op_world(o)
  where public.te_akt_op_counts(o) and (a.ids ? o.id::text or t.day < a.day)
$$;

create or replace function public.te_akt_stop(p_sup text, p_day text, p_what text) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  raise exception 'te_forbidden: сверка с поставщиком «%» подтверждена % — всё до этой даты закрыто%', coalesce((select s.name from public.suppliers s where s.id::text = p_sup), '—'),
    public.te_akt_dt(p_day), case when coalesce(p_what, '') = '' then '' else ' (' || left(p_what, 80) || ')' end using errcode = '42501';
end $$;

create or replace function public.te_akt_guard_objects() returns trigger
language plpgsql security definer set search_path = public as $$
declare d record;
begin
  if not public.te_via_api() or not exists (select 1 from public.te_akt_last()) then return null; end if;
  if tg_op = 'UPDATE' then
    select * into d from (
      (select * from public.te_akt_items_closed(old) except all select * from public.te_akt_items_closed(new))
      union all
      (select * from public.te_akt_items_closed(new) except all select * from public.te_akt_items_closed(old))) z limit 1;
  elsif tg_op = 'DELETE' then select * into d from public.te_akt_items_closed(old) limit 1;
  else select * into d from public.te_akt_items_closed(new) limit 1;
  end if;
  if d.k is not null then perform public.te_akt_stop(d.sup, d.akt, d.name); end if;
  return null;
end $$;

create or replace function public.te_akt_guard_ops() returns trigger
language plpgsql security definer set search_path = public as $$
declare ak jsonb; bk jsonb; sp text; dy text; sp2 text; dy2 text;
begin
  if not public.te_via_api() or not exists (select 1 from public.te_akt_last()) then return null; end if;
  if tg_op <> 'INSERT' then select x.k, x.sup, x.akt into ak, sp, dy from public.te_akt_op_closed(old) x; end if;
  if tg_op <> 'DELETE' then select x.k, x.sup, x.akt into bk, sp2, dy2 from public.te_akt_op_closed(new) x; end if;
  if ak is distinct from bk then perform public.te_akt_stop(coalesce(sp, sp2), coalesce(dy, dy2), null); end if;
  return null;
end $$;

create or replace function public.te_akt_guard_suppliers() returns trigger
language plpgsql security definer set search_path = public as $$
declare d text;
begin
  if not public.te_via_api() then return old; end if;
  select a.day into d from public.te_akt_last() a where a.sup = old.id::text limit 1;
  if d is not null then perform public.te_akt_stop(old.id::text, d, null); end if;
  return old;
end $$;

-- сама запись «Сверка подтверждена»
create or replace function public.te_akt_guard_req() returns trigger
language plpgsql security definer set search_path = public as $$
declare r text; s uuid; w boolean; d text; x text; v_ids jsonb;
begin
  if not public.te_via_api() then return case when tg_op = 'DELETE' then old else new end; end if;
  r := public.te_session_role();
  if tg_op = 'DELETE' then
    if r is distinct from 'boss' then raise exception 'te_forbidden: сверку отменяет только руководитель' using errcode = '42501'; end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if old.mode is distinct from new.mode then raise exception 'te_forbidden: нельзя менять вид записи' using errcode = '42501'; end if;
    if r is distinct from 'boss' then raise exception 'te_forbidden: сверку отменяет только руководитель' using errcode = '42501'; end if;
    if coalesce(new.lines ->> 'off', '') <> 'true' or coalesce(old.lines ->> 'off', '') = 'true' then
      raise exception 'te_forbidden: подтверждённую сверку нельзя изменить — только отменить' using errcode = '42501';
    end if;
    new.lines := old.lines || jsonb_build_object('off', true, 'off_by', coalesce(public.te_session_name(), ''), 'off_at', now());
    new.object_id := old.object_id; new.created_at := old.created_at;
    return new;
  end if;
  -- восстановление бэкапа руководителем: запись как была
  if r = 'boss' and new.lines ? 'at' and jsonb_typeof(new.lines -> 'ids') = 'array' then return new; end if;
  if r is null or r = 'driver' then raise exception 'te_forbidden: нет права подтверждать сверку' using errcode = '42501'; end if;
  d := new.lines ->> 'date'; w := coalesce(new.lines ->> 'perech', '') = 'true';
  if coalesce(d, '') !~ '^\d{4}-\d{2}-\d{2}$' or d > to_char(now() at time zone 'Asia/Tashkent', 'YYYY-MM-DD') then
    raise exception 'te_forbidden: неверная дата сверки' using errcode = '42501';
  end if;
  select u.id into s from public.suppliers u where u.id::text = new.lines ->> 'supplier_id' for update; -- две сверки одновременно — по очереди
  if s is null then raise exception 'te_forbidden: поставщик не найден' using errcode = '42501'; end if;
  select a.day into x from public.te_akt_last() a where a.sup = s::text and a.world = w;
  if x > d then raise exception 'te_forbidden: уже есть более поздняя сверка — от %', public.te_akt_dt(x) using errcode = '42501'; end if;
  select coalesce(jsonb_agg(z.id), '[]'::jsonb) into v_ids from (
    select t.id from public.objects o, public.te_akt_items(o) t
      where t.sup = s::text and (coalesce(o.perech ->> 'on', '') = 'true') = w and t.day <= d and t.id is not null
        and not (t.day < d and coalesce(t.ship, t.day) < d)
    union all
    select f.id::text from public.finance_ops f
      where f.supplier_id = s and public.te_akt_op_counts(f) and public.te_akt_op_world(f) = w
        and coalesce(f.op_date::text, to_char(f.created_at at time zone 'UTC', 'YYYY-MM-DD')) = d) z;
  new.lines := (new.lines - 'off' - 'off_by' - 'off_at') || jsonb_build_object('perech', w, 'ids', v_ids, 'by', coalesce(public.te_session_name(), ''), 'at', now());
  new.object_id := null; new.created_at := now();
  return new;
end $$;

drop trigger if exists te_akt_guard on public.objects;
drop trigger if exists te_akt_guard_u on public.objects;
create trigger te_akt_guard after insert or delete on public.objects for each row execute function public.te_akt_guard_objects();
create trigger te_akt_guard_u after update on public.objects for each row
  when (old.items is distinct from new.items or old.status is distinct from new.status or old.perech is distinct from new.perech) execute function public.te_akt_guard_objects();
drop trigger if exists te_akt_guard on public.finance_ops;
create trigger te_akt_guard after insert or update or delete on public.finance_ops for each row execute function public.te_akt_guard_ops();
drop trigger if exists te_akt_guard on public.suppliers;
create trigger te_akt_guard before delete on public.suppliers for each row execute function public.te_akt_guard_suppliers();
drop trigger if exists te_akt_guard_i on public.requests;
drop trigger if exists te_akt_guard_u on public.requests;
drop trigger if exists te_akt_guard_d on public.requests;
create trigger te_akt_guard_i before insert on public.requests for each row when (new.mode = 'te_akt') execute function public.te_akt_guard_req();
create trigger te_akt_guard_u before update on public.requests for each row when (new.mode = 'te_akt' or old.mode = 'te_akt') execute function public.te_akt_guard_req();
create trigger te_akt_guard_d before delete on public.requests for each row when (old.mode = 'te_akt') execute function public.te_akt_guard_req();

do $$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'te\_akt\_%' loop
    execute 'revoke all on function ' || f || ' from public, anon, authenticated';
  end loop;
end $$;

-- «Только перечисление» (бухгалтер): свои сверки (перечисление) видит и подтверждает; остальное — как в 06
drop policy if exists te_perech_only on public.requests;
create policy te_perech_only on public.requests as restrictive for all to anon, authenticated
  using (not (select public.te_session_perech_only())
         or mode in ('te_perms', 'te_roles', 'te_2fa', 'te_chat', 'te_seen', 'te_note', 'te_noteord', 'te_perech', 'te_migr')
         or (mode = 'te_akt' and (lines ->> 'perech') = 'true')
         or (mode = 'manual' and object_id in (select o.id from public.objects o where (o.perech ->> 'on') = 'true')))
  with check (not (select public.te_session_perech_only())
         or mode in ('te_perms', 'te_roles', 'te_2fa', 'te_chat', 'te_seen', 'te_note', 'te_noteord', 'te_perech', 'te_migr')
         or (mode = 'te_akt' and (lines ->> 'perech') = 'true')
         or (mode = 'manual' and object_id in (select o.id from public.objects o where (o.perech ->> 'on') = 'true')));
commit;
notify pgrst, 'reload schema';
