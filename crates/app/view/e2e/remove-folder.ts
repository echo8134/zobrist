import { rmSync } from "node:fs";

/**
 * WebKit's helper processes can still write to the profile for a moment after the app has exited.
 * The `maxRetries` of `rmSync` gives up on a folder that fills up again, so this tries it anew.
 */
export function removeFolder(path: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      const full =
        error instanceof Error && "code" in error && error.code === "ENOTEMPTY";
      if (!full || attempt === 40) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}
