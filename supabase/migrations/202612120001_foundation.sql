begin;

create table public.profiles (
  id uuid primary key references auth.users(id),
  active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references public.profiles(id),
  name text not null check (length(btrim(name)) between 1 and 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.settings (
  workspace_id uuid primary key references public.workspaces(id),
  display_name text not null default 'Владелец'
    check (display_name = btrim(display_name) and length(display_name) between 1 and 48
           and display_name !~ '[[:cntrl:]]'),
  timezone text not null default 'Asia/Bishkek'
    check (timezone in ('Asia/Bishkek','Asia/Almaty','Europe/Moscow','UTC')),
  clock_seconds boolean not null default true,
  show_catalog boolean not null default true,
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id),
  type text not null,
  source text not null,
  schema_version smallint not null default 1 check (schema_version > 0),
  correlation_id uuid not null default gen_random_uuid(),
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now()
);
create index events_stream on public.events (workspace_id, created_at desc, id desc);

create table public.entities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id),
  kind text not null check (kind in ('project','component')),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, id, kind)
);

create table public.projects (
  id uuid primary key,
  workspace_id uuid not null,
  kind text generated always as ('project'::text) stored,
  name text not null check (length(btrim(name)) between 1 and 120),
  status text check (status in ('Idea','Planning','In Development','Testing','Operational','On Hold','Completed','Archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, id, kind) references public.entities(workspace_id, id, kind),
  unique (workspace_id, name)
);

create table public.components (
  id uuid primary key,
  workspace_id uuid not null,
  kind text generated always as ('component'::text) stored,
  name text not null check (length(btrim(name)) between 1 and 160),
  quantity integer check (quantity >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, id, kind) references public.entities(workspace_id, id, kind),
  unique (workspace_id, name)
);

create table public.relationships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id),
  source_id uuid not null,
  target_id uuid not null,
  type text not null check (type in ('belongs_to','uses','contains','depends_on','connected_to','created_by',
    'assigned_to','funded_by','deployed_to','generated','triggered','documented_by','related_to','replaces','caused_by')),
  metadata jsonb not null default '{}' check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, source_id) references public.entities(workspace_id, id),
  foreign key (workspace_id, target_id) references public.entities(workspace_id, id),
  check (source_id <> target_id),
  unique (workspace_id, source_id, target_id, type)
);
create index relationships_incoming on public.relationships(workspace_id, target_id);

create function public.touch_row() returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.touch_row() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['profiles','workspaces','settings','entities','projects','components','relationships','events']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    if t not in ('profiles','workspaces') then
      execute format('create policy read_own on public.%I for select to authenticated
        using (workspace_id in (select id from public.workspaces))', t);
    end if;
    if t not in ('events','settings') then
      execute format('create trigger touch before update on public.%I for each row execute function public.touch_row()', t);
    end if;
  end loop;
end $$;

create policy profile_access on public.profiles for select to authenticated
  using (active and id = (select auth.uid()) and (select auth.jwt()->>'aal') = 'aal2');
create policy workspace_access on public.workspaces for select to authenticated
  using (owner_id in (select id from public.profiles));
create policy change_own on public.settings for update to authenticated
  using (workspace_id in (select id from public.workspaces))
  with check (workspace_id in (select id from public.workspaces));
grant update (display_name, timezone, clock_seconds, show_catalog) on public.settings to authenticated;

-- The writer has no INSERT privilege on events. Only this fixed trigger appends a settings event.
create function public.record_settings() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new is distinct from old then
    new.revision := old.revision + 1;
    new.updated_at := now();
    insert into public.events(workspace_id,type,source,payload)
    values(new.workspace_id, 'settings.updated', 'settings', jsonb_build_object('revision',new.revision));
  end if;
  return new;
end $$;
revoke all on function public.record_settings() from public, anon, authenticated;
create trigger settings_changed before update on public.settings
  for each row execute function public.record_settings();

create function public.foundation_snapshot() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'workspace', w.name,
    'settings', to_jsonb(s) - 'workspace_id' - 'created_at' - 'updated_at',
    'projects', coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'status',p.status) order by p.name)
      from public.projects p join public.entities e on e.id=p.id
      where p.workspace_id=w.id and e.archived_at is null), '[]'::jsonb),
    'components', coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'quantity',c.quantity) order by c.name)
      from public.components c join public.entities e on e.id=c.id
      where c.workspace_id=w.id and e.archived_at is null), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(to_jsonb(recent) order by created_at desc, id desc)
      from (select id,type,created_at from public.events where workspace_id=w.id
            order by created_at desc,id desc limit 20) recent), '[]'::jsonb)
  ) from public.workspaces w join public.settings s on s.workspace_id=w.id
  where w.owner_id = auth.uid();
$$;
revoke all on function public.foundation_snapshot() from public, anon;
grant execute on function public.foundation_snapshot() to authenticated;
commit;
