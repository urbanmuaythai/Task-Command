-- Mel Review: decisions from the daily Clubworx Analysis (7 Dec 2026).
-- A decision is a tc_requests row with kind = 'decision'. It reuses the same
-- RLS, history (tc_request_updates) and realtime as Projects tasks.
-- Statuses for decisions: review = waiting for Mel, waiting = Mel asked Ram a
-- question, doing = Mel decided (Ram to action), done = actioned in Clubworx.
-- decision jsonb: { topic, member, found, options[], recommended, choice,
--                   choice_text, decided_by_name, decided_at }
-- Additive only: existing rows become kind 'task' with no decision data.

begin;

alter table public.tc_requests
  add column if not exists kind text not null default 'task',
  add column if not exists decision jsonb;

alter table public.tc_requests
  drop constraint if exists tc_requests_kind_check;
alter table public.tc_requests
  add constraint tc_requests_kind_check check (kind in ('task', 'decision'));

alter table public.tc_requests
  drop constraint if exists tc_requests_decision_size;
alter table public.tc_requests
  add constraint tc_requests_decision_size
  check (decision is null or pg_column_size(decision) <= 16000);

commit;
