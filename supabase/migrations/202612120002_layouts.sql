begin;

-- Bounded UI configuration. The settings revision protects layout edits across tabs.
create function public.default_layout(show_catalog boolean) returns jsonb
language sql volatile set search_path = '' as $$
  with profile as (select gen_random_uuid() as id)
  select jsonb_build_object('active',id,'profiles',jsonb_build_array(
    jsonb_build_object('id',id,'name','Основная','widgets',
      case when show_catalog then '[{"id":"catalog","size":"half"}]'::jsonb else '[]'::jsonb end
      || '[{"id":"connections","size":"half"},{"id":"events","size":"half"}]'::jsonb)
  )) from profile
$$;

create function public.valid_layout(value jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare profile jsonb; widget jsonb; ids text[] := '{}'; names text[] := '{}'; widgets text[];
begin
  if jsonb_typeof(value) is distinct from 'object' or value - 'active' - 'profiles' <> '{}'::jsonb
     or jsonb_typeof(value->'active') is distinct from 'string'
     or jsonb_typeof(value->'profiles') is distinct from 'array'
     or jsonb_array_length(value->'profiles') not between 1 and 6 then return false; end if;
  for profile in select * from jsonb_array_elements(value->'profiles') loop
    if jsonb_typeof(profile) is distinct from 'object' or profile - 'id' - 'name' - 'widgets' <> '{}'::jsonb
       or jsonb_typeof(profile->'id') is distinct from 'string'
       or profile->>'id' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       or (profile->>'id')=any(ids)
       or jsonb_typeof(profile->'name') is distinct from 'string'
       or length(btrim(profile->>'name')) not between 1 and 32
       or (profile->>'name') <> btrim(profile->>'name')
       or (profile->>'name') ~ '[[:cntrl:]]'
       or lower(profile->>'name')=any(names)
       or jsonb_typeof(profile->'widgets') is distinct from 'array'
       or jsonb_array_length(profile->'widgets') > 5 then return false; end if;
    ids:=array_append(ids,profile->>'id');
    names:=array_append(names,lower(profile->>'name'));
    widgets:='{}';
    for widget in select * from jsonb_array_elements(profile->'widgets') loop
      if jsonb_typeof(widget) is distinct from 'object' or widget - 'id' - 'size' <> '{}'::jsonb
         or coalesce(widget->>'id','') not in ('catalog','events','connections','summary','notifications')
         or coalesce(widget->>'size','') not in ('half','full')
         or (widget->>'id')=any(widgets) then return false; end if;
      widgets:=array_append(widgets,widget->>'id');
    end loop;
  end loop;
  return (value->>'active')=any(ids);
end $$;

-- Backfill without emitting user activity or changing existing revisions.
alter table public.settings add column layout jsonb;
alter table public.settings disable trigger settings_changed;
update public.settings set layout=public.default_layout(show_catalog);
alter table public.settings enable trigger settings_changed;
alter table public.settings alter column layout set not null,
  add constraint valid_dashboard_layout check (public.valid_layout(layout));
grant update(layout) on public.settings to authenticated;

create function public.sync_layout() returns trigger language plpgsql set search_path = '' as $$
declare idx int; widgets jsonb; visible boolean;
begin
  if tg_op='INSERT' and new.layout is null then
    new.layout:=public.default_layout(new.show_catalog);
    return new;
  end if;
  select (pos-1)::int, profile->'widgets' into idx,widgets
    from jsonb_array_elements(new.layout->'profiles') with ordinality as layouts(profile,pos)
    where profile->>'id'=new.layout->>'active';
  if idx is null then raise exception 'Missing active layout' using errcode='23514'; end if;
  visible:=widgets @> '[{"id":"catalog"}]'::jsonb;
  if tg_op='INSERT' or new.layout is distinct from old.layout then
    new.show_catalog:=visible;
  elsif visible is distinct from new.show_catalog then
    if new.show_catalog then
      widgets:='[{"id":"catalog","size":"half"}]'::jsonb || widgets;
    else
      select coalesce(jsonb_agg(w order by pos),'[]'::jsonb) into widgets
        from jsonb_array_elements(widgets) with ordinality as items(w,pos) where w->>'id'<>'catalog';
    end if;
    new.layout:=jsonb_set(new.layout,array['profiles',idx::text,'widgets'],widgets);
  end if;
  return new;
end $$;
revoke all on function public.sync_layout() from public,anon,authenticated;
create trigger apply_layout before insert or update on public.settings
  for each row execute function public.sync_layout();

create or replace function public.record_settings() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new is distinct from old then
    new.revision := old.revision + 1;
    new.updated_at := now();
    insert into public.events(workspace_id,type,source,payload)
    values(new.workspace_id,
      case when new.layout is distinct from old.layout and new.show_catalog=old.show_catalog
           then 'layout.updated' else 'settings.updated' end,
      'settings', jsonb_build_object('revision',new.revision));
  end if;
  return new;
end $$;

alter function public.foundation_snapshot() rename to foundation_base;
create function public.foundation_snapshot() returns jsonb
language sql stable security invoker set search_path = '' as $$
  with base as (select public.foundation_base() as data)
  select (data #- '{settings,layout}') || jsonb_build_object('layout',data#>'{settings,layout}') from base
$$;
revoke all on function public.foundation_snapshot() from public,anon;
grant execute on function public.foundation_snapshot() to authenticated;
commit;
