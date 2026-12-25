import type { Answers } from "./answers";
import type { Client } from "./api";
import {
  finishComments,
  hasUnfinishedComment,
  textWithComment,
} from "./drafts";
import type { Games } from "./games";
import { type GameText, gameSaving, openText } from "./saving";

/** The open games of one tab of the browser, in the order of its board tabs. */
export type TabRecord = {
  tab: string;
  /** The account that the games belong to. */
  owner: string;
  /** Milliseconds since 1970. */
  written: number;
  boards: GameText[];
  /** The place of the selected game among the boards. */
  selected: number | null;
};

/** Where the browser keeps the records of its tabs. */
export type Shelf = {
  /** The name of this tab. A reload keeps it, and no other living tab has it. */
  tab(): Promise<string>;
  /** Takes the record of a closed tab, or tells that its tab still lives. */
  claim(tab: string): Promise<boolean>;
  records(): Promise<TabRecord[]>;
  put(record: TabRecord): Promise<void>;
  remove(tabs: string[]): Promise<void>;
  /** Tells the other tabs that only this account may leave games in the browser, or none. */
  announce(owner: string | null): void;
  /** Hears what other tabs announce. */
  hear(listener: (owner: string | null) => void): void;
};

/** The browser gives up the games of a player who does not return. */
const keptFor = 30 * 24 * 60 * 60 * 1000;

type Account = {
  owner: string;
  /** Settles once the games of the account are open again. */
  restored: Promise<void>;
  /** Another account signed in, or this one signed out, in another tab. Nothing may be kept. */
  forgotten: boolean;
  /** Until its record was read, a write could replace games that nobody has seen. */
  readable: boolean;
  selected: number | null;
  /** The games in the order that the player gave them. Newer ones may be missing. */
  order: number[];
  /** Games that could not be opened. Their text stays in the record. */
  unopened: GameText[];
  warning?: string;
};

/**
 * Keeps the open games of one page for the account that they belong to. They outlast a reload
 * and the end of a session. They go when the player signs out or another account signs in.
 */
export function boardKeeper(games: Games, shelf: Shelf) {
  let account: Account | undefined;
  let session: (AbortController & { api: Client }) | undefined;
  let writes = 0;
  let written = 0;
  let pending: Promise<void> = Promise.resolve();
  const saving = gameSaving(games, () => void write().catch(() => {}));

  shelf.hear((owner) => {
    if (!account || account.owner === owner) return;
    account.forgotten = true;
    // This tab can write its record after the other one has deleted them all.
    void writesDone()
      .then(shelf.tab)
      .then((tab) => shelf.remove([tab]))
      .catch(() => {});
  });
  void remaining().catch(() => {});

  /** The records that are young enough. The others go. */
  async function remaining() {
    const oldest = Date.now() - keptFor;
    const records = await shelf.records();
    const old = records.filter((record) => record.written < oldest);
    if (old.length) await shelf.remove(old.map(({ tab }) => tab));
    return records.filter((record) => record.written >= oldest);
  }

  /** Deletes the games of all accounts but this one, also those of tabs that are still open. */
  async function keepOnly(owner: string | null) {
    shelf.announce(owner);
    // A record on its way would outlast this.
    await writesDone();
    const records = await remaining();
    const others = records.filter((record) => record.owner !== owner);
    await shelf.remove(others.map(({ tab }) => tab));
    return records.filter((record) => record.owner === owner);
  }

  function ordered({ order }: Account) {
    const open = games.numbers();
    return [
      ...order.filter((game) => open.includes(game)),
      ...open.filter((game) => !order.includes(game)),
    ];
  }

  function writesDone() {
    return pending.catch(() => {});
  }

  /** Reads the games at once, so that a page can call this while it closes. */
  function write() {
    pending = store();
    return pending;
  }

  async function store() {
    if (!account || account.forgotten) return;
    writes += 1;
    const current = writes;
    if (!account.readable)
      throw new Error("The browser did not give access to its storage.");
    const { owner, selected, unopened } = account;
    const numbers = ordered(account);
    const place = numbers.indexOf(selected ?? -1);
    const boards = numbers.flatMap(
      (game) => textWithComment(games, game) ?? [],
    );
    const record = {
      owner,
      written: Date.now(),
      boards: [...boards, ...unopened],
      selected: place < 0 ? null : place,
    };
    await shelf.put({ tab: await shelf.tab(), ...record });
    written = Math.max(written, current);
  }

  function reopen(into: Account, text: GameText) {
    const { held } = text;
    const twin =
      held &&
      games.numbers().some((game) => games.text(game)?.held?.id === held.id);
    // Two boards of one analysis would save over each other.
    if (twin && held.pgn === text.pgn) return undefined;
    try {
      const { game } = openText(games, twin ? { ...text, held: null } : text);
      into.order.push(game);
      return game;
    } catch {
      into.unopened.push(text);
      return undefined;
    }
  }

  async function restore(into: Account) {
    // First, so that the tab of another account hears of this one at once.
    const own = await keepOnly(into.owner);
    const tab = await shelf.tab();
    const found = own.filter((record) => record.tab === tab);
    const closed: TabRecord[] = [];
    for (const record of own.toSorted((a, b) => b.written - a.written))
      if (record.tab !== tab && (await shelf.claim(record.tab)))
        closed.push(record);
    if (account !== into) return;
    for (const { boards, selected } of [...found, ...closed]) {
      const numbers = boards.map((text) => reopen(into, text));
      into.selected ??= numbers[selected ?? -1] ?? null;
    }
    const lost = into.unopened.length;
    if (lost)
      into.warning = `${lost === 1 ? "1 game" : `${lost} games`} could not be reopened. The browser still keeps the text.`;
    into.readable = true;
    // The games of closed tabs leave their old records only once this tab has them. The new date
    // keeps the games of a player who comes back but changes nothing.
    if (own.length) await write();
    await shelf.remove(closed.map((record) => record.tab));
  }

  function unsaved() {
    return games.numbers().filter((game) => games.picture(game)?.unsaved)
      .length;
  }

  /** Takes over the text that the player is still typing, then keeps all games. */
  function settle() {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement) focused.blur();
    return write();
  }

  return {
    /** How many open games have changes that the server does not have. */
    unsaved,
    /** Whether a save of any open game is on its way. */
    saving: saving.saving,
    /**
     * Closes the games of any other account at once and deletes them from the browser. The
     * answers of the session arrive after that, so show nothing of the account before.
     */
    async signIn(api: Client, owner: string): Promise<Answers> {
      session?.abort();
      session = Object.assign(new AbortController(), { api });
      const { signal } = session;
      if (account?.owner === owner) {
        account.forgotten = false;
        await keepOnly(owner).catch(() => {});
        if (account.readable) await write().catch(() => {});
      } else {
        games.clear();
        const next: Account = {
          owner,
          restored: Promise.resolve(),
          forgotten: false,
          readable: false,
          selected: null,
          order: [],
          unopened: [],
        };
        account = next;
        next.restored = restore(next).catch(() => {
          next.warning ??=
            "This browser cannot keep your open games. Save them before you close the page.";
        });
      }
      const current = account;
      await current.restored;
      return {
        ...saving.answers(api, signal),
        RestoreBoards: ({ type }) => {
          const { warning, selected } = current;
          delete current.warning;
          return {
            type,
            boards: ordered(current).flatMap((game) => {
              const picture = games.picture(game);
              return picture ? [{ game, picture }] : [];
            }),
            selected: games.numbers().find((game) => game === selected) ?? null,
            ...(warning !== undefined && { warning }),
          };
        },
        CheckpointBoards: async ({ type, boards, selected }) => {
          if (account === current) {
            current.order = boards;
            current.selected = selected;
            await write();
          }
          return { type };
        },
      };
    },
    /** Shows this open game first when the frame asks for the boards, and keeps it from now on. */
    async select(game: number) {
      if (!account) return;
      account.selected = game;
      await write().catch(() => {});
    },
    /**
     * The session has ended or the account was blocked. Call this before the page takes the
     * boards away. The games stay open out of sight for the same account. A client whose session
     * was already replaced changes nothing.
     */
    async leave(api: Client) {
      if (session?.api !== api) return;
      const kept = settle();
      finishComments(games);
      session?.abort();
      session = undefined;
      await kept.catch(() => {});
    },
    /** Saves every game with changes. Resolves to the reason when one of them was not saved. */
    saveAll: async () =>
      session ? saving.saveAll(session.api) : "Your session has ended.",
    /**
     * The player signs out, or their account is deleted. Closes all games and deletes them from
     * the browser. Wait for this before the page moves on to another address.
     */
    async signOut() {
      session?.abort();
      session = undefined;
      account = undefined;
      games.clear();
      await keepOnly(null).catch(() => {});
    },
    /** Keeps the games when the page closes, and warns while closing it could lose something. */
    watch(page: Window) {
      const closing = (event: BeforeUnloadEvent) => {
        const kept = !session && !account?.forgotten && written === writes;
        void settle().catch(() => {});
        const open =
          unsaved() > 0 ||
          saving.saving() ||
          hasUnfinishedComment(games.numbers());
        if (!kept && open) event.preventDefault();
      };
      const hide = () => void settle().catch(() => {});
      page.addEventListener("beforeunload", closing);
      page.addEventListener("pagehide", hide);
      return () => {
        page.removeEventListener("beforeunload", closing);
        page.removeEventListener("pagehide", hide);
      };
    },
  };
}

function settled<Result>(request: IDBRequest<Result>) {
  return new Promise<Result>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Holds a lock until the page is gone. */
function lock(name: string, options: LockOptions) {
  return new Promise<boolean>((resolve, reject) => {
    navigator.locks
      .request(name, options, (granted) => {
        resolve(!!granted);
        return granted ? new Promise(() => {}) : undefined;
      })
      .catch(reject);
  });
}

/** Keeps the records in IndexedDB, because a few large games are too much for `localStorage`. */
export function browserShelf(): Shelf {
  const key = "zobrist.tab";
  const others = new BroadcastChannel("zobrist.boards");
  const lockOf = (tab: string) => `zobrist.tab.${tab}`;
  let opened: Promise<IDBDatabase> | undefined;
  // Before the sign-in, or another tab would take this one for closed.
  const named = name();
  named.catch(() => {});

  function database() {
    opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("zobrist.boards", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("tabs", { keyPath: "tab" });
      settled(request).then(resolve, reject);
    });
    return opened;
  }

  async function change(work: (tabs: IDBObjectStore) => void) {
    const transaction = (await database()).transaction("tabs", "readwrite");
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    work(transaction.objectStore("tabs"));
    // A closing page hears no more events, so nothing may wait for one.
    transaction.commit();
    await done;
  }

  async function name() {
    const before = sessionStorage.getItem(key);
    if (before) {
      // After a reload the old page can take a moment to go. A duplicated tab waits in vain.
      const patience = { signal: AbortSignal.timeout(1000) };
      if (await lock(lockOf(before), patience).catch(() => false))
        return before;
    }
    const tab = crypto.randomUUID();
    await lock(lockOf(tab), {});
    sessionStorage.setItem(key, tab);
    return tab;
  }

  return {
    tab: () => named,
    claim: (tab) => lock(lockOf(tab), { ifAvailable: true }),
    async records() {
      const transaction = (await database()).transaction("tabs");
      return settled(transaction.objectStore("tabs").getAll());
    },
    put: (record) => change((tabs) => tabs.put(record)),
    remove: (names) =>
      change((tabs) => {
        for (const tab of names) tabs.delete(tab);
      }),
    announce: (owner) => others.postMessage(owner),
    hear(listener) {
      others.onmessage = ({ data }) => listener(data);
    },
  };
}
