begin;

alter table public.projects
  add constraint projects_space_id unique(workspace_id,id),
  add column description text not null default '' check(length(description)<=1500),
  add column category text not null default '' check(length(category)<=48 and category !~ '[[:cntrl:]]'),
  add column priority text check(priority in ('low','normal','high','urgent')),
  add column due_on date,
  add column budget numeric(14,2) check(budget>=0 and budget<'Infinity'::numeric),
  add column previous_status text,
  add column revision integer not null default 1 check(revision>0);

alter table public.entities drop constraint entities_kind_check;
alter table public.entities add constraint entities_kind_check check(kind in ('project','component','task'));
alter table public.relationships add column archived_at timestamptz;

create table public.milestones (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  title text not null check(length(btrim(title)) between 1 and 120 and title !~ '[[:cntrl:]]'),
  due_on date,
  completed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workspace_id,project_id,id),
  foreign key(workspace_id,project_id) references public.projects(workspace_id,id)
);

create table public.tasks (
  id uuid primary key,
  workspace_id uuid not null,
  project_id uuid not null,
  kind text generated always as ('task'::text) stored,
  milestone_id uuid,
  title text not null check(length(btrim(title)) between 1 and 120 and title !~ '[[:cntrl:]]'),
  description text not null default '' check(length(description)<=1500),
  priority text not null check(priority in ('low','normal','high','urgent')),
  due_on date,
  stage text not null check(stage in ('todo','doing','done')),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((stage='done')=(completed_at is not null)),
  foreign key(workspace_id,id,kind) references public.entities(workspace_id,id,kind),
  foreign key(workspace_id,project_id) references public.projects(workspace_id,id),
  foreign key(workspace_id,project_id,milestone_id) references public.milestones(workspace_id,project_id,id)
);
create index tasks_board on public.tasks(workspace_id,project_id,stage,due_on);
create index tasks_milestone on public.tasks(milestone_id);

-- Manual references do not claim an integration, device registration or a stock reservation.
create table public.project_resources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  kind text not null check(kind in ('device','document','repository','contact','experiment','link')),
  title text not null check(length(btrim(title)) between 1 and 120 and title !~ '[[:cntrl:]]'),
  url text check(length(url)<=600 and url ~ '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$'),
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key(workspace_id,project_id) references public.projects(workspace_id,id)
);
create index project_resources_kind on public.project_resources(workspace_id,project_id,kind);

do $$
declare t text;
begin
  foreach t in array array['milestones','tasks','project_resources'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy read_own on public.%I for select to authenticated
      using(workspace_id in (select id from public.workspaces))',t);
    execute format('create trigger touch before update on public.%I for each row execute function public.touch_row()',t);
  end loop;
end $$;

alter table public.events add column project_id uuid,
  add foreign key(workspace_id,project_id) references public.projects(workspace_id,id);
create index project_history on public.events(workspace_id,project_id,created_at desc,id desc) where project_id is not null;
create unique index project_requests on public.events(workspace_id,correlation_id) where source='projects';

-- Keep the existing catalog projection unchanged so old snapshots can be verified after upgrade.
alter function public.foundation_snapshot() rename to foundation_before_projects;
create function public.foundation_snapshot() returns jsonb language sql stable security invoker set search_path='' as $$
  select public.foundation_before_projects() || jsonb_build_object('openTasks',
    (select count(*) from public.tasks t join public.entities e on e.id=t.project_id
     where e.archived_at is null and t.stage<>'done'))
$$;
revoke all on function public.foundation_snapshot() from public,anon;
grant execute on function public.foundation_snapshot() to authenticated;

create function public.project_page(selected uuid default null, board boolean default false, start_at integer default 0)
returns jsonb language sql stable security invoker set search_path='' as $$
  with page as (
    select p.*, e.archived_at from public.projects p join public.entities e on p.id=e.id
    where (selected is null or p.id=selected) and (not board or e.archived_at is null)
    order by p.id offset greatest(start_at,0) limit 41
  )
  select case when exists(select 1 from public.workspaces) then coalesce(jsonb_agg(
    jsonb_build_object(
      'id',p.id,'revision',p.revision,'name',p.name,'status',p.status,'archived_at',p.archived_at,
      'category',p.category,'description',p.description,'priority',p.priority,'due_on',p.due_on,'budget',p.budget::text,
      'total',(select count(*) from public.tasks t where t.project_id=p.id),
      'open',(select count(*) from public.tasks t where t.project_id=p.id and t.stage<>'done'),
      'tasks',case when board or selected is not null then coalesce((
        select jsonb_agg(to_jsonb(t)-'workspace_id'-'project_id'-'kind' order by t.due_on,t.created_at,t.id)
        from public.tasks t where t.project_id=p.id),'[]'::jsonb) else '[]'::jsonb end,
      'milestones',case when board or selected is not null then coalesce((
        select jsonb_agg(to_jsonb(m)-'workspace_id'-'project_id' order by m.due_on,m.created_at,m.id)
        from public.milestones m where m.project_id=p.id),'[]'::jsonb) else '[]'::jsonb end,
      'components',coalesce((select jsonb_agg(r.target_id order by r.target_id) from public.relationships r
        join public.components c on c.id=r.target_id where r.source_id=p.id and r.type='uses' and r.archived_at is null),'[]'::jsonb),
      'resources',case when selected is not null then coalesce((
        select jsonb_agg(to_jsonb(r)-'workspace_id'-'project_id' order by r.title,r.id)
        from public.project_resources r where r.project_id=p.id),'[]'::jsonb) else '[]'::jsonb end,
      'activity',case when selected is not null then coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at desc,a.id desc)
        from (select ev.id,ev.type,ev.created_at,ev.payload->>'subject_id' as subject_id
          from public.events ev where ev.project_id=p.id and ev.source='projects' order by ev.created_at desc,ev.id desc limit 50) a),
          '[]'::jsonb) else '[]'::jsonb end
    ) order by p.id),'[]'::jsonb) end from page p
$$;
revoke all on function public.project_page(uuid,boolean,integer) from public,anon;
grant execute on function public.project_page(uuid,boolean,integer) to authenticated;

-- One write contract for both adapters. Resolve ownership before reading request history.
create function public.change_project(command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  space uuid;
  op text:=command->>'action';
  f jsonb:=command->'fields';
  request_key uuid;
  pid uuid;
  item uuid;
  version integer;
  archived boolean;
  fingerprint text;
  prior jsonb;
  result jsonb;
  next_stage text;
  previous_stage text;
  event_type text;
begin
  select w.id into space from public.workspaces w join public.profiles pr on pr.id=w.owner_id
    where pr.id=auth.uid() and pr.active and auth.jwt()->>'aal'='aal2' for update of w;
  if space is null then return jsonb_build_object('error','DENIED'); end if;
  if op is null or op not in ('project.create','project.update','project.archive','project.restore',
    'task.create','task.update','task.move','milestone.create','milestone.update','component.link','component.unlink',
    'resource.create','resource.update','resource.hide','resource.restore')
    or command->>'request_id' is null then return jsonb_build_object('error','INVALID'); end if;
  request_key:=(command->>'request_id')::uuid;
  fingerprint:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
  select payload into prior from public.events where workspace_id=space and source='projects' and correlation_id=request_key;
  if found then
    if prior->>'fingerprint'<>fingerprint then return jsonb_build_object('error','KEY_REUSED'); end if;
    return jsonb_build_object('id',prior->'subject_id','project_id',prior->'project_id','revision',prior->'revision','replayed',true);
  end if;

  if op<>'project.create' then
    pid:=(command->>'project_id')::uuid;
    select p.revision,e.archived_at is not null into version,archived
      from public.projects p join public.entities e on e.id=p.id and e.workspace_id=p.workspace_id
      where p.id=pid and p.workspace_id=space for update of p;
    if not found then return jsonb_build_object('error','MISSING'); end if;
    if version is distinct from (command->>'revision')::integer then return jsonb_build_object('error','PROJECT_CONFLICT'); end if;
    if archived<>(op='project.restore') then return jsonb_build_object('error','ARCHIVED'); end if;
  end if;
  item:=(command->>'id')::uuid;
  if op in ('project.create','project.update') then
    if coalesce(f->>'status','')='Archived' or f->>'name' is null or (f->>'name') ~ '[[:cntrl:]]'
       or coalesce(f->>'budget','0') !~ '^(0|[1-9][0-9]{0,11})(\.[0-9]{1,2})?$'
       then return jsonb_build_object('error','INVALID'); end if;
    if exists(select from public.projects where workspace_id=space and id is distinct from pid
       and lower(name)=lower(btrim(f->>'name'))) then return jsonb_build_object('error','NAME_TAKEN'); end if;
    if op='project.create' then
      insert into public.entities(workspace_id,kind) values(space,'project') returning id into pid;
      insert into public.projects(id,workspace_id,name,description,category,priority,status,due_on,budget)
        values(pid,space,btrim(f->>'name'),f->>'description',btrim(f->>'category'),f->>'priority',f->>'status',
          (f->>'due_on')::date,(f->>'budget')::numeric);
      version:=1;
    else
      update public.projects set name=btrim(f->>'name'),description=f->>'description',category=btrim(f->>'category'),
        priority=f->>'priority',status=f->>'status',due_on=(f->>'due_on')::date,budget=(f->>'budget')::numeric
        where id=pid and workspace_id=space;
    end if;
    item:=pid;
  elsif op in ('project.archive','project.restore') then
    update public.entities set archived_at=case when op='project.archive' then now() else null end
      where id=pid and workspace_id=space;
    update public.projects set previous_status=case when op='project.archive' then status else null end,
      status=case when op='project.archive' then 'Archived' else previous_status end
      where id=pid and workspace_id=space;
    item:=pid;
  elsif op in ('task.create','task.update','task.move') then
    next_stage:=case when op='task.move' then command->>'stage' else f->>'stage' end;
    if op<>'task.create' then
      select stage into previous_stage from public.tasks where workspace_id=space and project_id=pid and id=item;
      if not found then return jsonb_build_object('error','MISSING'); end if;
      if op='task.move' and previous_stage=next_stage then
        return jsonb_build_object('id',item,'project_id',pid,'revision',version,'replayed',false);
      end if;
    end if;
    if op='task.create' then
      insert into public.entities(workspace_id,kind) values(space,'task') returning id into item;
      insert into public.tasks(id,workspace_id,project_id,milestone_id,title,description,priority,due_on,stage,completed_at)
        values(item,space,pid,(f->>'milestone_id')::uuid,btrim(f->>'title'),f->>'description',f->>'priority',
          (f->>'due_on')::date,next_stage,case when next_stage='done' then now() end);
      insert into public.relationships(workspace_id,source_id,target_id,type) values(space,item,pid,'belongs_to');
    else
      if op='task.update' then
        update public.tasks set title=btrim(f->>'title'),description=f->>'description',priority=f->>'priority',
          due_on=(f->>'due_on')::date,milestone_id=(f->>'milestone_id')::uuid
          where id=item and project_id=pid and workspace_id=space;
      end if;
      update public.tasks set stage=next_stage,
        completed_at=case when next_stage='done' then coalesce(completed_at,now()) end
        where id=item and project_id=pid and workspace_id=space;
    end if;
  elsif op='milestone.create' then
    insert into public.milestones(workspace_id,project_id,title,due_on,completed)
      values(space,pid,btrim(f->>'title'),(f->>'due_on')::date,(f->>'completed')::boolean) returning id into item;
  elsif op='milestone.update' then
    update public.milestones set title=btrim(f->>'title'),due_on=(f->>'due_on')::date,completed=(f->>'completed')::boolean
      where workspace_id=space and project_id=pid and id=item;
    if not found then return jsonb_build_object('error','MISSING'); end if;
  elsif op='resource.create' then
    insert into public.project_resources(workspace_id,project_id,kind,title,url)
      values(space,pid,f->>'kind',btrim(f->>'title'),f->>'url') returning id into item;
  elsif op='resource.update' then
    update public.project_resources set title=btrim(f->>'title'),url=f->>'url'
      where id=item and workspace_id=space and project_id=pid and kind=f->>'kind' and not hidden;
    if not found then return jsonb_build_object('error','MISSING'); end if;
  elsif op in ('resource.hide','resource.restore') then
    update public.project_resources set hidden=(op='resource.hide')
      where id=item and workspace_id=space and project_id=pid and hidden<>(op='resource.hide');
    if not found then return jsonb_build_object('error','MISSING'); end if;
  elsif op='component.link' then
    if not exists(select from public.components c join public.entities e on e.id=c.id
       where c.workspace_id=space and c.id=item and e.archived_at is null) then
      return jsonb_build_object('error','MISSING');
    end if;
    insert into public.relationships(workspace_id,source_id,target_id,type)
      values(space,pid,item,'uses') on conflict(workspace_id,source_id,target_id,type)
      do update set archived_at=null;
  elsif op='component.unlink' then
    update public.relationships set archived_at=now() where workspace_id=space and source_id=pid
      and target_id=item and type='uses' and archived_at is null
      and exists(select from public.components where id=item and workspace_id=space);
    if not found then return jsonb_build_object('error','MISSING'); end if;
  end if;

  if op<>'project.create' then
    update public.projects set revision=revision+1 where id=pid and workspace_id=space returning revision into version;
  end if;
  event_type:=case
    when op='task.move' or op='task.update' then case
      when next_stage='done' and previous_stage<>'done' then 'task.completed'
      when previous_stage='done' and next_stage<>'done' then 'task.reopened'
      when previous_stage<>next_stage then 'task.moved' else 'task.updated' end
    when op='resource.hide' then 'resource.hidden'
    when op like '%.create' or op like '%.update' or op like '%.restore' or op='project.archive' then op||'d'
    else op||'ed' end;
  result:=jsonb_build_object('project_id',pid,'revision',version,'subject_id',item,'fingerprint',fingerprint);
  insert into public.events(workspace_id,project_id,correlation_id,type,source,payload)
    values(space,pid,request_key,event_type,'projects',result);
  return jsonb_build_object('id',item,'project_id',pid,'revision',version,'replayed',false);
exception when integrity_constraint_violation or data_exception then
  return jsonb_build_object('error','INVALID');
end $$;
revoke all on function public.change_project(jsonb) from public,anon;
grant execute on function public.change_project(jsonb) to authenticated;

commit;
