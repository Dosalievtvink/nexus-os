begin;

-- The JSON payload stays backwards compatible. Enforce actual entity references,
-- excluding project milestones and manual resources (they have their own parent FK).
alter table public.events
  add column subject_entity uuid generated always as (
    case when source in ('gateway','devices','graph','inventory','directory','notifications')
      or (source='projects' and type not like 'resource.%' and type not like 'milestone.%')
    then (payload->>'subject_id')::uuid end) stored,
  add column target_entity uuid generated always as (
    case when source in ('graph','devices') then (payload->>'target_id')::uuid end) stored,
  add foreign key(workspace_id,subject_entity) references public.entities(workspace_id,id),
  add foreign key(workspace_id,target_entity) references public.entities(workspace_id,id);
create index event_subject_history on public.events(workspace_id,subject_entity,created_at desc)
  where subject_entity is not null;
create index event_target_history on public.events(workspace_id,target_entity) where target_entity is not null;

create function nexus_link.inbox_action() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into public.events(workspace_id,source,type,correlation_id,payload)
    select new.workspace_id,'notifications',case when new.read_at is null then 'notification.unread'
        else 'notification.read' end,e.correlation_id,
      jsonb_build_object('subject_id',e.subject_entity,'notification_id',new.id)
    from public.events e where e.workspace_id=new.workspace_id and e.id=new.event_id;
  return new;
end $$;
revoke all on function nexus_link.inbox_action() from public,anon,authenticated;
create trigger inbox_action after update of read_at on public.notifications
  for each row when (old.read_at is distinct from new.read_at) execute function nexus_link.inbox_action();

create or replace view public.domain_interactions with (security_invoker=true) as
with subjects as (
  select ev.workspace_id,ev.id,ev.created_at,ev.correlation_id,ev.source,ev.type action,ev.project_id,
    e.id subject_id,e.kind,
    case when ev.source='devices' and ev.type like 'device.component.%'
      then ev.target_entity end component_id,
    case
      when ev.source='devices' and ev.type like 'device.component.%' then 'uses'
      when e.kind='device' then 'contains'
      when e.kind='task' then 'belongs_to'
      when e.kind='contact' then 'related_to'
      when e.kind='document' then 'documented_by'
      when e.kind='component' and ev.source='inventory' then 'assigned_to'
      when e.kind='component' then 'uses'
    end relation
  from public.events ev
  left join public.entities e on e.workspace_id=ev.workspace_id and e.id=ev.subject_entity
  where ev.source in ('projects','directory','inventory','devices')
), directed as (
  select *,
    case when relation in ('uses','related_to','documented_by','contains') and project_id is not null
      then project_id else coalesce(subject_id,project_id) end src,
    case when component_id is not null then component_id
         when relation in ('uses','related_to','documented_by','contains') and project_id is not null then subject_id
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

create or replace view public.interactions with(security_invoker=true) as
select * from public.domain_interactions
union all
select e.workspace_id,e.id,e.created_at,e.correlation_id,e.source,e.type,'success',
  s.id,t.id,e.payload->>'relation'
from public.events e
join public.interaction_objects s on s.workspace_id=e.workspace_id and s.id=e.subject_entity
join public.interaction_objects t on t.workspace_id=e.workspace_id and t.id=e.target_entity
where e.source='graph'
union all
select e.workspace_id,e.id,e.created_at,e.correlation_id,e.source,e.type,
  case when e.type in ('device.command.queued','device.command.published','device.command.accepted') then 'pending'
    when e.type like 'device.command.%' and e.type<>'device.command.completed' then 'failed'
    else 'success' end,
  d.id,null,null
from public.events e join public.devices d on d.workspace_id=e.workspace_id and d.id=e.subject_entity
where e.source='gateway'
union all
select e.workspace_id,e.id,e.created_at,e.correlation_id,e.source,e.type,'success',
  coalesce(e.subject_entity,e.workspace_id),null,null
from public.events e where e.source in ('core','settings','notifications');

create or replace function public.activity_page(stream text, filters jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  with objects as (
    select * from public.interaction_objects
    union all select id,id,'workspace','NEXUS OS',null,false from public.workspaces
  ), feed as (
    select id,workspace_id,created_at,source_entity_id,target_entity_id,relationship_type,
      action,source,correlation_id,status,false hidden
    from public.interactions where stream='interactions'
    union all
    select id,workspace_id,created_at,source_id,target_id,type,
      null,null,null,null,archived_at is not null
    from public.relationships where stream='relationships'
  ), args as (
    select (filters->>'entityId')::uuid entity_id,(filters->>'correlationId')::uuid chain,
      (filters->>'after')::uuid cursor_id,filters->>'q' term
  ), matched as (
    select f.*,to_jsonb(s)-'workspace_id' origin,to_jsonb(t)-'workspace_id' destination,
      (f.hidden or s.archived or coalesce(t.archived,false)) inactive, a.chain is not null ascending_time
    from feed f join objects s on s.id=f.source_entity_id and s.workspace_id=f.workspace_id
    cross join args a
    left join objects t on t.id=f.target_entity_id and t.workspace_id=f.workspace_id
    left join feed cursor_row on cursor_row.id=a.cursor_id and cursor_row.workspace_id=f.workspace_id
    where (f.target_entity_id is null or t.id is not null)
      and (stream='interactions' or filters->>'includeArchived'='1' or
        (not f.hidden and not s.archived and not t.archived))
      and (a.entity_id is null or a.entity_id in (s.id,t.id) or
        (f.source in ('gateway','notifications') and exists(
          select from public.relationships r join public.visible_objects p on p.id=r.source_id
          join public.visible_objects node on node.id=r.target_id
          where r.workspace_id=f.workspace_id and r.source_id=a.entity_id and r.target_id=s.id
            and r.type='contains' and r.archived_at is null)))
      and (a.chain is null or f.correlation_id=a.chain)
      and (filters->>'id' is null or f.id=(filters->>'id')::uuid)
      and (filters->>'source' is null or f.source=filters->>'source')
      and (a.term is null or strpos(lower(concat_ws(' ',s.title,t.title,f.action,f.relationship_type,
        f.correlation_id::text)),lower(a.term))>0 or (filters->'actions') ? f.action)
      and (a.cursor_id is null or case when a.chain is not null
        then (f.created_at,f.id)>(cursor_row.created_at,cursor_row.id)
        else (f.created_at,f.id)<(cursor_row.created_at,cursor_row.id) end)
    order by case when a.chain is not null then f.created_at end,
      case when a.chain is not null then f.id end,f.created_at desc,f.id desc
    limit 31
  )
  select case when exists(select from public.workspaces) then coalesce(jsonb_agg(
    jsonb_build_object('id',id,'timestamp',created_at,'origin',origin,'destination',destination,
      'relationshipType',relationship_type) ||
    case when source='devices' and action like 'device.component.%' then
      (select jsonb_build_object('previousQuantity',ev.payload->'previous_quantity','quantity',ev.payload->'quantity')
         from public.events ev where ev.id=matched.id and ev.workspace_id=matched.workspace_id)
    else '{}'::jsonb end ||
    case when stream='interactions' then jsonb_build_object('source',source,'action',action,
      'correlationId',correlation_id,'status',status)
    else jsonb_build_object('hidden',hidden,'inactive',inactive) end
    order by case when ascending_time then created_at end,case when ascending_time then id end,
      created_at desc,id desc),'[]'::jsonb) end from matched
$$;

create or replace function public.explore_page(section text,filters jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  cursor_id uuid:=(filters->>'after')::uuid;
  term text:=lower(btrim(filters->>'q'));
  result jsonb;
begin
  if not exists(select from public.workspaces) then return null; end if;
  if section='graph' then
    with visible as (select * from public.visible_objects),
    page as (
      select v.id,(to_jsonb(v)-'workspace_id')||jsonb_build_object(
        'revision',coalesce(g.revision,0),'x',g.x,'y',g.y,'edges',coalesce((
          select jsonb_agg(jsonb_build_object('id',r.id,'target',r.target_id,'type',r.type) order by r.id)
          from public.relationships r join visible t on t.id=r.target_id
          where r.source_id=v.id and r.workspace_id=v.workspace_id and r.archived_at is null),'[]'::jsonb)) item
      from visible v left join public.graph_state g on g.entity_id=v.id
      where cursor_id is null or v.id>cursor_id order by v.id limit 51
    ) select jsonb_agg(item order by id) into result from page;
  elsif section='timeline' then
    with page as (
      select v.* from public.visible_events v
      where (filters->>'projectId' is null or exists(
        select from public.projects p where p.id=(filters->>'projectId')::uuid
          and p.workspace_id=v.workspace_id and (p.id in (v.project_id,(v.origin->>'id')::uuid,
            (v.destination->>'id')::uuid,(v.destination->>'project_id')::uuid)
            or (v.source in ('gateway','notifications') and exists(
              select from public.relationships r join public.visible_objects o on o.id=r.source_id
              where r.workspace_id=p.workspace_id and r.source_id=p.id and r.type='contains'
              and r.target_id=(v.origin->>'id')::uuid and r.archived_at is null)))))
        and (filters->>'id' is null or v.id=(filters->>'id')::uuid)
        and (cursor_id is null or (v.created_at,v.id)<(select e.created_at,e.id from public.events e where e.id=cursor_id))
      order by v.created_at desc,v.id desc limit 51
    ) select jsonb_agg(to_jsonb(p)-'workspace_id'-'project_id' order by created_at desc,id desc) into result from page p;
  elsif section='search' and length(term) between 1 and 100 then
    with hits as (
      select o.id,0 bucket,jsonb_build_object('id',o.id,'object',to_jsonb(o)-'workspace_id') item
      from public.visible_objects o
      left join public.projects p on p.id=o.id
      left join public.components c on c.id=o.id
      left join public.tasks t on t.id=o.id
      left join public.directory_cards d on d.id=o.id
      where strpos(lower(concat_ws(' ',o.title,p.category,p.description,t.description,c.model,c.category,
        c.manufacturer,c.specs,c.notes,d.category,d.folder,array_to_string(d.tags,' '),d.organization,d.position,
        d.email,d.phone,d.notes)),term)>0
      union all
      select v.id,1,jsonb_build_object('id',v.id,'action',v.action,'timestamp',v.created_at,
        'title',coalesce(v.origin->>'title',v.destination->>'title'))
      from public.visible_events v where (filters->'actions') ? v.action or
        strpos(lower(concat_ws(' ',v.action,v.origin->>'title',v.destination->>'title')),term)>0
    ), page as (
      select * from hits where cursor_id is null or (bucket,id)>(select h.bucket,h.id from hits h where h.id=cursor_id)
      order by bucket,id limit 21
    ) select jsonb_agg(item order by bucket,id) into result from page;
  end if;
  return coalesce(result,'[]'::jsonb);
end $$;

alter table public.devices
  add column rssi_min integer check(rssi_min between -127 and 0),
  add column heap_min bigint check(heap_min between 0 and 4294967295),
  add column last_heap bigint,
  add column alarm boolean not null default false;

create function public.set_thresholds(command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  space uuid;
  d public.devices;
  prior jsonb;
  result jsonb;
  key uuid:=(command->>'request_id')::uuid;
begin
  select w.id into space from public.workspaces w join public.profiles p on p.id=w.owner_id
    where p.id=auth.uid() and p.active and auth.jwt()->>'aal'='aal2' for update of w;
  if space is null then return jsonb_build_object('error','DENIED'); end if;
  if key is null or substr(key::text,15,1)<>'4' or command->>'action' is distinct from 'limits'
     or not (command ?& array['rssi_min','heap_min'])
     or command-array['id','revision','action','request_id','rssi_min','heap_min']<>'{}'
     or jsonb_typeof(command->'rssi_min') not in ('number','null')
     or jsonb_typeof(command->'heap_min') not in ('number','null') then
    return jsonb_build_object('error','INVALID');
  end if;
  select payload into prior from public.events where workspace_id=space and source='devices' and correlation_id=key;
  if found then
    if prior->'limits' is distinct from command then return jsonb_build_object('error','KEY_REUSED'); end if;
    return prior->'result'||jsonb_build_object('replayed',true);
  end if;
  select * into d from public.devices where workspace_id=space and id=(command->>'id')::uuid for update;
  if not found then return jsonb_build_object('error','MISSING'); end if;
  if d.revision is distinct from (command->>'revision')::integer then
    return jsonb_build_object('error','DEVICE_CONFLICT');
  end if;
  if not exists(select from public.entities where id=d.id and archived_at is null) then
    return jsonb_build_object('error','ARCHIVED');
  end if;
  update public.devices set rssi_min=(command->>'rssi_min')::integer,heap_min=(command->>'heap_min')::bigint,
    revision=revision+1 where id=d.id;
  result:=jsonb_build_object('id',d.id,'revision',d.revision+1,'replayed',false);
  insert into public.events(workspace_id,type,source,correlation_id,payload)
    values(space,'device.threshold.updated','devices',key,jsonb_build_object('subject_id',d.id,'limits',command,
      'fingerprint',encode(sha256(convert_to(command::text,'UTF8')),'hex'),'result',result));
  return result;
exception when integrity_constraint_violation or data_exception then
  return jsonb_build_object('error','INVALID');
end $$;

-- Only a newer sample changes the live state. Re-evaluate limits on the next report.
create function nexus_link.check_alarm() returns trigger language plpgsql set search_path='' as $$
begin
  if new.measured_at is null then new.last_heap:=null; return new; end if;
  if new.measured_at is not distinct from old.measured_at then return new; end if;
  select free_heap into new.last_heap from public.telemetry
    where device_id=new.id and measured_at=new.measured_at order by received_at desc limit 1;
  new.alarm:=coalesce(new.rssi<new.rssi_min,false) or coalesce(new.last_heap<new.heap_min,false);
  if new.alarm<>old.alarm then
    insert into public.events(workspace_id,type,source,payload)
      values(new.workspace_id,case when new.alarm then 'device.threshold.critical' else 'device.threshold.normal' end,
      'gateway',jsonb_build_object('subject_id',new.id,'rssi',new.rssi,'freeHeap',new.last_heap,
        'rssi_min',new.rssi_min,'heap_min',new.heap_min,'measuredAt',new.measured_at));
  end if;
  return new;
end $$;
revoke all on function nexus_link.check_alarm() from public,anon,authenticated;
create trigger threshold_state before update of measured_at on public.devices
  for each row execute function nexus_link.check_alarm();

create function public.scada_page(selected uuid,hours integer) returns jsonb
language sql stable security invoker set search_path='' as $$
  with samples as (
    select measured_at,rssi,free_heap from public.telemetry
    where hours in (1,24,168) and device_id=selected and measured_at>=now()-make_interval(hours=>hours)
  ), bins as (
    select date_bin(make_interval(secs=>30*hours),measured_at,'2000-01-01 UTC') bucket,
      count(*) n,min(rssi) lo,round(avg(rssi),1) avg,max(rssi) hi,
      min(free_heap) low,round(avg(free_heap)) mean,max(free_heap) high
    from samples group by 1
  )
  select case when exists(select from public.workspaces) then case
    when not exists(select from public.devices where id=selected) then jsonb_build_object('error','MISSING')
    when hours not in (1,24,168) then jsonb_build_object('error','INVALID')
    else jsonb_build_object('count',count(*),'lo',min(rssi),'avg',round(avg(rssi),1),'hi',max(rssi),
      'low',min(free_heap),'mean',round(avg(free_heap)),'high',max(free_heap),
      'points',coalesce((select jsonb_agg(to_jsonb(b) order by bucket) from bins b),'[]'::jsonb),
      'latest',coalesce((select jsonb_agg(to_jsonb(m) order by measured_at desc)
        from (select * from samples order by measured_at desc limit 20) m),'[]'::jsonb))
    end end from samples
$$;
revoke all on function public.scada_page(uuid,integer),public.set_thresholds(jsonb) from public,anon;
grant execute on function public.scada_page(uuid,integer),public.set_thresholds(jsonb) to authenticated;

-- The same outbox, owner policy, rate limit, command TTL and delivery state apply to displays.
alter table public.device_commands add column screen jsonb,
  add column screen_revision integer check(screen_revision>0),
  add check((screen is null)=(screen_revision is null));
create unique index screen_history on public.device_commands(device_id,screen_revision desc) where screen_revision is not null;
create or replace view public.command_status with(security_invoker=true) as
  select id as "commandId",device_id as "deviceId",created_at as "createdAt",expires_at as "expiresAt",attempts,
    case when status in ('queued','published','accepted') and expires_at<=now()
      then case when attempts=0 then 'expired' else 'timed_out' end else status end status,
    case when screen is null then 'device.ping' else 'display.apply' end as type,screen_revision as revision
  from public.device_commands;

create or replace function public.enqueue_command(target uuid,request_key uuid,screen jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  space uuid;
  prior public.device_commands;
  command_id uuid;
begin
  select w.id into space from public.workspaces w join public.profiles p on p.id=w.owner_id
    where p.id=auth.uid() and p.active and auth.jwt()->>'aal'='aal2' for update of w;
  if space is null then return jsonb_build_object('error','DENIED'); end if;
  if screen is not null and (
    jsonb_typeof(screen) is distinct from 'object' or
    not (screen ?& array['mode','brightness','interval','animation','text','timezone']) or
    screen-array['mode','brightness','interval','animation','text','timezone']<>'{}' or
    coalesce(screen->>'mode','') not in ('clock','system','telemetry','message','cycle','sleep') or
    coalesce(screen->>'timezone','') not in ('Asia/Bishkek','Asia/Almaty','Europe/Moscow','UTC') or
    jsonb_typeof(screen->'brightness') is distinct from 'number' or
    (screen->>'brightness')::integer not between 1 and 100 or
    jsonb_typeof(screen->'interval') is distinct from 'number' or
    (screen->>'interval')::integer not between 1 and 60 or
    jsonb_typeof(screen->'animation') is distinct from 'boolean' or
    jsonb_typeof(screen->'text') is distinct from 'string' or
    screen->>'text' !~ '^[ -~А-Яа-яЁё]{0,40}$' or
    (screen->>'mode'='message')<>(btrim(screen->>'text')<>'') or
    (screen->>'mode'<>'message' and screen->>'text'<>'')
  ) then return jsonb_build_object('error','INVALID'); end if;
  if request_key is null or substr(request_key::text,15,1)<>'4' then return jsonb_build_object('error','INVALID'); end if;
  select * into prior from public.device_commands where workspace_id=space and request_id=request_key;
  if found then
    if prior.device_id<>target or prior.screen is distinct from screen then return jsonb_build_object('error','KEY_REUSED'); end if;
    command_id:=prior.id;
  else
    if not exists(select from public.devices where workspace_id=space and id=target) then
      return jsonb_build_object('error','MISSING');
    end if;
    if not (nexus_link.permits(target,'command') and nexus_link.permits(target,'ack')
       and (screen is null or nexus_link.permits(target,'display'))) then
      return jsonb_build_object('error','DENIED');
    end if;
    if exists(select from public.device_commands where device_id=target and
        (created_at>now()-interval '5 seconds' or (expires_at>now() and status in ('queued','published','accepted')))) then
      return jsonb_build_object('error','LIMIT');
    end if;
    insert into public.device_commands(workspace_id,device_id,request_id,screen,screen_revision)
      values(space,target,request_key,screen,case when screen is not null then
        (select coalesce(max(c.screen_revision),0)+1 from public.device_commands c where c.device_id=target) end) returning id into command_id;
  end if;
  return (select to_jsonb(c) from public.command_status c where c."commandId"=command_id);
exception when data_exception then return jsonb_build_object('error','INVALID');
end $$;
create or replace function public.enqueue_ping(target uuid,request_key uuid) returns jsonb
language sql security invoker set search_path='' as $$
  select public.enqueue_command(target,request_key,null)
$$;
revoke all on function public.enqueue_command(uuid,uuid,jsonb) from public,anon;
grant execute on function public.enqueue_command(uuid,uuid,jsonb) to authenticated;

create or replace function nexus_link.log_command() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' or new.status is distinct from old.status then
    insert into public.events(workspace_id,type,source,correlation_id,payload)
    values(new.workspace_id,case when new.screen is null then 'device.command.' else 'display.' end||new.status,'gateway',new.id,
      jsonb_build_object('subject_id',new.device_id,'command_id',new.id));
  end if;
  return new;
end $$;

create or replace function nexus_link.revoke_access() returns trigger language plpgsql set search_path='' as $$
begin
  if not nexus_link.permits(new.id,'status') then
    new.session_id:=null;
    new.connection:='unknown';
  end if;
  if not (nexus_link.permits(new.id,'command') and nexus_link.permits(new.id,'ack')) then
    update public.device_commands set status=case
      when expires_at>clock_timestamp() then 'cancelled'
      when attempts=0 then 'expired' else 'timed_out' end
      where device_id=new.id and status in ('queued','published','accepted');
  end if;
  if not nexus_link.permits(new.id,'display') then
    update public.device_commands set status='cancelled' where device_id=new.id and screen is not null
      and status in ('queued','published','accepted') and expires_at>clock_timestamp();
  end if;
  return new;
end $$;

create or replace function nexus_link.claim() returns jsonb language plpgsql security definer set search_path='' as $$
declare
  space uuid:=nexus_link.space();
  job public.device_commands;
begin
  if space is null then raise insufficient_privilege; end if;
  select * into job from public.device_commands c
    where c.workspace_id=space and c.status in ('queued','published') and c.attempts<3
      and c.expires_at>clock_timestamp() and c.retry_at<=clock_timestamp()
      and nexus_link.permits(c.device_id,'command') and nexus_link.permits(c.device_id,'ack')
      and (c.screen is null or nexus_link.permits(c.device_id,'display'))
    order by c.retry_at,c.id limit 1 for update skip locked;
  if not found then return null; end if;
  update public.device_commands set attempts=attempts+1,
    retry_at=clock_timestamp()+interval '3 seconds'*(1<<attempts) where id=job.id;
  return jsonb_build_object('schemaVersion',1,'type',case when job.screen is null then 'device.ping' else 'display.apply' end,'commandId',job.id,'deviceId',job.device_id,
    'timestamp',to_char(job.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'expiresAt',to_char(job.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'payload',coalesce(job.screen||jsonb_build_object('revision',job.screen_revision),'{}'::jsonb));
end $$;

create or replace function nexus_link.receive(channel text,body jsonb) returns text
language plpgsql security definer set search_path='' as $$
declare
  space uuid:=nexus_link.space();
  did uuid:=(body->>'deviceId')::uuid;
  mid uuid:=(body->>'messageId')::uuid;
  sid uuid:=(body->>'sessionId')::uuid;
  stamp timestamptz:=(body->>'timestamp')::timestamptz;
  received timestamptz:=clock_timestamp();
  heartbeat integer:=(body->>'heartbeatSeconds')::integer;
  d public.devices;
  action text;
begin
  if space is null or channel is null or channel not in ('status','telemetry','events','ack') then return 'denied'; end if;
  if mid is null or stamp is null or not isfinite(stamp) or body->'schemaVersion' is distinct from '1'::jsonb
    or octet_length(body::text)>4096 then return 'invalid'; end if;
  select * into d from public.devices where id=did and workspace_id=space for update;
  if not found or not nexus_link.permits(did,channel) then return 'denied'; end if;
  if stamp>received+interval '10 seconds' or (stamp<received-interval '2 minutes'
      and not (channel='status' and body->'online' is not distinct from 'false'::jsonb)) then return 'stale'; end if;

  if channel='telemetry' then
    if sid is null or sid is distinct from d.session_id or d.connection<>'online'
      or not nexus_link.permits(did,'status') or body->'online' is distinct from 'true'::jsonb
      or d.last_seen_at+interval '3 seconds'*d.heartbeat_seconds<=received then return 'stale'; end if;
    -- Keep state changes even when a client posts more often than the Free profile.
    if stamp>=d.measured_at and stamp<d.measured_at+interval '30 seconds'
      and d.alarm=(coalesce((body->>'rssi')::integer<d.rssi_min,false)
         or coalesce((body->>'freeHeap')::bigint<d.heap_min,false)) then
      if exists(select from public.telemetry where device_id=did and message_id=mid) then return 'duplicate'; end if;
      return 'sampled';
    end if;
    insert into public.telemetry(workspace_id,device_id,message_id,measured_at,received_at,rssi,uptime_seconds,
      free_heap,firmware,display_mode)
      values(space,did,mid,stamp,received,(body->>'rssi')::integer,(body->>'uptimeSeconds')::bigint,
        (body->>'freeHeap')::bigint,body->>'firmwareVersion',body->>'displayMode')
      on conflict(device_id,message_id) do nothing;
    if not found then return 'duplicate'; end if;
    if d.measured_at is null or stamp>d.measured_at then
      update public.devices set measured_at=stamp,rssi=(body->>'rssi')::integer,
        uptime_seconds=(body->>'uptimeSeconds')::bigint,reported_firmware=body->>'firmwareVersion' where id=did;
    end if;
    return 'stored';
  end if;

  if channel='status' then
    if heartbeat is null or heartbeat not between 5 and 3600 or sid is null or
      jsonb_typeof(body->'online') is distinct from 'boolean' then return 'invalid'; end if;
    if (body->>'online')::boolean then
      if stamp<=d.status_at or (d.session_id=sid and d.connection='offline')
        or stamp+heartbeat*interval '3 seconds'<=received then return 'stale'; end if;
    elsif sid is distinct from d.session_id or d.connection<>'online' then return 'stale';
    end if;
  elsif channel='events' then
    if coalesce(body->>'code','') not in ('boot','clock.synced','sensor.error','display.error') then return 'invalid'; end if;
  elsif channel='ack' then
    if coalesce(body->>'status','') not in ('accepted','completed','rejected','failed') then return 'invalid'; end if;
    if not exists(select from public.device_commands where id=(body->>'commandId')::uuid
      and device_id=did and workspace_id=space and attempts>0
      and screen_revision is not distinct from (body->>'revision')::integer) then return 'denied'; end if;
  end if;

  insert into nexus_link.receipts(device_id,message_id) values(did,mid) on conflict do nothing;
  if not found then return 'duplicate'; end if;

  if channel='status' then
    if (body->>'online')::boolean then
      if d.connection<>'online' or sid is distinct from d.session_id then action:='device.connected'; end if;
      update public.devices set connection='online',session_id=sid,status_at=stamp,last_seen_at=received,
        heartbeat_seconds=heartbeat,
        rssi=case when session_id=sid then rssi end,
        uptime_seconds=case when session_id=sid then uptime_seconds end,
        measured_at=case when session_id=sid then measured_at end,
        reported_firmware=case when session_id=sid then reported_firmware end
        where id=did;
    else
      -- LWT timestamp is fixed at CONNECT. Only the current session can close itself.
      update public.devices set connection='offline' where id=did;
      action:='device.disconnected';
    end if;
  elsif channel='events' then
    action:='device.'||(body->>'code');
  else
    update public.device_commands set status=body->>'status'
      where id=(body->>'commandId')::uuid and device_id=did and workspace_id=space
        and status in ('queued','published','accepted') and status<>body->>'status' and expires_at>received;
    if not found then
      if exists(select from public.device_commands where id=(body->>'commandId')::uuid
        and expires_at<=received and status in ('published','accepted','timed_out','queued')) then
        insert into public.events(workspace_id,type,source,correlation_id,payload)
          values(space,'device.command.late','gateway',(body->>'commandId')::uuid,jsonb_build_object('subject_id',did,'command_id',body->>'commandId'));
      end if;
      return 'ignored';
    end if;
  end if;
  if action is not null then
    insert into public.events(workspace_id,type,source,payload)
      values(space,action,'gateway',jsonb_build_object('subject_id',did));
  end if;
  return 'stored';
exception when data_exception or integrity_constraint_violation then
  return 'invalid';
end $$;

create or replace function public.device_page(selected uuid default null, after_id uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with devices as (
    select c.*,e.archived_at from public.devices c join public.entities e on c.id=e.id
    where (selected is null or c.id=selected) and (after_id is null or c.id>after_id)
    order by c.id limit 41
  )
  select case when exists(select from public.workspaces) then coalesce(jsonb_agg(
    (to_jsonb(c)-'workspace_id'-'session_id') || jsonb_build_object(
      'connection',case when c.connection='online' and (not public.gateway_online()
          or c.last_seen_at+3*c.heartbeat_seconds*interval '1 second'<=now()) then 'stale' else c.connection end,
      'gateway_online',public.gateway_online(),
      'screens',case when selected is not null then coalesce((select jsonb_agg(
        to_jsonb(st)||jsonb_build_object('screen',q.screen) order by q.screen_revision desc)
        from (select id,screen,screen_revision from public.device_commands where device_id=c.id
          and screen_revision is not null order by screen_revision desc limit 10) q
          join public.command_status st on st."commandId"=q.id),'[]'::jsonb) else '[]'::jsonb end,
      'last_command',case when selected is not null then
        (select to_jsonb(j) from public.command_status j where j."deviceId"=selected order by j."createdAt" desc limit 1) end,
      'parts',case when selected is null then '[]'::jsonb else coalesce((
        select jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'quantity',r.quantity,
          'available',(select sum(b.available) from public.batch_balance b where b.component_id=m.id))
          order by m.name,m.id)
        from public.relationships r join public.components m on m.id=r.target_id
        where r.source_id=c.id and r.type='uses' and r.quantity is not null and r.archived_at is null),'[]'::jsonb) end,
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
          where ev.workspace_id=c.workspace_id and ev.source in ('devices','projects','gateway')
            and ev.payload->>'subject_id'=c.id::text order by ev.created_at desc,ev.id desc limit 50
        ) h),'[]'::jsonb) end
    ) order by c.id),'[]'::jsonb) end from devices c
$$;

commit;
