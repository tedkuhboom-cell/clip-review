-- Clip Review: make the Claude grading limits exact before paid grading goes live.
-- The first grade_take checked the day's total and then counted the answer in two steps, so two answers arriving
-- together could both take the last slot. It also counted an answer that was turned away by the per-phone limit.
-- Now one call runs at a time (a lock held until the call ends), and an answer is counted only when it is allowed.

create or replace function public.grade_take(p_install uuid, p_per_install integer, p_global integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  today date := (now() at time zone 'utc')::date;
  mine integer;
  total integer;
begin
  perform pg_advisory_xact_lock(hashtext('clip-review grade_take'));
  select coalesce(sum(n), 0) into total from grade_usage where day = today;
  if total >= p_global then return false; end if;
  select n into mine from grade_usage where day = today and install_id = p_install;
  if coalesce(mine, 0) >= p_per_install then return false; end if;
  insert into grade_usage (day, install_id, n) values (today, p_install, 1)
    on conflict (day, install_id) do update set n = grade_usage.n + 1;
  return true;
end;
$$;

revoke all on function public.grade_take(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.grade_take(uuid, integer, integer) to service_role;
