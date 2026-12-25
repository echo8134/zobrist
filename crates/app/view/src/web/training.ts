import type { Client, TrainingResult } from "./api";
import type { BrowserResults } from "./rust/zobrist_browser";

type Rust = typeof import("./rust/zobrist_browser");
/** Where the browser keeps the results that the account does not have yet. */
export type Waiting = {
  entries(): TrainingResult[];
  add(entry: TrainingResult): void;
  remove(ids: readonly string[]): void;
};

/** The server takes 2 MB at a time, and one result has about 200 bytes. */
const entriesAtATime = 2000;

/** Each result has a key of its own, so that two tabs never write over each other. */
export function waitingResults(owner: string, storage: Storage): Waiting {
  const prefix = `zobrist.training.${owner}.`;
  return {
    entries: () =>
      Object.keys(storage)
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({
          id: key.slice(prefix.length),
          body: JSON.parse(storage.getItem(key) ?? "{}"),
        })),
    add({ id, body }) {
      try {
        storage.setItem(prefix + id, JSON.stringify(body));
      } catch {
        // When storage is unavailable the result lasts until the page is closed or the account has it.
      }
    },
    remove(ids) {
      for (const id of ids) storage.removeItem(prefix + id);
    },
  };
}

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_");
}

/** The training results of the account, with those that are still on their way there. */
export function trainingResults(
  api: Pick<Client, "syncTraining">,
  rust: Pick<Rust, "BrowserResults">,
  waiting: Waiting,
) {
  let results: BrowserResults = new rust.BrowserResults();
  /** Every result that this page has seen, so that none counts twice. */
  let known = new Map<string, TrainingResult>();
  /** Those of `known` that the account may lack. */
  let unsent = new Set<string>();
  /** The account has no room for these. They stay in the browser until the next visit. */
  const refused = new Set<string>();
  let marker: string | null = null;
  let last: Promise<void> = Promise.resolve();

  function learn(entry: TrainingResult) {
    if (known.has(entry.id)) return;
    known.set(entry.id, entry);
    results.add(entry.id, JSON.stringify(entry.body));
  }

  function keep(entry: TrainingResult) {
    learn(entry);
    unsent.add(entry.id);
  }

  function forget() {
    waiting.remove(waiting.entries().map(({ id }) => id));
    results.free();
    results = new rust.BrowserResults();
    known = new Map();
    unsent = new Set();
  }

  for (const entry of waiting.entries()) keep(entry);

  async function exchange() {
    /** What the account holds, while its list comes from the beginning. */
    let listed: Set<string> | undefined;
    for (;;) {
      const sent = [...unsent]
        .filter((id) => !refused.has(id))
        .slice(0, entriesAtATime)
        .flatMap((id) => known.get(id) ?? []);
      const news = await api.syncTraining(marker, sent);
      if (news.restart === "forget") forget();
      if (news.restart) listed = new Set();
      marker = news.marker;
      for (const { id } of news.refused) refused.add(id);
      const taken = news.entries.map(({ id }) => id);
      if (!news.restart && news.saving)
        taken.push(
          ...sent.map(({ id }) => id).filter((id) => !refused.has(id)),
        );
      for (const entry of news.entries) learn(entry);
      for (const id of taken) {
        unsent.delete(id);
        listed?.add(id);
      }
      waiting.remove(taken);
      if (news.more) continue;
      if (listed) {
        // An older copy of the account can lack results that it once had.
        for (const id of known.keys()) if (!listed.has(id)) unsent.add(id);
        listed = undefined;
      }
      if (!news.saving || [...unsent].every((id) => refused.has(id))) return;
    }
  }

  /** Only one exchange runs at a time. Without a connection the results wait for the next one. */
  function sync() {
    last = last.then(exchange).catch(() => {});
    return last;
  }

  return {
    sync,
    get results() {
      return results;
    },
    /** Keeps a new result and sends it to the account. */
    add(body: string) {
      const entry = { id: newId(), body: JSON.parse(body) };
      waiting.add(entry);
      keep(entry);
      void sync();
    },
  };
}
