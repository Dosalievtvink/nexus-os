create role nexus_tg_tasks nologin noinherit nobypassrls;
grant nexus_tg_tasks to postgres;
grant usage on schema nexus_tg to nexus_tg_tasks;
grant usage,create on schema public to nexus_tg_tasks;
alter table nexus_tg.binding add column task_hash bytea check(octet_length(task_hash)=32);
revoke select on nexus_tg.binding from nexus_tg_counts;
grant select(owner_id,workspace_id,key_hash) on nexus_tg.binding to nexus_tg_counts;
grant select(owner_id,workspace_id,task_hash) on nexus_tg.binding to nexus_tg_tasks;
create table nexus_tg.receipts(space uuid,seq bigint,result jsonb not null,primary key(space,seq));
grant select,insert on nexus_tg.receipts to nexus_tg_tasks;
grant select(id,active) on public.profiles to nexus_tg_tasks;
grant select(id,owner_id) on public.workspaces to nexus_tg_tasks;
grant select(id,workspace_id,name,status,revision),update(revision) on public.projects to nexus_tg_tasks;
grant select(id,workspace_id,archived_at,kind),insert(workspace_id,kind) on public.entities to nexus_tg_tasks;
grant select(id,workspace_id,title,project_id,stage),insert(id,workspace_id,project_id,title,priority,stage),update(stage,completed_at) on public.tasks to nexus_tg_tasks;
grant insert(workspace_id,project_id,correlation_id,type,source,payload) on public.events to nexus_tg_tasks;
create policy bot_active on public.profiles for select to nexus_tg_tasks using(active and id=(select owner_id from nexus_tg.binding));
create policy bot_space on public.workspaces for select to nexus_tg_tasks using(id=(select workspace_id from nexus_tg.binding) and owner_id in(select id from public.profiles));
create policy bot_read on public.entities for select to nexus_tg_tasks using(workspace_id in(select id from public.workspaces) and kind in ('project','task') and archived_at is null);
create policy bot_insert on public.entities for insert to nexus_tg_tasks with check(workspace_id in(select id from public.workspaces) and kind='task');
create policy bot_read on public.projects for select to nexus_tg_tasks using(workspace_id in(select id from public.workspaces) and id in(select id from public.entities) and status is distinct from 'Archived');
create policy bot_revision on public.projects for update to nexus_tg_tasks using(workspace_id in(select id from public.workspaces) and id in(select id from public.entities));
create policy bot_read on public.tasks for select to nexus_tg_tasks using(workspace_id in(select id from public.workspaces) and project_id in(select id from public.projects) and id in(select id from public.entities));
create policy bot_create on public.tasks for insert to nexus_tg_tasks with check(workspace_id in(select id from public.workspaces) and project_id in(select id from public.projects) and stage='todo');
create policy bot_close on public.tasks for update to nexus_tg_tasks using(workspace_id in(select id from public.workspaces) and project_id in(select id from public.projects)) with check(stage='done' and workspace_id in(select id from public.workspaces));
create policy bot_event on public.events for insert to nexus_tg_tasks with check(workspace_id in(select id from public.workspaces) and type in ('task.created','task.completed') and source='projects');
create function public.telegram_tasks(access_key text,op text,code text,label text,seq bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare w uuid; pid uuid; tid uuid; ids uuid[]; rev int; result jsonb; rows_out jsonb; invalid constant jsonb:='{"error":"invalid"}';
begin
 select s.id into w from public.workspaces s join nexus_tg.binding b on b.workspace_id=s.id
 where length(access_key)=64 and b.task_hash=sha256(convert_to(access_key,'UTF8'));
 if w is null then return null; end if;
 if seq is null or seq<1 then return invalid; end if;
 if op in ('projects','tasks') then
   if seq>1000 then return invalid; end if;
   select coalesce(jsonb_agg(jsonb_build_object('code',left(id::text,8),'title',title) order by id),'[]') into rows_out from (
     select id,name as title from public.projects where op='projects' and workspace_id=w
     union all select id,title from public.tasks where op='tasks' and workspace_id=w and stage<>'done'
     order by id limit 11 offset (seq-1)*10
   ) l;
   return jsonb_build_object('items',rows_out-10,'more',jsonb_array_length(rows_out)>10);
 end if;
 if op is null or op not in ('add','done') or code is null or code !~ '^[a-f0-9]{8}$' then return invalid; end if;
 perform pg_advisory_xact_lock(seq);
 select r.result into result from nexus_tg.receipts r where r.space=w and r.seq=telegram_tasks.seq;
 if found then return result; end if;
 if op='add' then
   if label is null or length(btrim(label)) not between 1 and 120 or label ~ '[[:cntrl:]]' then return invalid; end if;
   select array_agg(id) into ids from public.projects where workspace_id=w and left(id::text,8)=code;
   pid:=ids[1];
 else
   select array_agg(id) into ids from public.tasks where workspace_id=w and left(id::text,8)=code;
   tid:=ids[1];
   select project_id into pid from public.tasks where id=tid and workspace_id=w;
 end if;
 if cardinality(ids) is distinct from 1 then return invalid; end if;
 perform 1 from public.projects where workspace_id=w and id=pid for update;
 if not found then return invalid; end if;
 if op='add' then
   insert into public.entities(workspace_id,kind) values(w,'task') returning id into tid;
   insert into public.tasks(id,workspace_id,project_id,title,priority,stage) values(tid,w,pid,btrim(label),'normal','todo');
 else
   update public.tasks set stage='done',completed_at=now() where id=tid and workspace_id=w and project_id=pid and stage<>'done';
   if not found then return invalid; end if;
 end if;
 update public.projects set revision=revision+1 where id=pid and workspace_id=w returning revision into rev;
 insert into public.events(workspace_id,project_id,correlation_id,type,source,payload)
 values(w,pid,gen_random_uuid(),case when op='add' then 'task.created' else 'task.completed' end,'projects',jsonb_build_object('project_id',pid,'revision',rev,'subject_id',tid));
 result:=jsonb_build_object('ok',true,'code',left(tid::text,8));
 insert into nexus_tg.receipts values(w,seq,result);
 return result;
end $$;
revoke all on function public.telegram_tasks(text,text,text,text,bigint) from public,authenticated,service_role;
grant execute on function public.telegram_tasks(text,text,text,text,bigint) to anon;
alter function public.telegram_tasks(text,text,text,text,bigint) owner to nexus_tg_tasks;
revoke create on schema public from nexus_tg_tasks;
revoke nexus_tg_tasks from postgres;
