-- 28.12.2026: колонки, которые программа пишет, а в базе их не было (запись повторялась без них: терялись «кто» в движениях склада,
-- статья прихода компании, способ и курс оплаты отдельными полями). Применено миграцией add_missing_pay_and_user_columns.
alter table public.finance_ops
  add column if not exists category text,
  add column if not exists pay_method text,
  add column if not exists pay_currency text,
  add column if not exists pay_amount numeric,
  add column if not exists pay_rate numeric;
alter table public.wh_moves add column if not exists "user" text;
update public.wh_moves set "user" = user_name where "user" is null and user_name is not null;
notify pgrst, 'reload schema';
