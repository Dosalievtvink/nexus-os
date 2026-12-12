begin;

alter table public.entities drop constraint entities_kind_check;
alter table public.entities add constraint entities_kind_check
  check(kind in ('project','component','task','contact','document','device'));

create table public.devices(
  id uuid primary key,
  workspace_id uuid not null,
  kind text generated always as ('device'::text) stored,
  revision integer not null default 1 check(revision>0),
  name text not null check(length(btrim(name)) between 1 and 120 and name !~ '[[:cntrl:]]'),
  url text check(length(url)<=600 and url ~ '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$'),
  controller text not null default '' check(length(controller)<=120 and controller !~ '[[:cntrl:]]'),
  firmware text not null default '' check(length(firmware)<=80 and firmware !~ '[[:cntrl:]]'),
  connection text not null default 'unknown' check(connection in ('unknown','online','offline')),
  last_seen_at timestamptz,
  rssi integer,
  uptime_seconds bigint check(uptime_seconds>=0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key(workspace_id,id,kind) references public.entities(workspace_id,id,kind),
  unique(workspace_id,id),
  check(last_seen_at is not null or (connection='unknown' and rssi is null and uptime_seconds is null))
);
create trigger touch before update on public.devices for each row execute function public.touch_row();
create table public.device_capabilities(
  workspace_id uuid not null,
  device_id uuid not null,
  capability text not null check(capability in ('status','telemetry','events','ack','config','display','command')),
  allowed boolean not null default false,
  primary key(device_id,capability),
  foreign key(workspace_id,device_id) references public.devices(workspace_id,id)
);
create table public.device_configs(
  workspace_id uuid not null,
  device_id uuid not null,
  version integer not null check(version>0),
  heartbeat_seconds integer not null check(heartbeat_seconds between 5 and 3600),
  report_seconds integer check(report_seconds between 1 and 86400),
  timezone text not null check(timezone in ('Asia/Bishkek','Asia/Almaty','Europe/Moscow','UTC')),
  created_at timestamptz not null default now(),
  primary key(device_id,version),
  foreign key(workspace_id,device_id) references public.devices(workspace_id,id)
);
create index device_history on public.events(workspace_id,(payload->>'subject_id'),created_at desc)
  where source in ('devices','projects');
create unique index device_requests on public.events(workspace_id,correlation_id) where source='devices';
alter table public.devices enable row level security;
alter table public.device_capabilities enable row level security;
alter table public.device_configs enable row level security;
revoke all on public.devices,public.device_capabilities,public.device_configs from public,anon,authenticated;
grant select on public.devices,public.device_capabilities,public.device_configs to authenticated;
create policy read_own on public.devices for select to authenticated
  using(workspace_id in (select id from public.workspaces));
create policy read_own on public.device_capabilities for select to authenticated
  using(workspace_id in (select id from public.workspaces));
create policy read_own on public.device_configs for select to authenticated
  using(workspace_id in (select id from public.workspaces));

-- Move each old reference and its visibility together. Incomplete transfers abort the transaction.
insert into public.entities(id,workspace_id,kind,created_at,updated_at)
  select id,workspace_id,kind,created_at,updated_at from public.project_materials where kind='device';
insert into public.devices(id,workspace_id,name,url,created_at,updated_at)
  select id,workspace_id,title,url,created_at,updated_at from public.project_materials where kind='device';
insert into public.relationships(workspace_id,source_id,target_id,type,archived_at,created_at,updated_at)
  select workspace_id,project_id,id,'contains',case when hidden then updated_at end,created_at,updated_at
  from public.project_materials where kind='device';
delete from public.project_materials m using public.devices d,public.relationships r
  where m.kind='device' and m.id=d.id and d.workspace_id=m.workspace_id and d.name=m.title
    and d.url is not distinct from m.url and d.created_at=m.created_at and d.updated_at=m.updated_at
    and r.source_id=m.project_id and r.target_id=m.id and r.type='contains' and (r.archived_at is not null)=m.hidden;
alter table public.project_materials add constraint project_materials_no_devices check(kind<>'device');

create or replace view public.project_resources with(security_invoker=true) as
  select id,workspace_id,project_id,kind,title,url,hidden,created_at,updated_at from public.project_materials
  union all
  select c.id,c.workspace_id,p.id,c.kind,c.title,c.url,r.archived_at is not null,
    r.created_at,greatest(r.updated_at,c.updated_at)
  from public.directory_cards c join public.entities e on e.id=c.id
    join public.relationships r on r.target_id=c.id
    join public.projects p on p.id=r.source_id
  where e.archived_at is null and r.type=case c.kind when 'contact' then 'related_to' else 'documented_by' end
  union all
  select d.id,d.workspace_id,p.id,'device',d.name,d.url,r.archived_at is not null,
    r.created_at,greatest(r.updated_at,d.updated_at)
  from public.devices d join public.entities e on e.id=d.id
    join public.relationships r on r.target_id=d.id and r.type='contains'
    join public.projects p on p.id=r.source_id
  where e.archived_at is null;

create or replace function public.write_project_resource() returns trigger language plpgsql security invoker set search_path='' as $$
declare edge text;
begin
  if new.kind not in ('contact','document','device') then
    if tg_op='INSERT' then
      insert into public.project_materials(workspace_id,project_id,kind,title,url)
        values(new.workspace_id,new.project_id,new.kind,new.title,new.url) returning id into new.id;
    else
      update public.project_materials set title=new.title,url=new.url,hidden=new.hidden
        where workspace_id=old.workspace_id and project_id=old.project_id and id=old.id;
    end if;
    return new;
  end if;
  edge:=case new.kind when 'device' then 'contains' when 'contact' then 'related_to' else 'documented_by' end;
  if tg_op='INSERT' then
    insert into public.entities(workspace_id,kind) values(new.workspace_id,new.kind) returning id into new.id;
    if new.kind='device' then
      insert into public.devices(workspace_id,id,name,url) values(new.workspace_id,new.id,new.title,new.url);
    else
      insert into public.directory_cards(workspace_id,id,kind,title,url)
        values(new.workspace_id,new.id,new.kind,new.title,new.url);
    end if;
    insert into public.relationships(workspace_id,source_id,target_id,type)
      values(new.workspace_id,new.project_id,new.id,edge);
  else
    if new.hidden is distinct from old.hidden then
      update public.relationships set archived_at=case when new.hidden then now() end
        where workspace_id=old.workspace_id and source_id=old.project_id and target_id=old.id and type=edge;
    elsif exists(select from public.relationships where workspace_id=old.workspace_id
         and target_id=old.id and type=edge and source_id<>old.project_id) then
      -- A legacy local edit must not silently update a shared card.
      raise check_violation;
    end if;
    if old.kind='device' then
      update public.devices set name=new.title,url=new.url,revision=revision+1
        where workspace_id=old.workspace_id and id=old.id;
    else
      update public.directory_cards set title=new.title,url=new.url,revision=revision+1
        where workspace_id=old.workspace_id and id=old.id and kind=old.kind;
    end if;
  end if;
  return new;
end $$;

create or replace function public.project_page(selected uuid default null, board boolean default false, start_at integer default 0)
returns jsonb language sql stable security invoker set search_path='' as $$
  with original as (select public.project_before_directory(selected,board,start_at) items)
  select case when selected is null or items is null or items='[]'::jsonb then items else
    jsonb_set(items,'{0,activity}',coalesce((
      select jsonb_agg(to_jsonb(h) order by h.created_at desc,h.id desc)
        from (select ev.id,ev.type,ev.created_at,ev.payload->>'subject_id' as subject_id
          from public.events ev where ev.project_id=selected and ev.source in ('projects','inventory','directory','devices')
          order by ev.created_at desc,ev.id desc limit 50) h),'[]'::jsonb)) end from original
$$;

create or replace view public.interaction_objects with (security_invoker=true) as
select e.workspace_id,e.id,e.kind,coalesce(p.name,c.name,t.title,d.title,dev.name) title,
  t.project_id, (e.archived_at is not null or parent.archived_at is not null) archived
from public.entities e
left join public.projects p on p.id=e.id
left join public.components c on c.id=e.id
left join public.tasks t on t.id=e.id
left join public.entities parent on parent.id=t.project_id
left join public.devices dev on dev.id=e.id
left join public.directory_cards d on d.id=e.id
where coalesce(p.name,c.name,t.title,d.title,dev.name) is not null;

-- One interaction per committed event. Preserve the direction of the domain edge.
-- Milestones and manual resources have only a project entity.
create or replace view public.domain_interactions with (security_invoker=true) as
with subjects as (
  select ev.workspace_id,ev.id,ev.created_at,ev.correlation_id,ev.source,ev.type action,ev.project_id,
    e.id subject_id,e.kind,
    case
      when e.kind='device' then 'contains'
      when e.kind='task' then 'belongs_to'
      when e.kind='contact' then 'related_to'
      when e.kind='document' then 'documented_by'
      when e.kind='component' and ev.source='inventory' then 'assigned_to'
      when e.kind='component' then 'uses'
    end relation
  from public.events ev
  left join public.entities e on e.workspace_id=ev.workspace_id and e.id::text=ev.payload->>'subject_id'
  where ev.source in ('projects','directory','inventory','devices')
), directed as (
  select *,
    case when relation in ('uses','related_to','documented_by','contains') and project_id is not null
      then project_id else coalesce(subject_id,project_id) end src,
    case when relation in ('uses','related_to','documented_by','contains') and project_id is not null then subject_id
         when subject_id is distinct from project_id and relation is not null then project_id end dst
  from subjects
)
select a.workspace_id,a.id,a.created_at,a.correlation_id,a.source,a.action,'success'::text status,
  a.src source_entity_id,a.dst target_entity_id,
  case when a.dst is not null then a.relation end relationship_type
from directed a
join public.interaction_objects s on s.id=a.src and s.workspace_id=a.workspace_id
left join public.interaction_objects t on t.id=a.dst and t.workspace_id=a.workspace_id
where a.dst is null or t.id is not null;

create or replace view public.visible_objects with(security_invoker=true) as
select o.* from public.interaction_objects o
where not o.archived and (o.kind not in ('document','contact','device') or
  coalesce((select bool_or(r.archived_at is null and e.archived_at is null)
    from public.relationships r join public.entities e on e.id=r.source_id and e.kind='project'
    where r.workspace_id=o.workspace_id and r.target_id=o.id
      and r.type=case o.kind when 'device' then 'contains' when 'document' then 'documented_by' else 'related_to' end),true));

create function public.device_page(selected uuid default null, after_id uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with devices as (
    select c.*,e.archived_at from public.devices c join public.entities e on c.id=e.id
    where (selected is null or c.id=selected) and (after_id is null or c.id>after_id)
    order by c.id limit 41
  )
  select case when exists(select from public.workspaces) then coalesce(jsonb_agg(
    (to_jsonb(c)-'workspace_id') || jsonb_build_object(
      'projects',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'hidden',r.archived_at is not null,
        'archived',e.archived_at is not null) order by p.name,p.id)
        from public.relationships r join public.projects p on p.id=r.source_id join public.entities e on e.id=p.id
        where r.target_id=c.id and r.type='contains'),'[]'::jsonb),
      'capabilities',array(select capability from public.device_capabilities where device_id=c.id order by capability),
      'allowed',array(select capability from public.device_capabilities where device_id=c.id and allowed order by capability),
      'config_version',(select max(version) from public.device_configs where device_id=c.id),
      'configs',case when selected is null then '[]'::jsonb else coalesce((
        select jsonb_agg(to_jsonb(k)-'workspace_id'-'device_id' order by k.version desc)
          from public.device_configs k where k.device_id=c.id),'[]'::jsonb) end,
      'activity',case when selected is null then '[]'::jsonb else coalesce((
        select jsonb_agg(to_jsonb(h) order by h.created_at desc,h.id desc) from (
          select ev.id,ev.created_at,ev.type,ev.project_id from public.events ev
          where ev.workspace_id=c.workspace_id and ev.source in ('devices','projects')
            and ev.payload->>'subject_id'=c.id::text order by ev.created_at desc,ev.id desc limit 50
        ) h),'[]'::jsonb) end
    ) order by c.id),'[]'::jsonb) end from devices c
$$;
revoke all on function public.device_page(uuid,uuid) from public,anon;
grant execute on function public.device_page(uuid,uuid) to authenticated;

create function public.change_device(command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  op text:=command->>'action';
  f jsonb:=command->'fields';
  space uuid;
  pid uuid;
  did uuid;
  request_key uuid;
  version integer;
  archived boolean;
  edge constant text:='contains';
  prior jsonb;
  fingerprint text;
  result jsonb;
  verb text;
  supported text[];
  permitted text[];
  config_version integer;
begin
  select w.id into space from public.workspaces w join public.profiles pr on pr.id=w.owner_id
    where pr.id=auth.uid() and pr.active and auth.jwt()->>'aal'='aal2' for update of w;
  if space is null then return jsonb_build_object('error','DENIED'); end if;
  if op is null or op not in ('create','update','link','unlink','archive','restore','configure','policy') or
     coalesce(command->>'request_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    return jsonb_build_object('error','INVALID');
  end if;
  request_key:=(command->>'request_id')::uuid;
  fingerprint:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
  select payload into prior from public.events where workspace_id=space and source='devices' and correlation_id=request_key;
  if found then
    if prior->>'fingerprint'<>fingerprint then return jsonb_build_object('error','KEY_REUSED'); end if;
    return (prior->'result')||jsonb_build_object('replayed',true);
  end if;

  if op<>'create' then
    did:=(command->>'id')::uuid;
    select c.revision,e.archived_at is not null into version,archived
      from public.devices c join public.entities e on e.id=c.id
      where c.id=did and c.workspace_id=space for update of c;
    if not found then return jsonb_build_object('error','MISSING'); end if;
    if version is distinct from (command->>'revision')::integer then return jsonb_build_object('error','DEVICE_CONFLICT'); end if;
    if archived<>(op='restore') then return jsonb_build_object('error','ARCHIVED'); end if;
  end if;
  if op in ('link','unlink') or (op='create' and command->>'project_id' is not null) then
    pid:=(command->>'project_id')::uuid;
    select e.archived_at is not null into archived from public.projects p join public.entities e on e.id=p.id
      where p.workspace_id=space and p.id=pid for update of p;
    if not found then return jsonb_build_object('error','MISSING'); end if;
    if archived then return jsonb_build_object('error','ARCHIVED'); end if;
  end if;

  -- The owner can edit declared metadata only. Status and measurements belong to the Gateway.
  if op in ('create','update') then
    if jsonb_typeof(f) is distinct from 'object' or f-array['name','controller','firmware','url']<>'{}'::jsonb
      or jsonb_typeof(f->'name') is distinct from 'string'
      or jsonb_typeof(f->'controller') is distinct from 'string'
      or jsonb_typeof(f->'firmware') is distinct from 'string'
      or jsonb_typeof(f->'url') not in ('null','string') then
      return jsonb_build_object('error','INVALID');
    end if;
    if op='create' then
      insert into public.entities(workspace_id,kind) values(space,'device') returning id into did;
      insert into public.devices(workspace_id,id,name,controller,firmware,url)
        values(space,did,btrim(f->>'name'),btrim(f->>'controller'),btrim(f->>'firmware'),f->>'url');
    else
      update public.devices set name=btrim(f->>'name'),url=f->>'url',
        controller=btrim(f->>'controller'),firmware=btrim(f->>'firmware') where workspace_id=space and id=did;
    end if;
  elsif op='policy' then
    if jsonb_typeof(command->'capabilities') is distinct from 'array' or
       jsonb_typeof(command->'allowed') is distinct from 'array' then
      return jsonb_build_object('error','INVALID');
    end if;
    supported:=array(select jsonb_array_elements_text(command->'capabilities'));
    permitted:=array(select jsonb_array_elements_text(command->'allowed'));
    if cardinality(supported)>7 or not (permitted <@ supported)
       or cardinality(supported)<>(select count(distinct t) from unnest(supported) t)
       or cardinality(permitted)<>(select count(distinct t) from unnest(permitted) t)
       or (command->'confirm' is distinct from 'true'::jsonb and exists(
         select from unnest(permitted) t where not exists(
           select from public.device_capabilities where device_id=did and capability=t and allowed))) then
      return jsonb_build_object('error','INVALID');
    end if;
    delete from public.device_capabilities where workspace_id=space and device_id=did;
    insert into public.device_capabilities(workspace_id,device_id,capability,allowed)
      select space,did,t,t=any(permitted) from unnest(supported) t;
  elsif op='configure' then
    if jsonb_typeof(f) is distinct from 'object' or f-array['heartbeat_seconds','report_seconds','timezone']<>'{}'::jsonb
       or jsonb_typeof(f->'heartbeat_seconds') is distinct from 'number'
       or jsonb_typeof(f->'report_seconds') not in ('number','null')
       or not exists(select from public.device_capabilities where device_id=did and capability='config')
       or (f->>'report_seconds' is not null and not exists(
           select from public.device_capabilities where device_id=did and capability='telemetry')) then
      return jsonb_build_object('error','INVALID');
    end if;
    select coalesce(max(k.version),0)+1 into config_version from public.device_configs k where k.device_id=did;
    insert into public.device_configs(workspace_id,device_id,version,heartbeat_seconds,report_seconds,timezone)
      values(space,did,config_version,(f->>'heartbeat_seconds')::integer,(f->>'report_seconds')::integer,f->>'timezone');
  elsif op='archive' then
    update public.device_capabilities set allowed=false where workspace_id=space and device_id=did and allowed;
  end if;

  if pid is not null then
    if op='unlink' then
      update public.relationships set archived_at=now()
        where workspace_id=space and source_id=pid and target_id=did and type=edge and archived_at is null;
      if not found then return jsonb_build_object('error','MISSING'); end if;
    else
      insert into public.relationships(workspace_id,source_id,target_id,type)
        values(space,pid,did,edge) on conflict(workspace_id,source_id,target_id,type)
        do update set archived_at=null where public.relationships.archived_at is not null;
      if not found then return jsonb_build_object('error','ALREADY_LINKED'); end if;
    end if;
    update public.projects set revision=revision+1 where workspace_id=space and id=pid;
  elsif op in ('archive','restore','update') then
    if op<>'update' then
      update public.entities set archived_at=case when op='archive' then now() end
        where workspace_id=space and id=did;
    end if;
    update public.projects set revision=revision+1 where workspace_id=space and id in
      (select source_id from public.relationships where workspace_id=space and target_id=did and type=edge);
  end if;

  version:=coalesce(version,0)+1;
  if op<>'create' then
    update public.devices set revision=version where workspace_id=space and id=did;
  end if;
  verb:=case when op='policy' then 'permissions' when op in ('link','unlink') then op||'ed' else op||'d' end;
  result:=jsonb_build_object('id',did,'revision',version,'replayed',false);
  insert into public.events(workspace_id,project_id,source,type,correlation_id,payload)
    values(space,pid,'devices','device.'||verb,request_key,
      jsonb_build_object('subject_id',did,'fingerprint',fingerprint,'result',result));
  return result;
exception when integrity_constraint_violation or data_exception then
  return jsonb_build_object('error','INVALID');
end $$;
revoke all on function public.change_device(jsonb) from public,anon;
grant execute on function public.change_device(jsonb) to authenticated;

-- Show a recent visible registration without suggesting that it is connected.
alter function public.foundation_snapshot() rename to foundation_before_devices;
create function public.foundation_snapshot() returns jsonb language sql stable security invoker set search_path='' as $$
  select public.foundation_before_devices() || jsonb_build_object('latestDevice',(
    select jsonb_build_object('id',d.id,'name',d.name)
    from public.devices d join public.visible_objects o on o.id=d.id and o.kind='device'
    order by d.created_at desc,d.id desc limit 1))
$$;
revoke all on function public.foundation_snapshot() from public,anon;
grant execute on function public.foundation_snapshot() to authenticated;

commit;
