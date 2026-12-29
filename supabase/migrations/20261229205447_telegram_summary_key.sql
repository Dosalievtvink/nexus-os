alter table nexus_tg.binding add column key_hash bytea check(octet_length(key_hash)=32);
grant nexus_tg_counts to postgres;
grant create on schema public to nexus_tg_counts;
create function public.telegram_summary(access_key text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if access_key is null or length(access_key)<>64 or not exists(
   select 1 from nexus_tg.binding where key_hash=pg_catalog.sha256(pg_catalog.convert_to(access_key,'UTF8'))
 ) then return null; end if;
 return public.nexus_tg_counts();
end
$$;
revoke all on function public.telegram_summary(text) from public,authenticated,service_role;
grant execute on function public.telegram_summary(text) to anon;
alter function public.telegram_summary(text) owner to nexus_tg_counts;
revoke execute on function public.nexus_tg_counts() from service_role;
revoke create on schema public from nexus_tg_counts;
revoke nexus_tg_counts from postgres;
