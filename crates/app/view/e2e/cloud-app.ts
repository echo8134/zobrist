import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupWdioSession, startWdioSession } from "@wdio/tauri-service";
import { freePort, makeProfile } from "./desktop-session";

export const code = "synthetic-preview-code-0123456789abcdef";

/** The app takes the code from its standard input, which the driver leaves empty. */
export async function withCloudApp(
  work: string,
  origin: string,
  visit: (app: WebdriverIO.Browser) => Promise<void>,
) {
  const codeFile = join(work, "code");
  writeFileSync(codeFile, `${code}\n`);
  const launcher = join(work, "launch");
  writeFileSync(
    launcher,
    '#!/bin/sh\nexec "$ZOBRIST_TEST_APP" "$@" <"$ZOBRIST_TEST_CODE_FILE"\n',
    { mode: 0o755 },
  );
  const data = join(work, "data");
  makeProfile(data);
  const session = await startWdioSession(
    {
      browserName: "tauri",
      "tauri:options": { application: launcher },
      "wdio:tauriServiceOptions": { appArgs: [] },
    },
    {
      driverProvider: "embedded",
      embeddedPort: await freePort(),
      env: {
        ZOBRIST_TEST_APP: fileURLToPath(
          new URL("../../../../target/debug/zobrist-app", import.meta.url),
        ),
        ZOBRIST_TEST_CODE_FILE: codeFile,
        ZOBRIST_CLOUD_ORIGIN: origin,
        ZOBRIST_TEST_BROWSER_DIR: work,
        ZOBRIST_TEST_PROFILE_ROOT: data,
        XDG_DATA_HOME: data,
        XDG_CACHE_HOME: join(work, "cache"),
      },
    },
  );
  session.options.connectionRetryCount = 0;
  try {
    await session.switchToWindow("main");
    await visit(session);
  } finally {
    await cleanupWdioSession(session);
  }
}
