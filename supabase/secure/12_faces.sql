-- Вход по лицу через камеру (29.12.2026) — вместо ключей устройств (11_passkeys.sql: функция passkey отключена, таблицы пустуют).
-- Фото не хранится: только числовой слепок лица (128 чисел × несколько кадров). Сайту (anon) всё закрыто, работает функция face (service_role).
-- Откат: drop table public.te_face_sess, public.te_face_req, public.te_face_try, public.te_face_dev, public.te_faces;
create table if not exists public.te_faces (
  user_id    uuid primary key,
  descs      jsonb not null,                    -- [[128 чисел], …]
  consent_at timestamptz not null default now(), -- человек сам согласился в программе
  created_at timestamptz not null default now()
);
-- устройства, где вход этого человека уже подтверждён (паролем или в Telegram); хранится только хэш метки устройства
create table if not exists public.te_face_dev (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  hash         text not null,
  device       text,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  unique (user_id, hash)
);
-- прежнее подтверждение через Telegram; с 29.12.2026 не используется (вместо него — облачный пароль)
create table if not exists public.te_face_req (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  hash       text not null,
  device     text,
  code       text not null,
  status     text not null default 'wait',      -- wait | yes | no | used
  tg_id      text,
  created_at timestamptz not null default now()
);
create index if not exists te_face_req_user_idx on public.te_face_req (user_id, created_at);
-- неудачные попытки — чтобы нельзя было перебирать
create table if not exists public.te_face_try (id bigserial primary key, k text not null, at timestamptz not null default now());
create index if not exists te_face_try_idx on public.te_face_try (k, at);
-- какие входы открыты с какого устройства: удалили устройство — входы закрываются
create table if not exists public.te_face_sess (token text primary key, dev_id uuid not null, created_at timestamptz not null default now());
create index if not exists te_face_sess_dev_idx on public.te_face_sess (dev_id);

alter table public.te_faces     enable row level security;
alter table public.te_face_dev  enable row level security;
alter table public.te_face_req  enable row level security;
alter table public.te_face_try  enable row level security;
alter table public.te_face_sess enable row level security;
revoke all on public.te_faces, public.te_face_dev, public.te_face_req, public.te_face_try, public.te_face_sess from public, anon, authenticated;
revoke all on sequence public.te_face_try_id_seq from public, anon, authenticated;
grant select, insert, update, delete on public.te_faces, public.te_face_dev, public.te_face_req, public.te_face_try, public.te_face_sess to service_role;
grant usage on sequence public.te_face_try_id_seq to service_role;

-- Первый вход по лицу на новом устройстве — с облачным паролем. hash — закрытая копия хэша из requests (te_2fa: ту строку читает и может изменить любой вошедший),
-- с 29.12.2026 — единственное место, где они хранятся (13_cloud_closed.sql); bad — неверных подряд, 5 — дальше только обычный вход; salt пустая (была для отдельного ПИНа).
create table if not exists public.te_face_pin (
  user_id    uuid primary key,
  hash       text not null,
  salt       text not null,
  bad        int  not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.te_face_pin enable row level security;
revoke all on public.te_face_pin from public, anon, authenticated;
grant select, insert, update, delete on public.te_face_pin to service_role;
-- первое заполнение (29.12.2026)
insert into public.te_face_pin (user_id, hash, salt)
  select u.id, r.lines->>u.id::text, '' from public.users u join public.requests r on r.mode = 'te_2fa' and r.lines ? u.id::text
  where (r.lines->>u.id::text) ~ '^[0-9a-f]{64}$' on conflict (user_id) do nothing;
