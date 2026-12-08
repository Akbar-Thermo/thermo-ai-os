-- AI-бухгалтер в боте остатка (функция «ostatka», файл supabase/functions/ostatka/bux.mjs):
-- касса (кирим/чиқим из сообщений), память диалога. Доступ — только у функции (service role).
create table if not exists public.bux_ledger (
  id bigserial primary key,
  chat_id bigint not null,
  op_date date not null default ((now() at time zone 'Asia/Tashkent')::date),
  kind text not null check (kind in ('kirim', 'chiqim')),
  amount numeric(18, 2) not null check (amount > 0),
  currency text not null default 'UZS' check (currency in ('UZS', 'USD')),
  method text,                 -- naqd / karta / bank / boshqa
  category text,
  counterparty text,
  note text,
  user_name text,
  created_at timestamptz not null default now()
);
create index if not exists bux_ledger_chat on public.bux_ledger (chat_id, op_date);
alter table public.bux_ledger enable row level security;
revoke all on public.bux_ledger from anon, authenticated;
revoke all on sequence public.bux_ledger_id_seq from anon, authenticated;

alter table public.ostatka_chats add column if not exists bux_mem jsonb not null default '[]'::jsonb;
