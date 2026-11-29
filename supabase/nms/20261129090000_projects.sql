-- Projects (29 Nov 2026): Task Command as the team's Monday.com replacement.
-- * A project (e.g. "12 Days of Christmas", "Gala Awards Night") groups tasks.
-- * Tasks are the existing tc_requests rows: anyone in the workspace (Mel too) adds them.
-- * Every task can have an owner (an NMS staff member in the workspace). Mel still sees
--   and signs off everything; ownership only says who is doing it.
-- Runs in the NMS project after 20261119110000_mel_requests.sql. Additive only:
-- existing requests keep working and show under "General" (no project).

begin;

create table public.tc_projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.tc_workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  color text not null default '#c8102e' check (color ~ '^#[0-9a-fA-F]{6}$'),
  due_date date,
  status text not null default 'active' check (status in ('active', 'done')),
  position integer not null default 0,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_by_name text not null check (char_length(created_by_name) between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index tc_projects_workspace_idx on public.tc_projects (workspace_id, status, position);

create trigger tc_projects_set_updated_at before update on public.tc_projects
  for each row execute function public.tc_set_updated_at();

alter table public.tc_requests
  add column project_id uuid references public.tc_projects(id) on delete set null,
  add column assigned_to uuid references public.staff(id) on delete set null,
  add column assigned_to_name text not null default ''
    check (char_length(assigned_to_name) <= 100);

create index tc_requests_project_idx on public.tc_requests (project_id);

-- A task's project must be in the same workspace, and its owner must be a member of it.
create function public.tc_requests_check_links() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.project_id is not null and not exists (
    select 1 from public.tc_projects p
    where p.id = new.project_id and p.workspace_id = new.workspace_id
  ) then
    raise exception 'That project is not in this workspace.';
  end if;
  if new.assigned_to is not null and not exists (
    select 1 from public.tc_members m
    where m.staff_id = new.assigned_to and m.workspace_id = new.workspace_id
  ) then
    raise exception 'That person is not in this workspace.';
  end if;
  if new.assigned_to is null then
    new.assigned_to_name := '';
  end if;
  return new;
end;
$$;
revoke all on function public.tc_requests_check_links() from public;

create trigger tc_requests_check_links before insert or update of project_id, assigned_to, workspace_id
  on public.tc_requests for each row execute function public.tc_requests_check_links();

-- People picker: the members of a workspace, visible only to members of that workspace.
-- (tc_members RLS still returns only your own row, so older app versions keep working.)
create function public.tc_people(ws uuid)
returns table (staff_id uuid, display_name text, role text)
language sql stable security definer set search_path = public as $$
  select m.staff_id, m.display_name, m.role
  from public.tc_members m
  join public.staff s on s.id = m.staff_id and s.active
  where m.workspace_id = ws and public.tc_role(ws) is not null
  order by m.role, m.display_name;
$$;
revoke all on function public.tc_people(uuid) from public;
grant execute on function public.tc_people(uuid) to authenticated;

alter table public.tc_projects enable row level security;
revoke all on table public.tc_projects from anon, authenticated;
grant select, insert, update, delete on table public.tc_projects to authenticated;

create policy tc_projects_read on public.tc_projects for select to authenticated
  using (public.tc_role(workspace_id) is not null);
create policy tc_projects_insert on public.tc_projects for insert to authenticated
  with check (created_by = auth.uid() and public.tc_role(workspace_id) is not null);
create policy tc_projects_update on public.tc_projects for update to authenticated
  using (public.tc_role(workspace_id) is not null)
  with check (public.tc_role(workspace_id) is not null);
-- Deleting a project keeps its tasks (they move to General).
create policy tc_projects_delete on public.tc_projects for delete to authenticated
  using (created_by = auth.uid() or public.tc_role(workspace_id) = 'owner');

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public'
                       and tablename = 'tc_projects') then
    alter publication supabase_realtime add table public.tc_projects;
  end if;
end;
$$;

commit;
