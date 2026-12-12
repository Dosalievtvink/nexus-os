begin;

alter table public.components
  add constraint component_space unique(workspace_id,id),
  add column revision integer not null default 1 check (revision>0),
  add column model text not null default '' check(length(model)<=120 and model !~ '[[:cntrl:]]'),
  add column manufacturer text not null default '' check(length(manufacturer)<=120 and manufacturer !~ '[[:cntrl:]]'),
  add column category text not null default '' check(length(category)<=64 and category !~ '[[:cntrl:]]'),
  add column specs text not null default '' check(length(specs)<=1500),
  add column notes text not null default '' check(length(notes)<=1500),
  add column datasheet text check(length(datasheet)<=600 and datasheet ~ '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$'),
  add column photo text check(length(photo)<=600 and photo ~ '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$');

create table public.component_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  component_id uuid not null,
  label text not null check(length(btrim(label)) between 1 and 80 and label !~ '[[:cntrl:]]'),
  quantity integer not null check(quantity>=0),
  unit_cost numeric(14,2) check(unit_cost>=0 and unit_cost<'Infinity'::numeric),
  purchased_on date check(purchased_on between date '0001-01-01' and date '9999-12-31'),
  location text not null default '' check(length(location)<=120 and location !~ '[[:cntrl:]]'),
  condition text not null check(condition in ('unknown','new','good','repair','broken')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key(workspace_id,component_id) references public.components(workspace_id,id),
  unique(workspace_id,component_id,id),
  unique(component_id,label)
);

-- Preserve any previously counted units. Unknown quantities must remain unknown.
insert into public.component_batches(workspace_id,component_id,label,quantity,condition)
  select workspace_id,id,'Начальный остаток',quantity,'unknown'
  from public.components where quantity is not null;

create table public.component_allocations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  component_id uuid not null,
  batch_id uuid not null,
  project_id uuid not null,
  state text not null check(state in ('reserved','issued')),
  quantity integer not null check(quantity>=0),
  released_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check((quantity=0)=(released_at is not null)),
  foreign key(workspace_id,component_id,batch_id) references public.component_batches(workspace_id,component_id,id),
  foreign key(workspace_id,project_id) references public.projects(workspace_id,id)
);
create index allocated_batch on public.component_allocations(batch_id) where released_at is null;
create index allocated_project on public.component_allocations(workspace_id,project_id,component_id) where released_at is null;
create unique index inventory_requests on public.events(workspace_id,correlation_id) where source='inventory';
create index inventory_events on public.events(workspace_id,(payload->>'subject_id'),created_at desc) where source='inventory';

do $$
declare t text;
begin
  foreach t in array array['component_batches','component_allocations'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy read_own on public.%I for select to authenticated
      using(workspace_id in (select id from public.workspaces))',t);
    execute format('create trigger touch before update on public.%I for each row execute function public.touch_row()',t);
  end loop;
end $$;

create view public.batch_balance with (security_invoker=true) as
  select b.*, amounts.reserved, amounts.issued,
    case when b.condition in ('new','good') then b.quantity-amounts.reserved-amounts.issued else 0 end as available
  from public.component_batches b cross join lateral (
    select coalesce(sum(a.quantity) filter(where a.state='reserved'),0)::integer reserved,
           coalesce(sum(a.quantity) filter(where a.state='issued'),0)::integer issued
    from public.component_allocations a where a.batch_id=b.id and a.released_at is null
  ) amounts;
revoke all on public.batch_balance from public,anon,authenticated;
grant select on public.batch_balance to authenticated;

create function public.inventory_page(selected uuid default null, after_id uuid default null)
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
revoke all on function public.inventory_page(uuid,uuid) from public,anon;
grant execute on function public.inventory_page(uuid,uuid) to authenticated;

-- Manual model references ("uses") remain independent of physical assignments.
alter function public.project_page(uuid,boolean,integer) rename to project_before_inventory;
create function public.project_page(selected uuid default null, board boolean default false, start_at integer default 0)
returns jsonb language sql stable security invoker set search_path='' as $$
  with original as (select public.project_before_inventory(selected,board,start_at) as items)
  select case when selected is null or items is null or items='[]'::jsonb then items else
    jsonb_build_array((items->0) || jsonb_build_object(
      'stock',coalesce((select jsonb_agg(to_jsonb(s) order by s.component_id)
        from (select a.component_id,coalesce(sum(a.quantity) filter(where a.state='reserved'),0) as reserved,
          coalesce(sum(a.quantity) filter(where a.state='issued'),0) as issued
          from public.component_allocations a where a.project_id=selected and a.released_at is null
          group by a.component_id) s),'[]'::jsonb),
      'activity',coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at desc,h.id desc)
        from (select ev.id,ev.type,ev.created_at,ev.payload->>'subject_id' as subject_id
          from public.events ev where ev.project_id=selected and ev.source in ('projects','inventory')
          order by ev.created_at desc,ev.id desc limit 50) h),'[]'::jsonb)
    )) end from original
$$;
revoke all on function public.project_page(uuid,boolean,integer) from public,anon;
grant execute on function public.project_page(uuid,boolean,integer) to authenticated;

create function public.change_inventory(command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  space uuid;
  op text:=command->>'action';
  f jsonb:=command->'fields';
  request_key uuid;
  prior jsonb;
  fingerprint text;
  cid uuid;
  bid uuid;
  aid uuid;
  pid uuid;
  version integer;
  amount integer;
  mode text;
  archived boolean;
  balance public.batch_balance%rowtype;
  allocation public.component_allocations%rowtype;
  event_type text;
  result jsonb;
begin
  select w.id into space from public.workspaces w join public.profiles pr on pr.id=w.owner_id
    where pr.id=auth.uid() and pr.active and auth.jwt()->>'aal'='aal2' for update of w;
  if space is null then return jsonb_build_object('error','DENIED'); end if;
  if op is null or op not in ('component.create','component.update','batch.create','batch.update',
    'stock.allocate','stock.issue','stock.release') or command->>'request_id' is null then
    return jsonb_build_object('error','INVALID');
  end if;
  request_key:=(command->>'request_id')::uuid;
  fingerprint:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
  select payload into prior from public.events
    where workspace_id=space and source='inventory' and correlation_id=request_key;
  if found then
    if prior->>'fingerprint'<>fingerprint then return jsonb_build_object('error','KEY_REUSED'); end if;
    return (prior->'result')||jsonb_build_object('replayed',true);
  end if;

  if op<>'component.create' then
    cid:=(command->>'component_id')::uuid;
    select c.revision into version from public.components c join public.entities e on c.id=e.id
      where c.workspace_id=space and c.id=cid and e.archived_at is null for update of c;
    if not found then return jsonb_build_object('error','MISSING'); end if;
    if version is distinct from (command->>'revision')::integer then
      return jsonb_build_object('error','STOCK_CONFLICT');
    end if;
  end if;

  if op in ('component.create','component.update') then
    if f->>'name' is null or f->>'name' ~ '[[:cntrl:]]' then return jsonb_build_object('error','INVALID'); end if;
    if exists(select from public.components where workspace_id=space and id is distinct from cid
        and lower(name)=lower(btrim(f->>'name'))) then return jsonb_build_object('error','MODEL_TAKEN'); end if;
    if op='component.create' then
      insert into public.entities(workspace_id,kind) values(space,'component') returning id into cid;
      insert into public.components(workspace_id,id,name) values(space,cid,btrim(f->>'name'));
    end if;
    update public.components set name=btrim(f->>'name'), model=btrim(f->>'model'),manufacturer=btrim(f->>'manufacturer'),
      category=btrim(f->>'category'),specs=f->>'specs',notes=f->>'notes',datasheet=f->>'datasheet',photo=f->>'photo'
      where id=cid and workspace_id=space;
    event_type:=op||'d';
  elsif op in ('batch.create','batch.update') then
    if coalesce(f->>'unit_cost','0') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$'
       or coalesce(f->>'quantity','') !~ '^[0-9]+$' then return jsonb_build_object('error','INVALID'); end if;
    amount:=(f->>'quantity')::integer;
    if op='batch.update' then
      bid:=(command->>'batch_id')::uuid;
      select * into balance from public.batch_balance where id=bid and workspace_id=space and component_id=cid;
      if not found then return jsonb_build_object('error','MISSING'); end if;
      if balance.reserved+balance.issued>amount or
        (balance.reserved+balance.issued>0 and f->>'condition' not in ('good','new')) then
        return jsonb_build_object('error','STOCK_BUSY');
      end if;
    end if;
    if exists(select from public.component_batches where component_id=cid and id is distinct from bid
        and lower(label)=lower(btrim(f->>'label'))) then return jsonb_build_object('error','BATCH_TAKEN'); end if;
    if op='batch.create' then
      insert into public.component_batches(workspace_id,component_id,label,quantity,unit_cost,purchased_on,location,condition)
        values(space,cid,btrim(f->>'label'),amount,(f->>'unit_cost')::numeric,(f->>'purchased_on')::date,
          btrim(f->>'location'),f->>'condition') returning id into bid;
    else
      update public.component_batches set label=btrim(f->>'label'),quantity=amount,unit_cost=(f->>'unit_cost')::numeric,
        purchased_on=(f->>'purchased_on')::date,location=btrim(f->>'location'),condition=f->>'condition'
        where workspace_id=space and component_id=cid and id=bid;
    end if;
    update public.components set quantity=(select sum(quantity) from public.component_batches where component_id=cid)
      where id=cid and workspace_id=space;
    event_type:=op||'d';
  else
    if op<>'stock.issue' then
      if coalesce(command->>'quantity','') !~ '^[1-9][0-9]*$' then return jsonb_build_object('error','INVALID'); end if;
      amount:=(command->>'quantity')::integer;
    end if;
    if op='stock.allocate' then
      mode:=command->>'state';
      pid:=(command->>'project_id')::uuid;
      bid:=(command->>'batch_id')::uuid;
      select * into balance from public.batch_balance where workspace_id=space and component_id=cid and id=bid;
      if not found then return jsonb_build_object('error','MISSING'); end if;
      if amount>balance.available then return jsonb_build_object('error','STOCK_SHORT'); end if;
    else
      aid:=(command->>'allocation_id')::uuid;
      select * into allocation from public.component_allocations where workspace_id=space and component_id=cid
        and id=aid and released_at is null for update;
      if not found then return jsonb_build_object('error','MISSING'); end if;
      pid:=allocation.project_id;
      bid:=allocation.batch_id;
      if op='stock.issue' then
        if allocation.state<>'reserved' then return jsonb_build_object('error','INVALID'); end if;
        amount:=allocation.quantity;
      elsif amount>allocation.quantity then return jsonb_build_object('error','STOCK_SHORT');
      end if;
    end if;

    select e.archived_at is not null into archived from public.projects p join public.entities e on p.id=e.id
      where p.workspace_id=space and p.id=pid for update of p;
    if not found then return jsonb_build_object('error','MISSING'); end if;
    if archived and op<>'stock.release' then return jsonb_build_object('error','ARCHIVED'); end if;

    if op='stock.allocate' then
      insert into public.component_allocations(workspace_id,component_id,batch_id,project_id,state,quantity)
        values(space,cid,bid,pid,mode,amount) returning id into aid;
      insert into public.relationships(workspace_id,source_id,target_id,type) values(space,cid,pid,'assigned_to')
        on conflict(workspace_id,source_id,target_id,type) do update set archived_at=null;
      event_type:='stock.'||mode;
    elsif op='stock.issue' then
      update public.component_allocations set state='issued' where id=aid and workspace_id=space;
      event_type:='stock.issued';
    else
      update public.component_allocations set quantity=quantity-amount,
        released_at=case when quantity=amount then now() end where id=aid and workspace_id=space;
      if not exists(select from public.component_allocations where workspace_id=space and component_id=cid
        and project_id=pid and released_at is null) then
        update public.relationships set archived_at=now()
          where workspace_id=space and source_id=cid and target_id=pid and type='assigned_to';
      end if;
      event_type:=case when allocation.state='reserved' then 'stock.released' else 'stock.returned' end;
    end if;
    update public.projects set revision=revision+1 where workspace_id=space and id=pid;
  end if;

  update public.components set revision=revision+case when op='component.create' then 0 else 1 end
    where id=cid and workspace_id=space returning revision into version;
  result:=jsonb_build_object('component_id',cid,'batch_id',bid,'allocation_id',aid,'revision',version,'replayed',false);
  insert into public.events(workspace_id,project_id,source,correlation_id,type,payload)
    values(space,pid,'inventory',request_key,event_type,jsonb_build_object(
      'subject_id',cid,'batch_id',bid,'quantity',amount,'result',result,'fingerprint',fingerprint));
  return result;
exception when integrity_constraint_violation or data_exception then
  return jsonb_build_object('error','INVALID');
end $$;
revoke all on function public.change_inventory(jsonb) from public,anon;
grant execute on function public.change_inventory(jsonb) to authenticated;

commit;
