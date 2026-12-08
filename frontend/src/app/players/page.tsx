import Link from "next/link";
import { redirect } from "next/navigation";

import AvailabilityFlag from "@/components/AvailabilityFlag";
import AvailabilityKey from "@/components/AvailabilityKey";
import PlayerAvatar from "@/components/PlayerAvatar";
import { createClient } from "@/lib/supabase/server";

type PlayerRow = {
  id: string;
  display_name: string;
  position: string;
  shirt_number: number | null;
  photo_url: string | null;
  availability: string | null;
  news: string | null;
  expected_return: string | null;
  clubs: { short_name: string; name: string } | null;
};

type ExpectationRow = {
  player_id: string;
  minutes: number;
  goals: number;
  assists: number;
};

type ClubOption = { id: string; name: string; short_name: string };

type MembershipRow = {
  leagues: { id: string; name: string } | null;
};

type OwnerRow = {
  player_id: string;
  fantasy_teams: { id: string; name: string } | null;
};

type SearchParams = Promise<{
  q?: string;
  position?: string;
  club?: string;
  page?: string;
  league?: string;
  owner?: string;
  sort?: string;
}>;

const PAGE_SIZE = 50;
const POSITIONS = ["GK", "DEF", "MID", "FWD"] as const;

/** PostgREST's own response ceiling. Asking for more returns this many. */
const ROW_CAP = 1000;

export const dynamic = "force-dynamic";

export default async function PlayersPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const { data: memberships } = await supabase
    .from("fantasy_teams")
    .select("leagues (id, name)")
    .eq("owner_id", user.id)
    .returns<MembershipRow[]>();

  const myLeagues = (memberships ?? [])
    .map((row) => row.leagues)
    .filter((row): row is NonNullable<MembershipRow["leagues"]> => Boolean(row));

  // Ownership only means something inside a league, so pick one: the requested
  // league, otherwise the only one they're in.
  const activeLeagueId =
    myLeagues.find((row) => row.id === params.league)?.id ??
    (myLeagues.length === 1 ? myLeagues[0].id : undefined);

  const { data: owners } = activeLeagueId
    ? await supabase
        .from("roster_entries")
        .select("player_id, fantasy_teams (id, name)")
        .eq("league_id", activeLeagueId)
        .is("dropped_at", null)
        .returns<OwnerRow[]>()
    : { data: null };

  const ownerBy = new Map(
    (owners ?? []).map((row) => [row.player_id, row.fantasy_teams?.name ?? "Taken"]),
  );
  const ownedIds = (owners ?? []).map((row) => row.player_id);

  const page = Math.max(1, Number(params.page ?? 1) || 1);
  const position = POSITIONS.includes(params.position as (typeof POSITIONS)[number])
    ? params.position
    : undefined;
  // Commas and parentheses are syntax in PostgREST's or() filter, so strip them.
  const search = (params.q ?? "").replace(/[,()]/g, "").trim();
  const ownerFilter = params.owner === "free" || params.owner === "taken" ? params.owner : undefined;

  // current_clubs, not clubs: relegated clubs keep their rows for last season's
  // fixtures, but filtering by one can only ever return nothing.
  const { data: clubs } = await supabase
    .from("current_clubs")
    .select("id, name, short_name")
    .order("name")
    .returns<ClubOption[]>();

  let query = supabase
    .from("players")
    .select(
      "id, display_name, position, shirt_number, photo_url, availability, news, expected_return, clubs (short_name, name)",
    )
    .eq("is_active", true);

  if (search) {
    query = query.or(`display_name.ilike.%${search}%,last_name.ilike.%${search}%`);
  }
  if (position) query = query.eq("position", position);
  if (params.club) query = query.eq("club_id", params.club);

  if (activeLeagueId && ownedIds.length > 0) {
    if (ownerFilter === "free") query = query.not("id", "in", `(${ownedIds.join(",")})`);
    if (ownerFilter === "taken") query = query.in("id", ownedIds);
  }

  // Points are per league, because scoring rules are. Without a league in
  // context there is nothing to sort by, so the option isn't offered.
  const sort = params.sort === "points" && activeLeagueId ? "points" : "name";

  const { data: pointRows } = activeLeagueId
    ? await supabase
        .from("player_season_points")
        .select("player_id, points")
        .eq("league_id", activeLeagueId)
        .range(0, ROW_CAP - 1)
        .returns<{ player_id: string; points: number }[]>()
    : { data: null };

  const seasonPoints = new Map(
    (pointRows ?? []).map((row) => [row.player_id, Number(row.points)]),
  );

  // The whole filtered set rather than one page.
  //
  // Sorting by points can't be done in SQL here: the totals live in another
  // relation, keyed by league, and PostgREST can't order a parent by an
  // embedded column. Sorting a page after fetching it would order fifty rows
  // and present them as the top fifty — wrong in a way that looks right.
  //
  // Affordable because the pool is bounded at roughly 576 active players. Not
  // routed through fetchAll deliberately: that helper swallows errors, and a
  // silent empty list here is indistinguishable from "nobody matches", which is
  // precisely the equivalence that hid the navigation bug for an hour.
  const { data: allPlayers, error } = await query
    .order("display_name")
    .range(0, ROW_CAP - 1)
    .returns<PlayerRow[]>();

  // PostgREST caps a response at ROW_CAP and says nothing about it. Checked
  // rather than assumed, because the day the pool outgrows it the symptom would
  // be a sort that is quietly only sorting part of the league.
  const truncated = (allPlayers ?? []).length >= ROW_CAP;

  const sorted =
    sort === "points"
      ? [...(allPlayers ?? [])].sort(
          (a, b) =>
            (seasonPoints.get(b.id) ?? 0) - (seasonPoints.get(a.id) ?? 0) ||
            a.display_name.localeCompare(b.display_name),
        )
      : (allPlayers ?? []);

  const from = (page - 1) * PAGE_SIZE;
  const players = sorted.slice(from, from + PAGE_SIZE);
  const count = sorted.length;

  // Expected performance for the next gameweek. League-agnostic, so this page
  // can show it without knowing which league you're looking from.
  const { data: nextGameweek } = await supabase
    .from("gameweeks")
    .select("id, number")
    .neq("status", "complete")
    .order("number")
    .limit(1)
    .maybeSingle<{ id: string; number: number }>();

  const { data: expectations } = nextGameweek
    ? await supabase
        .from("player_gameweek_expectations")
        .select("player_id, minutes, goals, assists")
        .eq("gameweek_id", nextGameweek.id)
        .in("player_id", (players ?? []).map((player) => player.id))
        .returns<ExpectationRow[]>()
    : { data: [] };

  const expectationBy = new Map((expectations ?? []).map((row) => [row.player_id, row]));

  const total = count ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const pageHref = (target: number) => {
    const next = new URLSearchParams();
    if (search) next.set("q", search);
    if (position) next.set("position", position);
    if (params.club) next.set("club", params.club);
    if (activeLeagueId) next.set("league", activeLeagueId);
    if (ownerFilter) next.set("owner", ownerFilter);
    if (sort !== "name") next.set("sort", sort);
    if (target > 1) next.set("page", String(target));
    const value = next.toString();
    return value ? `/players?${value}` : "/players";
  };

  return (
    <main className="page">
      <div>
        <h1 className="page-title">Players</h1>
        {activeLeagueId ? (
          <p className="page-subtitle">
            Showing ownership in {myLeagues.find((row) => row.id === activeLeagueId)?.name}.
          </p>
        ) : null}
      </div>

      <form className="flex flex-wrap gap-2" suppressHydrationWarning>
        <input
          name="q"
          defaultValue={search}
          placeholder="Search name"
          className="input min-w-[12rem] flex-1"
          suppressHydrationWarning
        />
        <select
          name="position"
          defaultValue={position ?? ""}
          className="select"
          suppressHydrationWarning
        >
          <option value="">All positions</option>
          {POSITIONS.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        <select
          name="club"
          defaultValue={params.club ?? ""}
          className="select"
          suppressHydrationWarning
        >
          <option value="">All clubs</option>
          {clubs?.map((club) => (
            <option key={club.id} value={club.id}>
              {club.name}
            </option>
          ))}
        </select>

        {myLeagues.length > 1 ? (
          <select
            name="league"
            defaultValue={activeLeagueId ?? ""}
            className="select"
            suppressHydrationWarning
          >
            <option value="">No league</option>
            {myLeagues.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        ) : activeLeagueId ? (
          <input type="hidden" name="league" value={activeLeagueId} />
        ) : null}

        {activeLeagueId ? (
          <select
            name="owner"
            defaultValue={ownerFilter ?? ""}
            className="select"
            suppressHydrationWarning
          >
            <option value="">Everyone</option>
            <option value="free">Free agents</option>
            <option value="taken">Rostered</option>
          </select>
        ) : null}

        {/* Only offered with a league in context: points come from that
            league's scoring rules, so without one there is nothing to sort by. */}
        {activeLeagueId ? (
          <select name="sort" defaultValue={sort} className="select" suppressHydrationWarning>
            <option value="name">A to Z</option>
            <option value="points">Points this season</option>
          </select>
        ) : null}

        <button className="btn btn-ghost">Filter</button>
      </form>

      {error ? <p className="notice notice-error">{error.message}</p> : null}

      {truncated ? (
        <p className="notice notice-error">
          Only the first {ROW_CAP} players were read, so this list — and any sorting of it
          — is incomplete. Narrow the filters.
        </p>
      ) : null}

      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <p className="text-sm dim">
          {total} {total === 1 ? "player" : "players"}
          {total > PAGE_SIZE ? ` · page ${page} of ${lastPage}` : ""}
        </p>
        <AvailabilityKey />
      </div>

      <ul className="list">
        {players?.map((player) => {
          const owner = ownerBy.get(player.id);

          return (
            <li key={player.id} className="row">
              <PlayerAvatar src={player.photo_url} name={player.display_name} />
              <span className={`badge badge-${player.position}`}>{player.position}</span>
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                {activeLeagueId ? (
                  <Link
                    href={`/leagues/${activeLeagueId}/players/${player.id}`}
                    className="truncate font-medium hover:underline"
                  >
                    {player.display_name}
                  </Link>
                ) : (
                  <span className="truncate font-medium">{player.display_name}</span>
                )}
                <AvailabilityFlag
                  availability={player.availability}
                  news={player.news}
                  expectedReturn={player.expected_return}
                />
              </span>
              <span className="text-sm dim">{player.clubs?.short_name ?? "—"}</span>
              {/* Shown whenever a league is in context, not only when sorting by
                  it — ordering a list by a number it doesn't display just reads
                  as the order having gone wrong. */}
              {activeLeagueId ? (
                <span
                  className="numeric w-14 text-right text-sm"
                  title="Points scored this season under this league's rules"
                >
                  {seasonPoints.has(player.id) ? seasonPoints.get(player.id) : "–"}
                </span>
              ) : null}
              <span
                className="numeric w-24 text-right text-xs dim"
                title={
                  nextGameweek
                    ? `Expected for gameweek ${nextGameweek.number}: minutes, goals and assists`
                    : undefined
                }
              >
                {expectationBy.get(player.id)
                  ? `${Math.round(expectationBy.get(player.id)!.minutes)}' · ${Number(
                      expectationBy.get(player.id)!.goals,
                    ).toFixed(2)}g`
                  : "–"}
              </span>
              {activeLeagueId ? (
                <span
                  className={`w-24 truncate text-right text-xs ${owner ? "muted" : "dim"}`}
                  title={owner ?? "Free agent"}
                >
                  {owner ?? "free agent"}
                </span>
              ) : (
                <span className="numeric w-8 text-right text-xs dim">
                  {player.shirt_number ?? ""}
                </span>
              )}
            </li>
          );
        })}
        {players?.length === 0 ? (
          <li className="row justify-center py-6 text-sm dim">No players match that.</li>
        ) : null}
      </ul>

      {lastPage > 1 ? (
        <div className="flex items-center justify-between text-sm">
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className="muted hover:text-[var(--text)]">
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          <span className="numeric text-xs dim">
            {page} / {lastPage}
          </span>
          {page < lastPage ? (
            <Link href={pageHref(page + 1)} className="muted hover:text-[var(--text)]">
              Next →
            </Link>
          ) : (
            <span />
          )}
        </div>
      ) : null}
    </main>
  );
}
