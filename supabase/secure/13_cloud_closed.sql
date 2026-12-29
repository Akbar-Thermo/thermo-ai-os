-- Облачные пароли — только в закрытой таблице te_face_pin (29.12.2026). Раньше их хэши лежали в requests (mode = 'te_2fa'): строку читал любой
-- вошедший сотрудник, короткий пароль по хэшу подбирается. Проверяет, создаёт, меняет и сбрасывает теперь функция face (acts cloudinfo / cloud / cloudreset).
-- Порядок: сначала функция face и сайт, потом этот файл. Перед удалением строки все хэши должны быть в te_face_pin (ниже — проверка).
do $$
declare n int;
begin
  select count(*) into n from public.requests r, jsonb_each_text(r.lines) k join public.users u on u.id::text = k.key
    left join public.te_face_pin p on p.user_id = u.id
    where r.mode = 'te_2fa' and jsonb_typeof(r.lines) = 'object' and coalesce(p.hash, '') = '';
  if n > 0 then raise exception 'не все облачные пароли скопированы: %', n; end if;
end $$;
delete from public.requests where mode = 'te_2fa';
-- старая вкладка или старый бэкап не вернут строку обратно
create or replace function public.te_cloud_closed() returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'te_forbidden: облачные пароли хранит сервер — обновите страницу' using errcode = '42501';
end $$;
drop trigger if exists te_cloud_closed on public.requests;
create trigger te_cloud_closed before insert or update on public.requests for each row when (new.mode = 'te_2fa') execute function public.te_cloud_closed();
