begin;

alter table public.relationships add column quantity integer
  check (quantity is null or (type='uses' and quantity between 1 and 1000000));

create or replace function public.change_device(command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  op text:=command->>'action';
  f jsonb:=command->'fields';
  space uuid;
  pid uuid;
  cid uuid;
  previous_quantity integer;
  next_quantity integer;
  extra jsonb:='{}';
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
  if op is null or op not in ('create','update','link','unlink','archive','restore','configure','policy','component.set','component.remove') or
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
  elsif op in ('component.set','component.remove') then
    if command - array['action','id','revision','request_id','component_id','quantity'] <> '{}'::jsonb
       or (op='component.remove' and command ? 'quantity')
       or (op='component.set' and (jsonb_typeof(command->'quantity') is distinct from 'number'
         or command->>'quantity' !~ '^[1-9][0-9]{0,6}$' or (command->>'quantity')::integer>1000000)) then
      return jsonb_build_object('error','INVALID');
    end if;
    cid:=(command->>'component_id')::uuid;
    select e.archived_at is not null into archived from public.components c join public.entities e on c.id=e.id
      where c.workspace_id=space and c.id=cid;
    if not found then return jsonb_build_object('error','MISSING'); end if;
    if archived and op='component.set' then return jsonb_build_object('error','ARCHIVED'); end if;

    -- Composition describes the device. Only change_inventory can reserve or issue stock.
    select quantity into previous_quantity from public.relationships
      where workspace_id=space and source_id=did and target_id=cid and type='uses' and archived_at is null;
    if op='component.remove' then
      if not found then return jsonb_build_object('error','MISSING'); end if;
      update public.relationships set archived_at=now()
        where workspace_id=space and source_id=did and target_id=cid and type='uses';
      next_quantity:=0;
      verb:='component.removed';
    else
      next_quantity:=(command->>'quantity')::integer;
      if next_quantity=previous_quantity then return jsonb_build_object('error','ALREADY_LINKED'); end if;
      verb:=case when previous_quantity is null then 'component.added' else 'component.updated' end;
      insert into public.relationships(workspace_id,source_id,target_id,type,quantity)
        values(space,did,cid,'uses',next_quantity)
        on conflict(workspace_id,source_id,target_id,type)
        do update set archived_at=null,quantity=excluded.quantity;
    end if;
    extra:=jsonb_build_object('target_id',cid,'previous_quantity',coalesce(previous_quantity,0),'quantity',next_quantity);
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
  verb:=case when verb is not null then verb when op='policy' then 'permissions' when op in ('link','unlink') then op||'ed' else op||'d' end;
  result:=jsonb_build_object('id',did,'revision',version,'replayed',false);
  insert into public.events(workspace_id,project_id,source,type,correlation_id,payload)
    values(space,pid,'devices','device.'||verb,request_key,
      extra||jsonb_build_object('subject_id',did,'fingerprint',fingerprint,'result',result));
  return result;
exception when integrity_constraint_violation or data_exception then
  return jsonb_build_object('error','INVALID');
end $$;

create or replace view public.domain_interactions with (security_invoker=true) as
with subjects as (
  select ev.workspace_id,ev.id,ev.created_at,ev.correlation_id,ev.source,ev.type action,ev.project_id,
    e.id subject_id,e.kind,
    case when ev.source='devices' and ev.type like 'device.component.%'
      then (ev.payload->>'target_id')::uuid end component_id,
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
  left join public.entities e on e.workspace_id=ev.workspace_id and e.id::text=ev.payload->>'subject_id'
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

create or replace function public.inventory_page(selected uuid default null, after_id uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with page as (
    select c.* from public.components c join public.entities e on e.id=c.id
    where e.archived_at is null and (selected is null or c.id=selected) and (after_id is null or c.id>after_id)
    order by c.id limit 41
  )
  select case when exists(select 1 from public.workspaces) then coalesce(jsonb_agg(
    (to_jsonb(c)-'workspace_id'-'kind'-'created_at'-'updated_at') || jsonb_build_object(
      'reserved',s.reserved,'issued',s.issued,'available',s.available,'known_cost',s.known_cost,'unpriced',s.unpriced,
      'batches',s.batches,
      'allocations',case when selected is null then '[]'::jsonb else coalesce((
        select jsonb_agg(jsonb_build_object('id',a.id,'batch_id',a.batch_id,'project_id',a.project_id,
          'name',p.name,'archived',e.archived_at is not null,'state',a.state,'quantity',a.quantity)
          order by a.created_at desc,a.id)
        from public.component_allocations a join public.projects p on p.id=a.project_id
          join public.entities e on e.id=p.id
        where a.component_id=c.id and a.released_at is null),'[]'::jsonb) end,
      'devices',case when selected is null then '[]'::jsonb else coalesce((
        select jsonb_agg(jsonb_build_object('id',d.id,'name',d.title,'quantity',r.quantity) order by d.title,d.id)
        from public.relationships r join public.visible_objects d on d.id=r.source_id and d.kind='device'
        where r.target_id=c.id and r.type='uses' and r.quantity is not null and r.archived_at is null),'[]'::jsonb) end,
      'links',case when selected is null then '[]'::jsonb else coalesce((
        select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'archived',e.archived_at is not null) order by p.name)
        from public.relationships r join public.projects p on p.id=r.source_id join public.entities e on p.id=e.id
        where r.target_id=c.id and r.type='uses' and r.archived_at is null),'[]'::jsonb) end,
      'history',case when selected is null then '[]'::jsonb else coalesce((
        select jsonb_agg(to_jsonb(h) order by h.created_at desc,h.id desc)
        from (select ev.id,ev.type,ev.created_at,ev.project_id,p.name as project_name,
              ev.payload->>'batch_id' batch_id,(ev.payload->>'quantity')::integer quantity
          from public.events ev left join public.projects p on p.id=ev.project_id
          where ev.workspace_id=c.workspace_id and ev.source='inventory' and ev.payload->>'subject_id'=c.id::text
          order by ev.created_at desc,ev.id desc limit 50) h),'[]'::jsonb) end
    ) order by c.id),'[]'::jsonb) end
  from page c cross join lateral (
    select sum(b.available) available,sum(b.reserved) reserved,sum(b.issued) issued,
      sum(b.quantity*b.unit_cost)::text known_cost,
      coalesce(sum(b.quantity) filter(where b.unit_cost is null),0) unpriced,
      case when selected is null then '[]'::jsonb else coalesce(jsonb_agg(
        (to_jsonb(b)-'workspace_id'-'component_id'-'updated_at'-'created_at')||jsonb_build_object('unit_cost',b.unit_cost::text)
        order by b.purchased_on desc nulls last,b.created_at desc,b.id),'[]'::jsonb) end batches
    from public.batch_balance b where b.component_id=c.id
  ) s
$$;

create or replace function public.activity_page(stream text, filters jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  with feed as (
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
    from feed f join public.interaction_objects s on s.id=f.source_entity_id and s.workspace_id=f.workspace_id
    cross join args a
    left join public.interaction_objects t on t.id=f.target_entity_id and t.workspace_id=f.workspace_id
    left join feed cursor_row on cursor_row.id=a.cursor_id and cursor_row.workspace_id=f.workspace_id
    where (f.target_entity_id is null or t.id is not null)
      and (stream='interactions' or filters->>'includeArchived'='1' or
        (not f.hidden and not s.archived and not t.archived))
      and (a.entity_id is null or a.entity_id in (s.id,t.id))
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

commit;
