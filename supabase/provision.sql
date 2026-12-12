-- Run once per owner as a trusted administrator, within a transaction that sets nexus.owner_id.
-- Never creates an Auth account or reactivates an inactive owner.
do $$
declare
  owner_uuid uuid := current_setting('nexus.owner_id')::uuid;
  space uuid;
  eid uuid;
  item text;
begin
  insert into public.profiles(id,active) values (owner_uuid,true) on conflict (id) do nothing;
  if not exists (select 1 from public.profiles where id=owner_uuid and active) then
    raise exception 'Owner disabled';
  end if;
  insert into public.workspaces(owner_id,name) values (owner_uuid,'NEXUS OS')
    on conflict (owner_id) do nothing returning id into space;
  if space is null then
    return;
  end if;
  insert into public.settings(workspace_id) values (space);
  foreach item in array array['Кун Туу','АКО2','AgroScanKG','Eleven Street','Robotics Academy',
    'Beach Cleaner Robot','Robotic Arm','Пивная точка']
  loop
    insert into public.entities(workspace_id,kind) values(space,'project') returning id into eid;
    insert into public.projects(id,workspace_id,name) values(eid,space,item);
  end loop;
  foreach item in array array['ESP32-S3-N16R8','ESP32 WROOM-32','ESP32-C6','ESP32-CAM','ESP8266',
    'Arduino Uno','Arduino Nano','Arduino Mega','Arduino Mega Pro','Raspberry Pi 5, 4 GB',
    'OLED 0.96″','TFT 3.5″','LCD 16×2','Датчики температуры, влажности, освещённости, CO₂ и качества воздуха',
    'Сервоприводы','Шаговые двигатели','Релейные модули','NRF24L01+']
  loop
    insert into public.entities(workspace_id,kind) values(space,'component') returning id into eid;
    insert into public.components(id,workspace_id,name) values(eid,space,item);
  end loop;
  insert into public.events(workspace_id,type,source) values (space,'workspace.created','core');
end $$;
