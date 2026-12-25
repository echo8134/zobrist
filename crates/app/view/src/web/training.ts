type Rust = typeof import("./rust/zobrist_browser");

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_");
}

/**
 * The results of this account at puzzles. They stay in this browser, each under a key of its own,
 * so that two tabs never write over each other.
 */
export function trainingResults(
  owner: string,
  rust: Pick<Rust, "BrowserResults">,
  storage: Storage,
) {
  const prefix = `zobrist.training.${owner}.`;
  const results = new rust.BrowserResults();
  const known = new Set<string>();

  function learn(id: string, body: string) {
    if (known.has(id)) return;
    known.add(id);
    results.add(id, body);
  }

  return {
    /** Another tab may have added some since. Rust passes over what it cannot read. */
    read() {
      for (const key of Object.keys(storage)) {
        const body = key.startsWith(prefix) && storage.getItem(key);
        if (body) learn(key.slice(prefix.length), body);
      }
      return results;
    },
    add(body: string) {
      const id = newId();
      learn(id, body);
      try {
        storage.setItem(prefix + id, body);
      } catch {
        // When storage is unavailable the result lasts until the page is closed.
      }
    },
  };
}
