begin;

-- No login or credentials are provisioned by this migration. A database operator
-- maps a dedicated LOGIN to exactly one workspace and grants only the four worker RPCs.
create schema nexus_link;
revoke all on schema nexus_link from public,anon,authenticated;
create table nexus_link.bindings(
  principal name primary key,
  workspace_id uuid not null unique references public.workspaces(id)
);
create function nexus_link.space() returns uuid language sql stable security definer set search_path='' as $$
  select w.id from nexus_link.bindings b join public.workspaces w on w.id=b.workspace_id
  join public.profiles p on p.id=w.owner_id where b.principal=session_user and p.active
$$;

alter table public.devices
  add column session_id uuid,
  add column status_at timestamptz,
  add column heartbeat_seconds integer check(heartbeat_seconds between 5 and 3600),
  add column measured_at timestamptz,
  add column reported_firmware text check(length(reported_firmware)<=80);

create table public.gateway_health(
  workspace_id uuid primary key references public.workspaces(id),
  heartbeat_at timestamptz not null
);
create table public.telemetry(
  workspace_id uuid not null,
  device_id uuid not null,
  message_id uuid not null,
  measured_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  rssi integer not null check(rssi between -127 and 0),
  uptime_seconds bigint not null check(uptime_seconds>=0),
  free_heap bigint not null check(free_heap between 0 and 4294967295),
  firmware text not null check(firmware ~ '^[A-Za-z0-9_.+-]{1,80}$'),
  display_mode text not null check(display_mode ~ '^[A-Za-z0-9_.-]{1,32}$'),
  primary key(device_id,message_id),
  foreign key(workspace_id,device_id) references public.devices(workspace_id,id)
);
create index telemetry_time on public.telemetry(device_id,measured_at desc);
create table nexus_link.receipts(
  device_id uuid not null references public.devices(id),
  message_id uuid not null,
  received_at timestamptz not null default clock_timestamp(),
  primary key(device_id,message_id)
);
create index receipt_time on nexus_link.receipts(received_at);

-- Only a read-only diagnostic is dispatchable in v1. No arbitrary topics or payloads.
create table public.device_commands(
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  device_id uuid not null,
  request_id uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '30 seconds',
  status text not null default 'queued' check(status in
    ('queued','published','accepted','completed','failed','rejected','cancelled','expired','timed_out')),
  attempts integer not null default 0 check(attempts between 0 and 3),
  retry_at timestamptz not null default now(),
  unique(workspace_id,request_id),
  foreign key(workspace_id,device_id) references public.devices(workspace_id,id)
);
create index commands_device on public.device_commands(device_id,created_at desc);
create index commands_due on public.device_commands(workspace_id,retry_at)
  where status in ('queued','published','accepted');
do $$
declare t text;
begin
  foreach t in array array['gateway_health','telemetry','device_commands'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy read_own on public.%I for select to authenticated
        using(workspace_id in (select id from public.workspaces))',t);
  end loop;
end $$;

create function nexus_link.log_command() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' or new.status is distinct from old.status then
    insert into public.events(workspace_id,type,source,correlation_id,payload)
    values(new.workspace_id,'device.command.'||new.status,'gateway',new.id,
      jsonb_build_object('subject_id',new.device_id,'command_id',new.id));
  end if;
  return new;
end $$;
create trigger command_state after insert or update of status on public.device_commands
  for each row execute function nexus_link.log_command();

create function nexus_link.permits(did uuid, channel text) returns boolean
language sql stable set search_path='' as $$
  select exists(select from public.device_capabilities c join public.entities e on e.id=c.device_id
    where c.device_id=did and c.capability=channel and c.allowed and e.archived_at is null)
$$;

-- change_device increments the revision after replacing the complete policy.
create function nexus_link.revoke_access() returns trigger language plpgsql set search_path='' as $$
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
  return new;
end $$;
create trigger device_policy before update of revision on public.devices
  for each row execute function nexus_link.revoke_access();

create function public.gateway_online() returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select from public.gateway_health where heartbeat_at>now()-interval '15 seconds')
$$;
alter function public.foundation_snapshot() rename to foundation_before_link;
create function public.foundation_snapshot() returns jsonb language sql stable security invoker set search_path='' as $$
  select public.foundation_before_link()||jsonb_build_object('gatewayOnline',public.gateway_online())
$$;

-- Keep timeouts visible even when the worker itself is down.
create view public.command_status with(security_invoker=true) as
  select id as "commandId",device_id as "deviceId",created_at as "createdAt",expires_at as "expiresAt",attempts,
    case when status in ('queued','published','accepted') and expires_at<=now()
      then case when attempts=0 then 'expired' else 'timed_out' end else status end status
  from public.device_commands;
revoke all on public.command_status from public,anon,authenticated;
grant select on public.command_status to authenticated;
create function public.command_page(selected uuid) returns jsonb language sql stable security invoker set search_path='' as $$
  select case when exists(select from public.workspaces)
    then coalesce((select to_jsonb(c) from public.command_status c where c."commandId"=selected),
      jsonb_build_object('error','MISSING')) end
$$;

create index gateway_history on public.events(workspace_id,(payload->>'subject_id'),created_at desc)
  where source='gateway';

create or replace view public.interactions with(security_invoker=true) as
select * from public.domain_interactions
union all
select e.workspace_id,e.id,e.created_at,e.correlation_id,e.source,e.type,'success',
  s.id,t.id,e.payload->>'relation'
from public.events e
join public.interaction_objects s on s.workspace_id=e.workspace_id and s.id::text=e.payload->>'subject_id'
join public.interaction_objects t on t.workspace_id=e.workspace_id and t.id::text=e.payload->>'target_id'
where e.source='graph'
union all
select e.workspace_id,e.id,e.created_at,e.correlation_id,e.source,e.type,
  case when e.type in ('device.command.queued','device.command.published','device.command.accepted') then 'pending'
    when e.type like 'device.command.%' and e.type<>'device.command.completed' then 'failed'
    else 'success' end,
  d.id,null,null
from public.events e join public.devices d on d.workspace_id=e.workspace_id and d.id::text=e.payload->>'subject_id'
where e.source='gateway';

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
      'last_command',case when selected is not null then
        (select to_jsonb(j) from public.command_status j where j."deviceId"=selected order by j."createdAt" desc limit 1) end,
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

create function public.enqueue_ping(target uuid,request_key uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  space uuid;
  prior public.device_commands;
  command_id uuid;
begin
  select w.id into space from public.workspaces w join public.profiles p on p.id=w.owner_id
    where p.id=auth.uid() and p.active and auth.jwt()->>'aal'='aal2' for update of w;
  if space is null then return jsonb_build_object('error','DENIED'); end if;
  if request_key is null or substr(request_key::text,15,1)<>'4' then return jsonb_build_object('error','INVALID'); end if;
  select * into prior from public.device_commands where workspace_id=space and request_id=request_key;
  if found then
    if prior.device_id<>target then return jsonb_build_object('error','KEY_REUSED'); end if;
    command_id:=prior.id;
  else
    if not exists(select from public.devices where workspace_id=space and id=target) then
      return jsonb_build_object('error','MISSING');
    end if;
    if not (nexus_link.permits(target,'command') and nexus_link.permits(target,'ack')) then
      return jsonb_build_object('error','DENIED');
    end if;
    if exists(select from public.device_commands where device_id=target and
        (created_at>now()-interval '5 seconds' or (expires_at>now() and status in ('queued','published','accepted')))) then
      return jsonb_build_object('error','LIMIT');
    end if;
    insert into public.device_commands(workspace_id,device_id,request_id)
      values(space,target,request_key) returning id into command_id;
  end if;
  return (select to_jsonb(c) from public.command_status c where c."commandId"=command_id);
end $$;

revoke all on function public.gateway_online(),public.foundation_snapshot(),public.device_page(uuid,uuid),
  public.command_page(uuid),public.enqueue_ping(uuid,uuid) from public,anon;
grant execute on function public.gateway_online(),public.foundation_snapshot(),public.device_page(uuid,uuid),
  public.command_page(uuid),public.enqueue_ping(uuid,uuid) to authenticated;

-- Four calls for the dedicated, explicitly mapped PostgreSQL login.
create function nexus_link.poll(ready boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare space uuid:=nexus_link.space();
begin
  if space is null then raise insufficient_privilege; end if;
  if ready then
    insert into public.gateway_health(workspace_id,heartbeat_at) values(space,clock_timestamp())
      on conflict(workspace_id) do update set heartbeat_at=excluded.heartbeat_at;
  else
    delete from public.gateway_health where workspace_id=space;
  end if;
  update public.device_commands set status=case when attempts=0 then 'expired' else 'timed_out' end
    where workspace_id=space and status in ('queued','published','accepted') and expires_at<=now();
  delete from nexus_link.receipts r using public.devices d
    where r.received_at<now()-interval '1 day' and r.device_id=d.id and d.workspace_id=space;
  return coalesce((select jsonb_agg(jsonb_build_object('deviceId',c.device_id,'channel',c.capability)
      order by c.device_id,c.capability)
    from public.device_capabilities c join public.entities e on e.id=c.device_id
    where c.workspace_id=space and c.allowed and e.archived_at is null
      and c.capability in ('status','telemetry','events','ack')),'[]'::jsonb);
end $$;

create function nexus_link.claim() returns jsonb language plpgsql security definer set search_path='' as $$
declare
  space uuid:=nexus_link.space();
  job public.device_commands;
begin
  if space is null then raise insufficient_privilege; end if;
  select * into job from public.device_commands c
    where c.workspace_id=space and c.status in ('queued','published') and c.attempts<3
      and c.expires_at>clock_timestamp() and c.retry_at<=clock_timestamp()
      and nexus_link.permits(c.device_id,'command') and nexus_link.permits(c.device_id,'ack')
    order by c.retry_at,c.id limit 1 for update skip locked;
  if not found then return null; end if;
  update public.device_commands set attempts=attempts+1,
    retry_at=clock_timestamp()+interval '3 seconds'*(1<<attempts) where id=job.id;
  return jsonb_build_object('schemaVersion',1,'type','device.ping','commandId',job.id,'deviceId',job.device_id,
    'timestamp',to_char(job.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'expiresAt',to_char(job.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'payload','{}'::jsonb);
end $$;

create function nexus_link.published(command_id uuid) returns void language sql security definer set search_path='' as $$
  update public.device_commands set status='published' where id=command_id and workspace_id=nexus_link.space()
    and attempts>0 and status='queued' and expires_at>clock_timestamp()
$$;

create function nexus_link.receive(channel text,body jsonb) returns text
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
      and device_id=did and workspace_id=space and attempts>0) then return 'denied'; end if;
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

revoke all on all tables in schema nexus_link from public,anon,authenticated;
revoke all on all functions in schema nexus_link from public,anon,authenticated;

commit;
