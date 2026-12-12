begin;

-- These pure helpers are used by the settings trigger and check constraint.
revoke execute on function public.default_layout(boolean), public.valid_layout(jsonb) from public, anon;
grant execute on function public.default_layout(boolean), public.valid_layout(jsonb) to authenticated;

commit;
