import { Download, Trash2 } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";
import type { PageApp } from "../../component";
import { DownloadProgress } from "../../controls/DownloadProgress";
import exercisePage from "../../controls/ExercisePage.module.css";
import { IconButton } from "../../controls/IconButton";
import { PageToolbar, ToolbarChoice } from "../../controls/PageToolbar";
import type { PuzzlePackage } from "../../generated/PuzzlePackage";
import type { PuzzleStart } from "../../generated/PuzzleStart";
import { ask, errorText } from "../../ipc";
import { showGame } from "./Positions";
import { type PuzzleSource, Puzzles } from "./Puzzles";
import styles from "./TacticsPage.module.css";

const { page } = exercisePage;
const { game, packages: packageList, size } = styles;

/** The ratings of a package, with its part where the range has several. */
export function ratings({
  minRating,
  maxRating,
  part,
}: Pick<PuzzlePackage, "minRating" | "maxRating" | "part">) {
  const range =
    maxRating === null
      ? `${minRating} and up`
      : minRating === 0
        ? `Up to ${maxRating}`
        : `${minRating}–${maxRating}`;
  return part === 1 ? range : `${range}, part ${part}`;
}

/** Another part comes up for download once the player has the one before it. */
export function offered(packages: readonly PuzzlePackage[]) {
  return packages.filter(
    ({ minRating, part, downloaded }) =>
      downloaded ||
      part === 1 ||
      packages.some(
        (other) =>
          other.minRating === minRating &&
          other.part === part - 1 &&
          other.downloaded,
      ),
  );
}

/** The download that is running. It goes on while the player looks at another page. */
let running: { id: string; finished: Promise<unknown> } | undefined;
function startDownload(id: string) {
  const finished = ask({ type: "DownloadPuzzlePackage", id }).finally(() => {
    running = undefined;
  });
  running = { id, finished };
  return running;
}

/** The packages of ready-made puzzles. A device that cannot open any has no list. */
export function usePackages(active: boolean) {
  const [packages, setPackages] = useState<PuzzlePackage[] | null>(null);
  const [signIn, askToSignIn] = useState(false);
  const [loading, setLoading] = useState<string>();
  const [problem, report] = useState<string>();
  const read = useCallback(async () => {
    try {
      const { packages, signIn } = await ask({ type: "ListPuzzlePackages" });
      setPackages(packages);
      askToSignIn(signIn);
    } catch (cause) {
      report(errorText(cause));
    }
  }, []);
  const change = useCallback(
    async (request: Promise<unknown>) => {
      report(undefined);
      try {
        await request;
      } catch (cause) {
        report(errorText(cause));
      }
      await read();
    },
    [read],
  );
  const follow = useCallback(
    async ({ id, finished }: NonNullable<typeof running>) => {
      setLoading(id);
      await change(finished);
      setLoading(undefined);
    },
    [change],
  );
  useEffect(() => {
    if (!active) return;
    report(undefined);
    void read();
    if (running) void follow(running);
  }, [active, read, follow]);
  return {
    packages,
    /** Whether the player has to sign in to see what there is. */
    signIn,
    loading,
    problem,
    download: (id: string) => void follow(startDownload(id)),
    remove: (id: string) => change(ask({ type: "RemovePuzzlePackage", id })),
    /** Tells why a package did not open. A damaged one is no longer among the downloaded ones. */
    refuse: (cause: unknown) => void change(Promise.reject(cause)),
  };
}

/** Training stays on this device. Only the downloads need the account. */
export function SignInForPackages({ app }: { app: PageApp }) {
  return (
    <section className={packageList} aria-label="Ready-made puzzles">
      <h2>Ready-made puzzles</h2>
      <p>
        With a free Zobrist account you can download puzzles from Lichess by
        their rating. After the download you solve them without a connection.
      </p>
      <button
        type="button"
        className="actionButton"
        onClick={() => app.tell("connectAccount", { service: "Zobrist" })}
      >
        Sign in…
      </button>
    </section>
  );
}

export function PackageList({
  packages,
  loading,
  download,
  remove,
  solve,
}: {
  packages: readonly PuzzlePackage[];
  /** The package that is on its way. */
  loading: string | undefined;
  download: (id: string) => void;
  remove: (id: string) => void;
  solve: (id: string) => void;
}) {
  return (
    <section className={packageList} aria-label="Ready-made puzzles">
      <h2>Ready-made puzzles</h2>
      <p>
        Choose puzzles by their rating on Lichess. One that you solve comes back
        after some days, and one that you miss stays in the list.
      </p>
      <ul>
        {offered(packages).map((offer) => {
          const { id, puzzles, bytes, downloaded } = offer;
          const name = ratings(offer);
          return (
            <li key={id}>
              <strong>{name}</strong>
              <span className={size}>
                {puzzles.toLocaleString("en")} puzzles
                {!downloaded && ` · ${(bytes / 1e6).toFixed(1)} MB`}
              </span>
              {loading === id ? (
                <DownloadProgress
                  bytes={bytes}
                  finishing="Checking the puzzles…"
                  poll={async () =>
                    (await ask({ type: "PollPuzzleDownload" })).download
                      ?.received ?? 0
                  }
                  cancel={async () => {
                    await ask({ type: "CancelPuzzleDownload" });
                    return true;
                  }}
                />
              ) : downloaded ? (
                <>
                  <button
                    type="button"
                    className="actionButton"
                    aria-label={`Solve ${name}`}
                    onClick={() => solve(id)}
                  >
                    Solve
                  </button>
                  <IconButton
                    name={`Delete ${name}`}
                    title="Delete the download. Your results stay."
                    icon={Trash2}
                    onClick={() => remove(id)}
                  />
                </>
              ) : (
                <button
                  type="button"
                  className="actionButton"
                  aria-label={`Download ${name}`}
                  disabled={loading !== undefined}
                  onClick={() => download(id)}
                >
                  <Download aria-hidden="true" />
                  Download
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p className={game}>
        The puzzles and their ratings come from the open database of Lichess
        (CC0).
      </p>
    </section>
  );
}

function packagePuzzles(id: string, total: number): PuzzleSource {
  return {
    async look(from, all) {
      const { puzzles, known, due, next } = await ask({
        type: "ListPackagePuzzles",
        id,
        from,
        all,
      });
      return {
        found: puzzles,
        next,
        seen: next === null ? total : next - 1,
        known: { count: known, due },
      };
    },
    answer: (question) => ask({ type: "AnswerPackagePuzzle", id, ...question }),
    open: (app, number) =>
      showGame(app, ask({ type: "OpenPackagePuzzle", id, number }), number),
    waiting: (from) =>
      `Looking for puzzles from number ${from.toLocaleString("en")} on…`,
    empty: <p>There are no puzzles from this rating on.</p>,
  };
}

/** The puzzles of a downloaded package, from the rating that the player chooses. */
export function PackageContents({
  opened,
  app,
  active,
  refuse,
  children,
}: {
  opened: PuzzlePackage;
  app: PageApp;
  active: boolean;
  /** Hears why the package did not open. */
  refuse: (cause: unknown) => void;
  children: ReactNode;
}) {
  const { id, puzzles } = opened;
  const [starts, setStarts] = useState<PuzzleStart[]>();
  const [start, setStart] = useState(1);
  const [all, showAll] = useState(false);
  const [problem, report] = useState<string>();
  // A new list of the packages has new objects for the same package.
  const source = useMemo(() => packagePuzzles(id, puzzles), [id, puzzles]);
  const refused = useEffectEvent((cause: unknown) => {
    report(errorText(cause));
    refuse(cause);
  });
  useEffect(() => {
    let current = true;
    ask({ type: "OpenPuzzlePackage", id }).then(
      ({ starts }) => {
        if (current) setStarts(starts);
      },
      (cause) => {
        if (current) refused(cause);
      },
    );
    return () => {
      current = false;
    };
  }, [id]);
  return (
    <>
      <PageToolbar name="Tactics">
        {children}
        {starts && (
          <>
            <ToolbarChoice
              name="Start at"
              choices={starts.map(
                ({ rating, number }) => [number, `From ${rating}`] as const,
              )}
              value={start}
              choose={setStart}
            />
            <ToolbarChoice
              name="Show"
              choices={[
                [false, "Left to solve"],
                [true, "All puzzles"],
              ]}
              value={all}
              choose={showAll}
            />
          </>
        )}
      </PageToolbar>
      <div className={page}>
        {problem && <p role="alert">{problem}</p>}
        {starts && (
          <Puzzles
            key={`${all} ${start}`}
            source={source}
            start={start}
            all={all}
            app={app}
            active={active}
          />
        )}
      </div>
    </>
  );
}
