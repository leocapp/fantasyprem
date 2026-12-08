-- 0061_player_season_points.sql
-- Season points per player, per league, in one place.
--
-- Three screens already work this out for themselves by pulling every
-- player_gameweek_scores row and summing it in JavaScript: the team page's
-- squad list, the scoring breakdown, and now the player browser wants to sort
-- by it. Summing in the database instead means one definition and one query.
--
-- Keyed by league as well as player, because points are not a property of a
-- footballer: scoring_rules are per league, so the same return is worth
-- different amounts in two leagues on this same database.
--
-- security_invoker so the existing policy on player_gameweek_scores still
-- decides who sees what — a member of one league gets nothing back for another.

create or replace view player_season_points as
select
  league_id,
  player_id,
  round(sum(points), 1)              as points,
  count(*)                           as gameweeks,
  round(avg(points), 1)              as average
from player_gameweek_scores
group by league_id, player_id;

alter view player_season_points set (security_invoker = on);

comment on view player_season_points is
  'Total, count and average of a player''s scored gameweeks, per league. '
  'Points are league-specific because scoring rules are.';

grant select on player_season_points to authenticated;
