import "./public.css";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { ReadOnlyBoard } from "../board/Board";
import { IconButton } from "../controls/IconButton";
import type { MoveSquares } from "../generated/MoveSquares";

const version = "0.3.0";
const repository = "https://github.com/echo8134/zobrist";
const downloads = `${repository}/releases/download/v${version}`;
const appImage = `zobrist_${version}_amd64.AppImage`;
const commandLine = "zobrist-x86_64-unknown-linux-gnu.tar.gz";
const exampleGames = `https://raw.githubusercontent.com/echo8134/zobrist/v${version}/crates/cli/tests/fixtures/clean.pgn`;

type Page = "docs" | "download";
const titles = {
  docs: "Your first game · zobrist",
  download: "Download desktop · zobrist",
};

export function publicPage(hash: string): Page | undefined {
  if (hash === "#docs") return "docs";
  if (hash === "#download") return "download";
  return undefined;
}

/** The public page in the address. While `locked`, the open work stays on screen instead. */
export function usePublicPage(locked: boolean) {
  const [page, setPage] = useState(() => publicPage(location.hash));
  useEffect(() => {
    function follow() {
      if (locked) {
        // Browser back must not unmount a workspace or a draft that lives only in this tab.
        history.replaceState(null, "", location.pathname);
        setPage(undefined);
        return;
      }
      flushSync(() => setPage(publicPage(location.hash)));
      window.scrollTo(0, 0);
      document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    }
    if (locked) follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [locked]);
  const shown = locked ? undefined : page;
  useEffect(() => {
    document.title = shown ? titles[shown] : "zobrist";
  }, [shown]);
  return shown;
}

export function Brand() {
  return (
    <strong className="brand">
      <img src="/pieces/cburnett/wN.svg" alt="" />
      zobrist
    </strong>
  );
}

export function PublicHeader({ page }: { page?: Page }) {
  return (
    <header className="top">
      <Brand />
      <nav aria-label="Zobrist">
        <a href="#docs" aria-current={page === "docs" ? "page" : undefined}>
          Docs
        </a>
        <a
          href="#download"
          aria-current={page === "download" ? "page" : undefined}
        >
          Download desktop
        </a>
        <a
          href="#sign-in"
          className="enter"
          aria-current={page ? undefined : "page"}
        >
          Sign in
        </a>
      </nav>
    </header>
  );
}

export function PublicView({ page }: { page: Page }) {
  return (
    <div className="public">
      <PublicHeader page={page} />
      {page === "docs" ? <Docs /> : <DownloadDesktop />}
    </div>
  );
}

type Step = { san: string; fen: string; lastMove: MoveSquares; note: string };

// Snapshots from the Rust game endpoint for clean.pgn and its g6 line keep the guide usable without a private collection.
const opening: Step[] = [
  {
    san: "e4",
    fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
    lastMove: { from: "e2", to: "e4" },
    note: "White opens the way for the queen and a bishop.",
  },
  {
    san: "e5",
    fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2",
    lastMove: { from: "e7", to: "e5" },
    note: "Black does the same.",
  },
  {
    san: "Qh5",
    fen: "rnbqkbnr/pppp1ppp/8/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR b KQkq - 1 2",
    lastMove: { from: "d1", to: "h5" },
    note: "The queen attacks the pawn on e5 and looks at f7.",
  },
  {
    san: "Nc6",
    fen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3",
    lastMove: { from: "b8", to: "c6" },
    note: "The knight defends the pawn on e5.",
  },
  {
    san: "Bc4",
    fen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3",
    lastMove: { from: "f1", to: "c4" },
    note: "Queen and bishop both aim at f7. Black must stop the mate.",
  },
];

const mate: Step = {
  san: "Qxf7#",
  fen: "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4",
  lastMove: { from: "h5", to: "f7" },
  note: "Checkmate. The bishop on c4 protects the queen, so the king on e8 cannot take it.",
};

export const gameLines: Record<"played" | "saved", Step[]> = {
  played: [
    ...opening,
    {
      san: "Nf6??",
      fen: "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
      lastMove: { from: "g8", to: "f6" },
      note: "The knight attacks the queen but overlooks the mate on f7.",
    },
    mate,
  ],
  saved: [
    ...opening,
    {
      san: "g6",
      fen: "r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4",
      lastMove: { from: "g7", to: "g6" },
      note: "The pawn blocks the queen’s path to f7 and attacks the queen on h5.",
    },
    {
      san: "Qf3",
      fen: "r1bqkbnr/pppp1p1p/2n3p1/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR b KQkq - 1 4",
      lastMove: { from: "h5", to: "f3" },
      note: "The queen retreats and aims at f7 again. Now Nf6 is a good reply.",
    },
  ],
};

function Position({ step }: { step: Step }) {
  return (
    <div
      className="position"
      data-piece-set="cburnett"
      data-board-palette="fjord"
    >
      <ReadOnlyBoard
        fen={step.fen}
        bottomSide="white"
        lastMove={step.lastMove}
      />
    </div>
  );
}

export function MissedMate() {
  return (
    <figure>
      <Position step={mate} />
      <figcaption>
        <strong>4. Qxf7#</strong> One pawn move could stop mate.{" "}
        <a href="#docs">Find Black’s defense</a>
      </figcaption>
    </figure>
  );
}

function FirstGame() {
  const [{ line, ply }, setPlace] = useState<{
    line: keyof typeof gameLines;
    ply: number;
  }>({ line: "played", ply: opening.length });
  const step = gameLines[line][ply - 1] ?? mate;

  function moves(of: typeof line, from: number, to: number) {
    return gameLines[of].slice(from, to).map((move, index) => {
      const target = from + index + 1;
      const number = Math.ceil(target / 2);
      const prefix = target % 2 ? `${number}. ` : index ? "" : `${number}… `;
      return (
        <button
          type="button"
          key={move.san}
          aria-current={move === step}
          onClick={() => setPlace({ line: of, ply: target })}
        >
          {prefix && <span>{prefix}</span>}
          {move.san}
        </button>
      );
    });
  }

  return (
    <section className="firstGame" aria-label="Alpha vs Beta">
      <Position step={step} />
      <div className="panel">
        <div className="bar">
          <h2>
            Alpha vs Beta <span>1-0</span>
          </h2>
          <div className="stepping">
            <IconButton
              name="Previous move"
              icon={ChevronLeft}
              disabled={ply === 1}
              onClick={() => setPlace({ line, ply: ply - 1 })}
            />
            <IconButton
              name="Next move"
              icon={ChevronRight}
              disabled={ply === gameLines[line].length}
              onClick={() => setPlace({ line, ply: ply + 1 })}
            />
          </div>
        </div>
        <div className="moves">
          {moves("played", 0, 6)}
          <div className="variation">({moves("saved", 5, 7)})</div>
          {moves("played", 6, 7)}
        </div>
        <p className="note" aria-live="polite">
          <strong>{step.san}</strong> {step.note}
        </p>
      </div>
    </section>
  );
}

function Docs() {
  return (
    <main className="guide">
      <div className="lead">
        <h1 tabIndex={-1}>Play through your first game</h1>
        <p>
          White delivers mate in four moves. Choose a move to see it on the
          board and find how Black could have escaped. No account or chess
          engine required.
        </p>
      </div>
      <FirstGame />
      <div className="paths">
        <section>
          <h2>Open it in the desktop app</h2>
          <ol>
            <li>
              <a href="#download">Download and start Zobrist</a> on Linux
              x86-64.
            </li>
            <li>
              Save <a href={exampleGames}>the two example games</a> as{" "}
              <code>clean.pgn</code>. If your browser shows the moves as text,
              press <kbd>Ctrl+S</kbd> and keep the <code>.pgn</code> extension.
            </li>
            <li>
              Choose <strong>Files → Open → PGN file…</strong> and select{" "}
              <code>clean.pgn</code>. The list shows Alpha vs Beta and Gamma vs
              Delta.
            </li>
            <li>
              Open <strong>1</strong> and select <strong>Qxf7#</strong> in the
              move list. The black king on e8 is highlighted in red.
            </li>
            <li>
              Select <strong>g6</strong> in parentheses. Press <kbd>→</kbd> to
              see the queen retreat and <kbd>←</kbd> to go back. Your PGN file
              stays unchanged.
            </li>
          </ol>
        </section>
        <section>
          <h2>Save an analysis in the browser</h2>
          <ol>
            <li>
              Sign in with your access code, or with Google where it is offered.
            </li>
            <li>
              Open a game under <strong>References</strong> and choose{" "}
              <strong>Analyze game</strong>.
            </li>
            <li>
              Edit the title or the PGN and choose{" "}
              <strong>Save analysis</strong>. Save before you close the tab.
            </li>
            <li>
              Find it again under <strong>My analyses</strong>. Every save keeps
              the earlier versions, and other players cannot open them.
            </li>
          </ol>
          <a className="primary" href="#sign-in">
            Go to sign-in
          </a>
        </section>
      </div>
    </main>
  );
}

function DownloadDesktop() {
  return (
    <main className="guide">
      <div className="lead">
        <h1 tabIndex={-1}>Zobrist for your desktop</h1>
        <p>
          Open PGN files, play through games and keep your notes on your own
          computer. The app works offline without an account.
        </p>
      </div>
      <section className="release panel" aria-label="Desktop app">
        <dl>
          <div>
            <dt>Version</dt>
            <dd>{version}</dd>
          </div>
          <div>
            <dt>Platform</dt>
            <dd>Linux x86-64</dd>
          </div>
          <div>
            <dt>File</dt>
            <dd>{appImage}</dd>
          </div>
        </dl>
        <a className="primary" href={`${downloads}/${appImage}`}>
          <Download /> Download AppImage
        </a>
        <p>
          This is the only desktop build of this version.{" "}
          <a href={`${repository}/releases/tag/v${version}`}>
            Read the release notes
          </a>
        </p>
      </section>
      <div className="paths">
        <section>
          <h2>Start it on Linux</h2>
          <p>
            Open a terminal in the folder with the AppImage. Make the file
            executable and run it.
          </p>
          <pre>
            <code>{`chmod u+x ${appImage}\n./${appImage}`}</code>
          </pre>
          <p>If it cannot start because FUSE is unavailable, run this.</p>
          <pre>
            <code>{`APPIMAGE_EXTRACT_AND_RUN=1 ./${appImage}`}</code>
          </pre>
          <p>
            <a href="#docs">Play through your first game</a> or read the{" "}
            <a href="https://docs.appimage.org/introduction/quickstart.html">
              AppImage quickstart guide
            </a>
            .
          </p>
        </section>
        <section>
          <h2>Looking for the command line?</h2>
          <p>
            The CLI is a separate program for the terminal. It has no board or
            window, and the desktop app does not need it.
          </p>
          <p>
            <a href={`${downloads}/${commandLine}`}>
              Download the CLI {version} for Linux x86-64
            </a>
          </p>
        </section>
      </div>
    </main>
  );
}
