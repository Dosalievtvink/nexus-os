create role nexus_tg_counts nologin noinherit nobypassrls;
grant nexus_tg_counts to postgres;
create schema nexus_tg;
create table nexus_tg.binding(singleton boolean primary key default true check(singleton), owner_id uuid not null, workspace_id uuid not null);
revoke all on schema nexus_tg from public, anon, authenticated;
grant usage on schema nexus_tg to nexus_tg_counts;
grant select on nexus_tg.binding to nexus_tg_counts;
grant usage,create on schema public to nexus_tg_counts;
grant select(id,active) on public.profiles to nexus_tg_counts;
grant select(id,owner_id) on public.workspaces to nexus_tg_counts;
grant select(workspace_id) on public.projects,public.tasks to nexus_tg_counts;
create policy tg_active on public.profiles for select to nexus_tg_counts using(active and id=(select owner_id from nexus_tg.binding));
create policy tg_space on public.workspaces for select to nexus_tg_counts using(id=(select workspace_id from nexus_tg.binding) and owner_id in(select id from public.profiles));
create policy tg_projects on public.projects for select to nexus_tg_counts using(workspace_id in(select id from public.workspaces));
create policy tg_tasks on public.tasks for select to nexus_tg_counts using(workspace_id in(select id from public.workspaces));
create function public.nexus_tg_counts() returns jsonb language sql stable security definer set search_path='' as $$
select jsonb_build_object('projects',(select count(p.workspace_id) from public.projects p where p.workspace_id=w.id),'tasks',(select count(t.workspace_id) from public.tasks t where t.workspace_id=w.id)) from public.workspaces w
$$;
revoke all on function public.nexus_tg_counts() from public,anon,authenticated;
grant execute on function public.nexus_tg_counts() to service_role;
alter function public.nexus_tg_counts() owner to nexus_tg_counts;
revoke create on schema public from nexus_tg_counts;
revoke nexus_tg_counts from postgres;
