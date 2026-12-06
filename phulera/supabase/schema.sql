-- Phulera schema for Supabase Postgres. Run once in the SQL editor.
-- Only the service role (used by the Vercel functions) touches these tables:
-- RLS is enabled and NO policies are created for anon/authenticated.

create table if not exists public.game_state (
  id         int primary key check (id = 1),
  state      jsonb,
  version    bigint not null default 0,
  updated_at timestamptz not null default now()
);
insert into public.game_state (id, state, version) values (1, null, 0) on conflict (id) do nothing;

create table if not exists public.rate_limits (
  key          text primary key,
  window_start timestamptz not null default now(),
  count        int not null default 0
);

create table if not exists public.used_challenges (
  id         text primary key,
  expires_at timestamptz not null
);
create index if not exists used_challenges_expires_idx on public.used_challenges (expires_at);

alter table public.game_state      enable row level security;
alter table public.rate_limits     enable row level security;
alter table public.used_challenges enable row level security;
revoke all on public.game_state, public.rate_limits, public.used_challenges from anon, authenticated;

-- Atomic fixed-window counter: returns the hit count inside the current window.
create or replace function public.phulera_rate_hit(p_key text, p_window_seconds int)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare c int;
begin
  insert into rate_limits as r (key, window_start, count) values (p_key, now(), 1)
  on conflict (key) do update set
    count = case when r.window_start < now() - make_interval(secs => p_window_seconds) then 1 else r.count + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds) then now() else r.window_start end
  returning count into c;
  delete from rate_limits where window_start < now() - interval '1 day' and random() < 0.01;
  return c;
end $$;
revoke execute on function public.phulera_rate_hit(text, int) from public, anon, authenticated;
grant execute on function public.phulera_rate_hit(text, int) to service_role;
