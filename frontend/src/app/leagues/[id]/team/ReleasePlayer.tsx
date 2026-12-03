import AvailabilityFlag from "@/components/AvailabilityFlag";

import { dropPlayer } from "./actions";

export type Releasable = {
  id: string;
  name: string;
  position: string;
  club: string;
  availability: string | null;
  news: string | null;
  expectedReturn: string | null;
  reserved: boolean;
};

/**
 * Release a player without signing a replacement.
 *
 * Behind a details element on purpose. Dropping is rare and irreversible — the
 * player goes back into the pool and anyone can take him — so it should take a
 * deliberate tap to even see the buttons, rather than sitting open next to the
 * things people press every week.
 *
 * The rule is enforced in drop_player, not here: eleven players left and every
 * position minimum still met. Showing a button that the database will refuse is
 * better than hiding one it would have allowed, because the refusal explains
 * itself and a missing button doesn't.
 */
export default function ReleasePlayer({
  leagueId,
  squad,
}: {
  leagueId: string;
  squad: Releasable[];
}) {
  if (squad.length === 0) return null;

  return (
    <details className="card">
      <summary className="cursor-pointer text-sm font-semibold">Release a player</summary>

      <p className="mt-3 text-xs dim">
        Drops him from your squad without signing anyone. He returns to the free agent
        pool immediately, where anyone can claim him. Allowed as long as you keep eleven
        players and still meet your position minimums.
      </p>

      <ul className="list mt-3">
        {squad.map((player) => (
          <li key={player.id} className="row gap-2">
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-sm font-medium">{player.name}</span>
                {player.reserved ? (
                  <span
                    className="shrink-0 rounded px-1 text-[9px] font-bold"
                    style={{ background: "rgb(251 191 36 / 0.2)", color: "var(--warning)" }}
                  >
                    IR
                  </span>
                ) : null}
              </span>
              <span className="block text-xs dim">
                {player.position} · {player.club}
              </span>
              <AvailabilityFlag
                availability={player.availability}
                news={player.news}
                expectedReturn={player.expectedReturn}
              />
            </span>

            <form action={dropPlayer}>
              <input type="hidden" name="league_id" value={leagueId} />
              <input type="hidden" name="player_id" value={player.id} />
              <button className="btn btn-ghost btn-sm" type="submit">
                Drop
              </button>
            </form>
          </li>
        ))}
      </ul>
    </details>
  );
}
