-- Версии таблиц, вариант 2 (декабрь 2026) — заменяет счётчик в te_ver из 04_versions.sql.
-- · Без блокировок: каждое изменение — новая строка в журнале te_ver_log (вставки друг друга не ждут).
--   Раньше одна строка te_ver на таблицу блокировалась до конца транзакции: пока шёл большой импорт товаров,
--   сохранение другого товара ждало.
-- · Версия = «эпоха.последний номер.количество строк журнала по таблице»: изменение, которое закончилось позже
--   более нового, всё равно меняет количество — программа не пропустит его.
-- · Эпоха — случайная строка базы: если журнал пересоздать, копия на устройстве со старой версией не совпадёт.
-- · Журнал раз в сутки чистится от записей старше 2 дней (последняя запись каждой таблицы остаётся);
--   после чистки версии меняются — программа один раз перечитывает таблицы (заодно ежедневная сверка).
-- · Изменение структуры таблицы (ALTER TABLE, например новая колонка с значением по умолчанию) тоже меняет версию —
--   строки меняются без обычных триггеров.

create table if not exists public.te_ver_epoch (e text not null);
alter table public.te_ver_epoch enable row level security;
insert into public.te_ver_epoch (e) select substr(md5(random()::text || clock_timestamp()::text), 1, 8)
  where not exists (select 1 from public.te_ver_epoch);

create table if not exists public.te_ver_log (id bigserial primary key, t text not null, at timestamptz not null default now());
create index if not exists te_ver_log_t_id on public.te_ver_log (t, id);
alter table public.te_ver_log enable row level security;

create or replace function public.te_ver_bump(p_t text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  insert into public.te_ver_log (t) values (p_t);
end $$;

-- чистка журнала: не чаще раза в сутки (вызывается из te_versions)
create or replace function public.te_ver_prune() returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if not exists (select 1 from public.te_ver_log where at < now() - interval '2 days' limit 1) then return; end if;
  if not pg_try_advisory_xact_lock(hashtext('te_ver_prune')) then return; end if;
  delete from public.te_ver_log l
  where l.at < now() - interval '2 days'
    and l.id < (select max(id) from public.te_ver_log m where m.t = l.t);
end $$;

-- журнал начинается с текущего состояния всех таблиц
insert into public.te_ver_log (t)
select t from unnest(array['products','suppliers','objects','finance_ops','requests','masters','warehouse','wh_moves','users','audit_log']) t;

-- изменение структуры таблицы — новая версия
create or replace function public.te_ver_ddl() returns event_trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select * from pg_event_trigger_ddl_commands() loop
    if r.object_type in ('table', 'table column') and r.schema_name = 'public' then
      begin
        perform public.te_ver_bump((select c.relname from pg_class c where c.oid = r.objid));
      exception when others then null;
      end;
    end if;
  end loop;
end $$;
drop event trigger if exists te_ver_ddl_trg;
create event trigger te_ver_ddl_trg on ddl_command_end when tag in ('ALTER TABLE') execute function public.te_ver_ddl();

create or replace function public.te_versions() returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare ep text;
begin
  perform public.te_require_session();
  perform public.te_ver_prune();
  select e into ep from public.te_ver_epoch limit 1;
  return coalesce((select jsonb_object_agg(t, ep || '.' || mx || '.' || n)
                   from (select t, max(id) mx, count(*) n from public.te_ver_log group by t) q), '{}'::jsonb);
end $$;

revoke all on function public.te_ver_bump(text), public.te_ver_prune() from public, anon, authenticated;
grant execute on function public.te_versions() to anon, authenticated;

drop table if exists public.te_ver;
