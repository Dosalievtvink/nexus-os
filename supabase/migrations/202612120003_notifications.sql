begin;

alter table public.settings add column channels jsonb not null default '{"inbox":true,"banner":true}'
  check (channels in ('{"inbox":true,"banner":true}'::jsonb,'{"inbox":true,"banner":false}'::jsonb,
                      '{"inbox":false,"banner":false}'::jsonb));
grant update(channels) on public.settings to authenticated;
alter table public.events add constraint event_workspace_id unique(workspace_id,id);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id),
  event_id uuid not null unique,
  level text not null check (level in ('info','warning','critical')),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  updated_at timestamptz not null default now(),
  foreign key (workspace_id,event_id) references public.events(workspace_id,id)
);
create index inbox_order on public.notifications(workspace_id,created_at desc,id desc);
create index inbox_unread on public.notifications(workspace_id) where read_at is null;
alter table public.notifications enable row level security;
revoke all on public.notifications from public,anon,authenticated;
grant select,update(read_at) on public.notifications to authenticated;
create policy inbox_read on public.notifications for select to authenticated
  using (workspace_id in (select id from public.workspaces));
create policy inbox_mark on public.notifications for update to authenticated
  using (workspace_id in (select id from public.workspaces))
  with check (workspace_id in (select id from public.workspaces));

create function public.normalize_read_at() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.read_at is not null then new.read_at:=coalesce(old.read_at,now()); end if;
  if old.read_at is distinct from new.read_at then new.updated_at:=now(); end if;
  return new;
end $$;
revoke all on function public.normalize_read_at() from public,anon,authenticated;
create trigger mark before update on public.notifications for each row execute function public.normalize_read_at();

-- EVENT -> inbox within a single transaction. Only explicitly supported types are delivered.
create function public.deliver_event() returns trigger language plpgsql security definer set search_path = '' as $$
declare severity text;
begin
  severity:=case
    when new.type in ('workspace.created','settings.updated','layout.updated','deployment.completed') then 'info'
    when new.type in ('deployment.failed','device.disconnected') then 'warning'
    when new.type in ('device.threshold.critical','backup.failed') then 'critical'
  end;
  if severity is null then return new; end if;
  if severity='critical' or exists(select 1 from public.settings where workspace_id=new.workspace_id
                                  and channels->>'inbox'='true') then
    insert into public.notifications(workspace_id,event_id,level)
      values(new.workspace_id,new.id,severity);
  end if;
  return new;
end $$;
revoke all on function public.deliver_event() from public,anon,authenticated;
create trigger notify_owner after insert on public.events for each row execute function public.deliver_event();

create or replace function public.record_settings() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new is distinct from old then
    new.revision:=old.revision+1;
    new.updated_at:=now();
    insert into public.events(workspace_id,type,source,payload)
    values(new.workspace_id,
      case when new.channels is distinct from old.channels then 'channels.updated'
           when new.layout is distinct from old.layout and new.show_catalog=old.show_catalog then 'layout.updated'
           else 'settings.updated' end,
      'settings',jsonb_build_object('revision',new.revision));
  end if;
  return new;
end $$;

create function public.notification_page(p_level text default 'all', p_state text default 'all',
                                          p_before uuid default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with items as (
    select n.id,n.level,n.created_at,n.read_at,n.event_id,e.type
    from public.notifications n join public.events e on n.event_id=e.id
    where (p_level='all' or n.level=p_level)
      and (p_state='all' or (p_state='unread' and n.read_at is null) or (p_state='read' and n.read_at is not null))
      and (p_before is null or (n.created_at,n.id)<(select created_at,id from public.notifications where id=p_before))
    order by n.created_at desc,n.id desc limit 21
  )
  select coalesce(jsonb_agg(to_jsonb(items) order by created_at desc,id desc),'[]'::jsonb) from items
$$;
revoke all on function public.notification_page(text,text,uuid) from public,anon;
grant execute on function public.notification_page(text,text,uuid) to authenticated;

create or replace function public.foundation_snapshot() returns jsonb
language sql stable security invoker set search_path = '' as $$
  with base as (select public.foundation_base() as data)
  select (data #- '{settings,layout}' #- '{settings,channels}') || jsonb_build_object(
    'layout',data#>'{settings,layout}',
    'channels',data#>'{settings,channels}',
    'unread',(select count(*) from public.notifications where read_at is null),
    'recent',(select coalesce(jsonb_agg(item order by ord),'[]'::jsonb)
      from jsonb_array_elements(public.notification_page()) with ordinality as items(item,ord) where ord<=3)
  ) from base
$$;
commit;
