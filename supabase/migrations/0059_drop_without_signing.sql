-- 0059_drop_without_signing.sql
-- Releasing a player no longer requires being over the roster limit.
--
-- 0051 would only drop somebody when the active squad exceeded roster_size,
-- because that function existed to escape one specific trap: a reserved player
-- returning and pushing a team one over. Outside that case it refused, on the
-- reasoning that dropping from a legal roster leaves you short.
--
-- That reasoning was wrong. roster_size is a ceiling, not a floor — 0014 made
-- squad composition a set of minimums and the total a cap. Sixteen players in a
-- seventeen-man squad is a legal position, and a manager sitting in it had no
-- way to release anybody at all: swap_player demands a signing, and drop_player
-- said he wasn't over the limit.
--
-- The real invariant is narrower than "stay at roster_size": a squad must still
-- be able to field a legal eleven. Two things guard that, and both are checked
-- here rather than inferred:
--
--   * the position minimums, via squad_minimum_violation; and
--   * eleven players, because the minimums alone don't guarantee it. The
--     constraint added in 0014 permits 1 GK / 3 DEF / 2 MID / 1 FWD, which sums
--     to seven. A league configured that low would otherwise let a team strand
--     itself with eight players and no legal XI.

create or replace function drop_player(p_league_id uuid, p_player_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_team_id   uuid;
  v_entry_id  uuid;
  v_remaining integer;
  v_violation text;
  v_cleared   integer;
begin
  select id into v_team_id
    from fantasy_teams
   where league_id = p_league_id and owner_id = auth.uid();

  if v_team_id is null then
    raise exception 'You do not have a team in this league.';
  end if;

  select id into v_entry_id
    from roster_entries
   where fantasy_team_id = v_team_id
     and player_id = p_player_id
     and dropped_at is null
   for update;

  if v_entry_id is null then
    raise exception 'That player is not on your roster.';
  end if;

  -- Counted on roster_slots so a player on injury reserve isn't mistaken for
  -- cover: he can't be fielded, so he can't be part of a legal eleven.
  select count(*) into v_remaining
    from roster_slots
   where fantasy_team_id = v_team_id
     and not is_reserved
     and player_id <> p_player_id;

  if v_remaining < 11 then
    raise exception
      'That would leave you % player(s). You need eleven to field a side.',
      v_remaining;
  end if;

  v_violation := squad_minimum_violation(v_team_id, array[p_player_id], '{}');

  if v_violation is not null then
    raise exception 'Dropping them would leave you below the minimum of %.', v_violation;
  end if;

  update roster_entries set dropped_at = now() where id = v_entry_id;

  insert into transactions (league_id, fantasy_team_id, type, player_out_id, created_by)
  values (p_league_id, v_team_id, 'drop', p_player_id, auth.uid());

  -- Any lineup still open that names him is now illegal. Clearing it forces a
  -- deliberate re-pick rather than quietly fielding ten.
  with affected as (
    select l.id
      from lineups l
      join gameweeks g on g.id = l.gameweek_id
      join lineup_players lp on lp.lineup_id = l.id
     where l.fantasy_team_id = v_team_id
       and g.deadline_at > now()
       and lp.player_id = p_player_id
  )
  delete from lineups where id in (select id from affected);

  get diagnostics v_cleared = row_count;

  if v_cleared > 0 then
    raise notice 'Cleared % upcoming lineup(s) containing the dropped player.', v_cleared;
  end if;

  return v_team_id;
end;
$$;

comment on function drop_player(uuid, uuid) is
  'Release a player without signing one. Allowed whenever the squad can still '
  'field a legal eleven: eleven players remaining, and every position minimum '
  'still met. Reserved players do not count towards either.';

revoke all on function drop_player(uuid, uuid) from public;
grant execute on function drop_player(uuid, uuid) to authenticated;
