begin;

-- The bucket is created with the Supabase Storage API or Dashboard.
-- PGlite has no Storage service. Do not create a substitute schema there.
do $storage$
begin
  if to_regclass('storage.objects') is null then
    if to_regnamespace('nexus_lab') is not null then return; end if;
    raise exception 'Storage service missing';
  end if;
  if not exists(select from storage.buckets where id='nexus-vault' and public is false)
     or not exists(select from pg_class where oid='storage.objects'::regclass and relrowsecurity) then
    raise exception 'Private nexus-vault bucket and Storage RLS required';
  end if;

  -- Keep the boundary even if another bucket later has a broad permissive policy.
  create policy nexus_vault_anon on storage.objects as restrictive for all to anon
    using (bucket_id <> 'nexus-vault') with check (bucket_id <> 'nexus-vault');
  create policy nexus_vault_boundary on storage.objects as restrictive for all to authenticated
    using (bucket_id <> 'nexus-vault' or (
      (select auth.jwt()->>'aal')='aal2' and (storage.foldername(name))[1] in
        (select w.id::text from public.workspaces w where w.owner_id=(select auth.uid()))))
    with check (bucket_id <> 'nexus-vault' or (
      (select auth.jwt()->>'aal')='aal2' and (storage.foldername(name))[1] in
        (select w.id::text from public.workspaces w where w.owner_id=(select auth.uid()))));
  create policy nexus_vault_read on storage.objects for select to authenticated
    using (bucket_id='nexus-vault');
  create policy nexus_vault_insert on storage.objects for insert to authenticated
    with check (bucket_id='nexus-vault');
end $storage$;

commit;
