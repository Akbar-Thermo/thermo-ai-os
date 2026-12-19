-- Davomat: ishchi ofisdagi QR kodni skaner qiladi va lokatsiyani yuboradi (Thermo Engineering_bot) — «keldi» / «ketdi».
-- Yozadi bot (uning sessiyasi) va dastur (qo'lda tuzatish); o'qiydi dastur («Боты → Посещаемость») va bot (oy hisobot).
-- Kirish — boshqa jadvallar kabi: faqat dastur sessiyasi bilan, «faqat perechisleniya» akkauntlariga yopiq.

create table if not exists public.attendance (
  id bigserial primary key,
  user_id uuid not null,
  name text,
  tg bigint,
  day date not null,                 -- Toshkent sanasi
  kind text not null check (kind in ('in', 'out')),
  at timestamptz not null,
  lat double precision,
  lon double precision,
  acc real,                          -- GPS aniqligi (m); yo'q bo'lsa — xaritadan tanlangan bo'lishi mumkin
  dist integer,                      -- ofisgacha, m
  ok boolean not null default true,  -- false — ofisdan uzoq (hisobga kirmaydi)
  src text not null default 'qr',    -- qr | manual
  note text,
  by_name text,
  created_at timestamptz not null default now()
);
create index if not exists attendance_day on public.attendance (day, user_id);
create index if not exists attendance_user on public.attendance (user_id, at desc);

alter table public.attendance enable row level security;
drop policy if exists te_session_only on public.attendance;
create policy te_session_only on public.attendance as permissive for all to anon, authenticated
  using ((select te_require_session())) with check ((select te_require_session()));
drop policy if exists te_perech_only on public.attendance;
create policy te_perech_only on public.attendance as restrictive for all to anon, authenticated
  using (not (select te_session_perech_only())) with check (not (select te_session_perech_only()));
grant select, insert, update, delete on public.attendance to anon, authenticated;
grant usage, select on sequence public.attendance_id_seq to anon, authenticated;
