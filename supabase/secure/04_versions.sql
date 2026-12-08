-- Версии таблиц (декабрь 2026): программа раз в минуту спрашивает только номера версий (te_versions),
-- а таблицу целиком загружает, лишь когда её номер изменился. Раньше каждая открытая вкладка раз в минуту
-- загружала объекты, финансы и склад целиком — бесплатный лимит трафика Supabase (5 ГБ/мес) кончался.
-- Номер версии — время изменения в микросекундах (не начинается заново, если таблицу te_ver пересоздать:
-- сохранённая на устройстве копия со старым номером не совпадёт по ошибке).

create table if not exists public.te_ver (t text primary key, v bigint not null, at timestamptz not null default now());
alter table public.te_ver enable row level security; -- читать только через te_versions()

create or replace function public.te_ver_bump(p_t text) returns void
language sql volatile security definer set search_path = public as $$
  insert into public.te_ver as x (t, v, at) values (p_t, (extract(epoch from clock_timestamp()) * 1000000)::bigint, now())
  on conflict (t) do update set v = greatest(x.v + 1, excluded.v), at = now()
$$;

-- обычные таблицы: одно повышение версии на команду (вставка 1000 строк — одно повышение)
create or replace function public.te_ver_stmt() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.te_ver_bump(TG_TABLE_NAME);
  return null;
end $$;

-- requests: сообщения чата и отметки «в сети» (меняются каждые полминуты) версию не меняют —
-- программа читает их отдельно (useTeamChat), а в общем списке заявок их нет
create or replace function public.te_ver_requests() returns trigger
language plpgsql security definer set search_path = public as $$
declare m_new text; m_old text;
begin
  if TG_OP <> 'DELETE' then m_new := NEW.mode; end if;
  if TG_OP <> 'INSERT' then m_old := OLD.mode; end if;
  if coalesce(m_new, '') in ('te_chat', 'te_seen') and coalesce(m_old, m_new, '') in ('te_chat', 'te_seen') then return null; end if;
  perform public.te_ver_bump('requests');
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['products','suppliers','objects','finance_ops','masters','warehouse','wh_moves','users','audit_log'] loop
    execute format('drop trigger if exists te_ver_trg on public.%I', t);
    execute format('create trigger te_ver_trg after insert or update or delete or truncate on public.%I for each statement execute function public.te_ver_stmt()', t);
    perform public.te_ver_bump(t);
  end loop;
  drop trigger if exists te_ver_trg on public.requests;
  drop trigger if exists te_ver_trg_t on public.requests;
  create trigger te_ver_trg after insert or update or delete on public.requests for each row execute function public.te_ver_requests();
  create trigger te_ver_trg_t after truncate on public.requests for each statement execute function public.te_ver_stmt();
  perform public.te_ver_bump('requests');
end $$;

create or replace function public.te_versions() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.te_require_session();
  return coalesce((select jsonb_object_agg(t, v::text) from public.te_ver), '{}'::jsonb);
end $$;

revoke all on function public.te_ver_bump(text) from public, anon, authenticated;
grant execute on function public.te_versions() to anon, authenticated;
