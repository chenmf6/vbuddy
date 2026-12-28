-- Supabase SQL Editor 执行（本地 PG 无 storage schema，不纳入 scripts/migrate.mjs）
-- 目的：public Storage bucket + publishable key(anon) 的上传/读取策略，不使用 service_role
-- 注：storage.objects 的 RLS 由 Supabase 内置开启，owner 为 supabase_storage_admin；
--     postgres 角色对其无 DDL 权限，切勿执行 ALTER TABLE（报 42501: must be owner of table objects）。
--     业务表的 RLS 只约束 anon/authenticated 等客户端角色，服务端 postgres/Hyperdrive 连接串不受影响。

insert into storage.buckets (id, name, public)
values ('vbuddy-assets', 'vbuddy-assets', true)
on conflict (id) do update set public = true;

drop policy if exists "vbuddy public read" on storage.objects;
create policy "vbuddy public read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'vbuddy-assets');

drop policy if exists "vbuddy anon insert" on storage.objects;
create policy "vbuddy anon insert" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'vbuddy-assets');

drop policy if exists "vbuddy anon update" on storage.objects;
create policy "vbuddy anon update" on storage.objects
  for update to anon, authenticated
  using (bucket_id = 'vbuddy-assets')
  with check (bucket_id = 'vbuddy-assets');
