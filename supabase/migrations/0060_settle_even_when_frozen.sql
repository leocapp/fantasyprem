-- 0060_settle_even_when_frozen.sql
-- A frozen gameweek still has to have its result declared.
--
-- 0045 stops score_all rescoring a settled gameweek: skip the league when the
-- week is complete and its points are already newer than the statistics behind
-- them. That is right, and it is what keeps a change to the scoring rules from
-- reaching backwards.
--
-- What it missed is that settle_matchups — the only thing that moves a matchup
-- from 'live' to 'final' — lives inside the pass being skipped. So this
-- sequence leaves a week permanently undecided:
--
--   1. the last fixture's statistics arrive and are scored, while the gameweek
--      is still 'active' because its fixture status hasn't flipped yet, so the
--      matchups are written 'live';
--   2. a later run flips the gameweek to 'complete', but brings no new
--      statistics;
--   3. points are now newer than data, the freeze engages, and settle_matchups
--      is never called again.
--
-- Gameweek 13 of 2026/27 lost that race by three and a half seconds. Scores
-- were correct, every fixture finished, the gameweek read 'complete' — and five
-- matchups sat 'live' for a fortnight. The standings had no result for the week
-- and the league page, which shows the first live matchup it finds, was stuck
-- on it. Nothing errored.
--
-- Scoring and settling are separate concerns and the freeze should only ever
-- have covered the first. Settling reads the frozen scores through
-- team_gameweek_points, so it cannot move a single point — it only states the
-- outcome those points already imply.

create or replace function score_all(p_gameweek_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_league    record;
  v_leagues   integer := 0;
  v_complete  boolean;
  v_data_at   timestamptz;
  v_scored_at timestamptz;
begin
  select status = 'complete' into v_complete
    from gameweeks where id = p_gameweek_id;

  select max(pms.updated_at) into v_data_at
    from player_match_stats pms
    join fixtures f on f.id = pms.fixture_id
   where f.gameweek_id = p_gameweek_id;

  for v_league in
    select l.id
      from leagues l
      join gameweeks g on g.season_id = l.season_id
     where g.id = p_gameweek_id
       and l.status in ('active', 'complete')
  loop
    select max(computed_at) into v_scored_at
      from player_gameweek_scores
     where league_id = v_league.id and gameweek_id = p_gameweek_id;

    if v_complete
       and v_scored_at is not null
       and v_data_at is not null
       and v_scored_at > v_data_at
    then
      -- Frozen against rescoring, not against being finished. Idempotent: the
      -- points it writes come straight back out of the scores it is forbidden
      -- to recompute, so repeated calls are a no-op once the result is final.
      perform settle_matchups(v_league.id, p_gameweek_id);
      continue;
    end if;

    perform score_gameweek(v_league.id, p_gameweek_id);
    v_leagues := v_leagues + 1;
  end loop;

  return v_leagues;
end;
$$;

comment on function score_all(uuid) is
  'Score a gameweek for every league in its season. A settled gameweek is not '
  'rescored — a change to the scoring rules must not reach backwards — but its '
  'matchups are still settled, so a finished week is always declared finished.';

revoke all on function score_all(uuid) from public;
grant execute on function score_all(uuid) to service_role;

-- ------------------------------------------------------------- repair ----
-- Every gameweek already stranded by this. Scoped by the symptom rather than by
-- gameweek number, so it catches any other league or week that lost the same
-- race without anyone noticing.

do $$
declare
  v_stuck record;
  v_fixed integer := 0;
begin
  for v_stuck in
    select distinct m.league_id, m.gameweek_id, g.number
      from matchups m
      join gameweeks g on g.id = m.gameweek_id
     where g.status = 'complete'
       and m.status <> 'final'
  loop
    perform settle_matchups(v_stuck.league_id, v_stuck.gameweek_id);
    v_fixed := v_fixed + 1;
    raise notice 'Settled gameweek % for one league.', v_stuck.number;
  end loop;

  if v_fixed = 0 then
    raise notice 'Nothing stranded — every complete gameweek already had final matchups.';
  end if;
end $$;

-- -------------------------------------------------------------- verify ----

do $$
declare
  v_left integer;
begin
  select count(*) into v_left
    from matchups m
    join gameweeks g on g.id = m.gameweek_id
   where g.status = 'complete' and m.status <> 'final';

  if v_left > 0 then
    raise exception 'Aborting: % matchup(s) in complete gameweeks are still not final.', v_left;
  end if;
end $$;
