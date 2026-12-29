-- Бэкап базы на сервере (30.12.2026): функция backup, закрытое хранилище «backups», один получатель в Telegram, расписание 00:00 Ташкент (19:00 UTC).
-- 00:20 — повтор: если первый удался, функция сразу выходит. Сменить получателя: update public.te_bak_cfg set chat = '<id>'; (человек должен хоть раз написать боту @thermo_postavka_bot)
create table if not exists public.te_bak_cfg (
  id     int primary key default 1 check (id = 1),
  chat   text not null,                                                      -- Telegram, куда идут бэкапы
  secret text not null default encode(extensions.gen_random_bytes(32), 'hex'), -- по нему функция узнаёт расписание
  last   jsonb
);
alter table public.te_bak_cfg enable row level security;
revoke all on public.te_bak_cfg from public, anon, authenticated;
grant select, update on public.te_bak_cfg to service_role;
-- @aliwerovcc1 (A.Jamoliddin) — выбор руководителя 29.12.2026
insert into public.te_bak_cfg (id, chat)
  select 1, k from public.requests r, jsonb_object_keys(r.lines -> 'links') k where r.mode = 'te_tgusers' and r.lines -> 'links' -> k ->> 'tg' = '@aliwerovcc1' limit 1
  on conflict (id) do nothing;
insert into storage.buckets (id, name, public) values ('backups', 'backups', false) on conflict (id) do update set public = false;
select cron.schedule('te-backup', '0,20 19 * * *', $c$
  select net.http_post(url := 'https://ettbatawccumoqrrtyql.supabase.co/functions/v1/backup?act=night', body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-te-bak', (select secret from public.te_bak_cfg where id = 1)), timeout_milliseconds := 20000) $c$);
