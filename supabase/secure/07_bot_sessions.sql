-- 07 (декабрь 2026): аккаунт бота «telegramm» входит при каждом запуске (cron каждые 5 минут, zakaz, smeta, api)
-- и никогда не выходит — входы копились (~300 в сутки, к 15.12.2026 их было 11 560). Теперь при входе бота
-- его входы старше часа удаляются. Бот сам входит заново, если его вход удалён (ответ te_session_required).
-- Входы людей не трогаются. Применено к базе 15.12.2026 (миграция te_login_bot_session_cleanup).
CREATE OR REPLACE FUNCTION public.te_login(p_username text, p_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare uname text := lower(trim(coalesce(p_username, ''))); u public.users%rowtype; s public.te_user_secrets%rowtype; ok boolean := false; tok text;
begin
  delete from public.te_sessions where expires_at < now();
  delete from public.te_login_fails where at < now() - interval '1 day';
  if uname = '' or coalesce(p_hash, '') = '' then return jsonb_build_object('error', 'bad'); end if;
  if (select count(*) from public.te_login_fails where username = uname and at > now() - interval '15 minutes') >= 10 then return jsonb_build_object('error', 'locked'); end if;
  select * into u from public.users where lower(trim(username)) = uname and role is distinct from 'staff' order by created_at limit 1;
  if u.id is not null then
    select * into s from public.te_user_secrets where user_id = u.id;
    if s.user_id is not null then
      if s.pass_hash is not null then ok := s.pass_hash = p_hash;
      elsif s.seed is not null then ok := encode(digest('thermo:' || s.seed, 'sha256'), 'hex') = p_hash; end if;
    end if;
  end if;
  if not ok then insert into public.te_login_fails (username) values (uname); return jsonb_build_object('error', 'bad'); end if;
  if u.status is distinct from 'active' then return jsonb_build_object('error', 'disabled'); end if;
  if s.pass_hash is null then update public.te_user_secrets set pass_hash = p_hash, seed = null, updated_at = now() where user_id = u.id; end if;
  tok := encode(gen_random_bytes(32), 'hex');
  insert into public.te_sessions (token, user_id, role, expires_at) values (tok, u.id, u.role, now() + interval '30 days');
  if lower(trim(u.username)) = 'telegramm' then
    delete from public.te_sessions where user_id = u.id and token <> tok and created_at < now() - interval '1 hour' and last_seen < now() - interval '1 hour';
  end if;
  delete from public.te_login_fails where username = uname;
  return jsonb_build_object('token', tok, 'user', to_jsonb(u) - 'pass_hash' - 'need_seed_pass');
end $function$;
