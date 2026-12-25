type Rust = typeof import("./rust/zobrist_browser");

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_");
}

const prefixOf = (owner: string) => `zobrist.training.${owner}.`;

/** Deletes the results of an account that the player has deleted. A sign-out keeps them. */
export function forgetResults(
  owner: string,
  storage: () => Storage = () => window.localStorage,
) {
  try {
    const kept = storage();
    for (const key of Object.keys(kept))
      if (key.startsWith(prefixOf(owner))) kept.removeItem(key);
  } catch {
    // A browser that denies its storage has kept none.
  }
}

/**
 * The results of this account at puzzles. They stay in this browser, each under a key of its own,
 * so that two tabs never write over each other.
 */
export function trainingResults(
  owner: string,
  rust: Pick<Rust, "BrowserResults">,
  // A browser that denies its storage throws already when a page asks for it.
  storage: () => Storage,
) {
  const prefix = prefixOf(owner);
  const results = new rust.BrowserResults();
  const known = new Set<string>();

  function learn(id: string, body: string) {
    if (known.has(id)) return;
    known.add(id);
    results.add(id, body);
  }

  function stored() {
    try {
      const kept = storage();
      return Object.keys(kept)
        .filter((key) => key.startsWith(prefix))
        .map((key) => [key.slice(prefix.length), kept.getItem(key)] as const);
    } catch {
      return [];
    }
  }

  return {
    /** Another tab may have added some since. Rust passes over what it cannot read. */
    read() {
      for (const [id, body] of stored()) if (body) learn(id, body);
      return results;
    },
    add(body: string) {
      const id = newId();
      learn(id, body);
      try {
        storage().setItem(prefix + id, body);
      } catch {
        // When storage is unavailable the result lasts until the page is closed.
      }
    },
  };
}
