alter type public.provider_id add value if not exists 'meta';

create or replace function public.studio_schema_version()
returns integer
language sql
stable
set search_path = ''
as $$
  select 9;
$$;
revoke execute on function public.studio_schema_version() from public, anon, authenticated;
grant execute on function public.studio_schema_version() to service_role;
