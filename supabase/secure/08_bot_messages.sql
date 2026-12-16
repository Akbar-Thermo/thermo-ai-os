-- Память ботов: всё, что пишут в группы ботов (касса — разрешённые группы; поставщики — группы поставщиков и группа расходов).
-- Текст / подпись, вид (фото, файл, голосовое…), имя файла, кто и когда; note — что бот понял (накладная: поставщик, №, сумма, товары).
-- Пишут боты (их сессия программы), читает ИИ бота кассы по вопросу («что Water Pro прислал 23-го?»).
-- Доступ — как у остальных таблиц: только с сессией программы и не у аккаунтов «только перечисление».

create table if not exists public.bot_messages (
  id bigserial primary key,
  bot text not null,                 -- 'tg' (касса) | 'zakaz' (поставщики)
  chat_id bigint not null,
  chat_title text,
  msg_id bigint not null,
  at timestamptz not null,           -- когда написано в Telegram
  from_id bigint,
  from_name text,
  kind text not null default 'text', -- text | photo | document | voice | video | audio | sticker | location | contact | other
  text text,                         -- текст или подпись
  file_name text,
  reply_to bigint,
  note text,                         -- что бот понял из сообщения (накладная и т.п.)
  edited_at timestamptz,
  created_at timestamptz not null default now(),
  unique (bot, chat_id, msg_id)
);
create index if not exists bot_messages_at on public.bot_messages (at desc);
create index if not exists bot_messages_chat on public.bot_messages (chat_id, at desc);

alter table public.bot_messages enable row level security;
drop policy if exists te_session_only on public.bot_messages;
create policy te_session_only on public.bot_messages as permissive for all to anon, authenticated
  using ((select te_require_session())) with check ((select te_require_session()));
drop policy if exists te_perech_only on public.bot_messages;
create policy te_perech_only on public.bot_messages as restrictive for all to anon, authenticated
  using (not (select te_session_perech_only())) with check (not (select te_session_perech_only()));
grant select, insert, update on public.bot_messages to anon, authenticated;
grant usage, select on sequence public.bot_messages_id_seq to anon, authenticated;

-- уже сохранённое ботами раньше: сообщения группы кассы с суммой (te_tgq, до 120 дней) и накладные поставщиков (te_zkinv)
insert into public.bot_messages (bot, chat_id, chat_title, msg_id, at, from_name, kind, text)
select 'tg', (lines->>'chat')::bigint, lines->>'title', (lines->>'msg')::bigint,
       coalesce(nullif(lines->>'date','')::timestamptz, created_at), lines->>'from', 'text', lines->>'text'
from public.requests
where mode = 'te_tgq' and lines->>'chat' ~ '^-?\d+$' and lines->>'msg' ~ '^\d+$'
on conflict (bot, chat_id, msg_id) do nothing;

insert into public.bot_messages (bot, chat_id, msg_id, at, kind, note)
select 'zakaz', (lines->>'chat')::bigint, (lines->>'msg')::bigint, created_at, 'document',
       'Nakladnoy: ' || coalesce(lines->>'supName', '?')
       || coalesce(' · №' || nullif(lines->>'number', ''), '')
       || coalesce(' · ' || nullif(lines->>'date', ''), '')
       || coalesce(' · obyekt: ' || nullif(lines->>'name', ''), '')
       || coalesce(' · usta: ' || nullif(lines->>'master', ''), '')
       || coalesce(' · tovarlar: ' || (select string_agg(i->>'name' || ' ' || coalesce(i->>'qty', '') || ' ' || coalesce(i->>'unit', ''), '; ')
                                        from jsonb_array_elements(case when jsonb_typeof(lines->'items') = 'array' then lines->'items' else '[]'::jsonb end) i), '')
from public.requests
where mode = 'te_zkinv' and lines->>'chat' ~ '^-?\d+$' and lines->>'msg' ~ '^\d+$'
on conflict (bot, chat_id, msg_id) do nothing;
