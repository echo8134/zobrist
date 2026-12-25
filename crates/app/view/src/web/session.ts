import type { Answers } from "./answers";
import type { Client } from "./api";
import { type GameText, gameSaving, type OpenGames, openText } from "./saving";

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
};

type Account = {
  owner: string;
  /** Settles once the games of the account are open again. */
  restored: Promise<void>;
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
 * Keeps the open games of one page for the account that they belong to. They outlast a reload,
 * the end of a session and a new sign-in, and they go when another account signs in.
 */
export function boardKeeper(games: OpenGames, shelf: Shelf) {
  let account: Account | undefined;
  let session: AbortController | undefined;
  let writes = 0;
  let written = 0;
  const saving = gameSaving(games, () => void write().catch(() => {}));

  function ordered({ order }: Account) {
    const open = games.numbers();
    return [
      ...order.filter((game) => open.includes(game)),
      ...open.filter((game) => !order.includes(game)),
    ];
  }

  /** Reads the games at once, so that a page can call this while it closes. */
  async function write() {
    if (!account) return;
    writes += 1;
    const current = writes;
    if (!account.readable)
      throw new Error("The browser did not give access to its storage.");
    const { owner, selected, unopened } = account;
    const numbers = ordered(account);
    const place = numbers.indexOf(selected ?? -1);
    const boards = numbers.flatMap((game) => games.text(game) ?? []);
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
    const tab = await shelf.tab();
    const records = await shelf.records();
    const foreign = records.filter(({ owner }) => owner !== into.owner);
    await shelf.remove(foreign.map((record) => record.tab));
    const own = records.filter(({ owner }) => owner === into.owner);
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
    if (closed.length === 0) return;
    // The games of closed tabs leave their old records only once this tab has them.
    await write();
    await shelf.remove(closed.map((record) => record.tab));
  }

  function unsaved() {
    return games.numbers().some((game) => games.picture(game)?.unsaved);
  }

  /** Takes over the text that the player is still typing, then keeps all games. */
  function settle() {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement) focused.blur();
    return write();
  }

  return {
    /** Whether any open game has changes that the server does not have. */
    unsaved,
    /** Whether a save of any open game is on its way. */
    saving: saving.saving,
    /** Closes the games of any other account at once. The answers are those of this session. */
    signIn(api: Client, owner: string): Answers {
      session?.abort();
      session = new AbortController();
      if (account?.owner !== owner) {
        games.clear();
        const next: Account = {
          owner,
          restored: Promise.resolve(),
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
      return {
        ...saving.answers(api, session.signal),
        RestoreBoards: async ({ type }) => {
          await current.restored;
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
          await current.restored;
          if (account === current) {
            current.order = boards;
            current.selected = selected;
            await write();
          }
          return { type };
        },
      };
    },
    /**
     * Ends the session, before the page takes the boards away. The games stay open out of sight
     * for the same account. Wait for the answer before the page moves on to another address.
     */
    async leave() {
      const kept = settle();
      session?.abort();
      session = undefined;
      await kept.catch(() => {});
    },
    /** Keeps the games when the page closes, and warns while closing it could lose something. */
    watch(page: Window) {
      const closing = (event: BeforeUnloadEvent) => {
        const kept = !session && written === writes;
        void settle().catch(() => {});
        if (!kept && (unsaved() || saving.saving())) event.preventDefault();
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
  };
}
