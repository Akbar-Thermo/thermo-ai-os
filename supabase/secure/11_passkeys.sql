-- НЕ ИСПОЛЬЗУЕТСЯ с 29.12.2026: заменено входом по лицу (12_faces.sql). Таблицы остались пустыми служебными.
-- Вход по Face ID / отпечатку / Windows Hello (WebAuthn, 29.12.2026).
-- Лицо и отпечаток остаются в телефоне; здесь — только открытый ключ устройства. Проверяет функция supabase/functions/passkey
-- (service_role). Сайту (anon) таблицы закрыты полностью. Сессия — обычная строка te_sessions, как после te_login.
-- Откат: drop table public.te_passkey_sess, public.te_passkey_chal, public.te_passkeys;
create table if not exists public.te_passkeys (
  id           text primary key,              -- id ключа (base64url)
  user_id      uuid not null,
  public_key   text not null,                 -- COSE, base64url
  counter      bigint not null default 0,
  transports   text[],
  device       text,                          -- «iPhone», «Windows» — для списка устройств
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
create index if not exists te_passkeys_user_idx on public.te_passkeys (user_id);
-- одноразовые задания для проверки (живут 5 минут)
create table if not exists public.te_passkey_chal (
  challenge text primary key,
  kind      text not null,                    -- reg | auth
  user_id   uuid,
  at        timestamptz not null default now()
);
-- какие входы открыты каким ключом: удалили устройство — его входы закрываются
create table if not exists public.te_passkey_sess (
  token      text primary key,
  cred_id    text not null,
  created_at timestamptz not null default now()
);
create index if not exists te_passkey_sess_cred_idx on public.te_passkey_sess (cred_id);

alter table public.te_passkeys     enable row level security;
alter table public.te_passkey_chal enable row level security;
alter table public.te_passkey_sess enable row level security;
revoke all on public.te_passkeys, public.te_passkey_chal, public.te_passkey_sess from public, anon, authenticated;
grant select, insert, update, delete on public.te_passkeys, public.te_passkey_chal, public.te_passkey_sess to service_role;
