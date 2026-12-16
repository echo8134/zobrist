import { browser, expect } from "@wdio/globals";
import type { CollectionFile } from "../src/generated/CollectionFile";
import { documentTab, showFiles } from "./library";

type Choice = "File" | "Folder" | "New" | "Engine";
type Picker =
  | "PickCollectionFile"
  | "PickPgnPath"
  | "PickNewDatabasePath"
  | "PickEnginePath";

/** WebDriver cannot drive the system dialog. Only its next answer is supplied by the test. */
export async function answerNextPicker<T extends Picker>(
  type: T,
  selection: (T extends "PickCollectionFile" ? CollectionFile : string) | null,
  session: WebdriverIO.Browser = browser,
) {
  await session.execute(
    `
      const [answer] = arguments;
      const original = window.fetch;
      const endpoint = window.__TAURI_INTERNALS__.convertFileSrc("answer", "ipc");
      window.fetch = function(input, options) {
        if (String(input) === endpoint && typeof options?.body === "string") {
          const request = JSON.parse(options.body).request;
          if (request?.type === answer.type) {
            window.fetch = original;
            window.pickerRequest = request;
            return Promise.resolve(Response.json(answer, {
              headers: { "Tauri-Response": "ok" },
            }));
          }
        }
        return original.call(window, input, options);
      };
      delete window.pickerRequest;
    `,
    type === "PickCollectionFile"
      ? { type, file: selection }
      : { type, path: selection },
  );
}

export async function openFile(
  app: WebdriverIO.Browser,
  file: CollectionFile | null,
) {
  const open = () => app.$("main:not([hidden])").$("button=Open file…");
  if (!(await open().isExisting())) await showFiles(app);
  await expect(open()).toBeEnabled();
  await answerNextPicker("PickCollectionFile", file, app);
  await open().click();
  await app.waitUntil(() =>
    app.execute<boolean, []>("return Boolean(window.pickerRequest)"),
  );
}

export async function pick(
  choice: Choice,
  path: string | null,
  session: WebdriverIO.Browser = browser,
) {
  if (choice === "File")
    return openFile(session, path === null ? null : { kind: "Pgn", path });
  const main = () => session.$("main:not([hidden])");
  if (
    choice !== "Engine" &&
    !(await main()
      .$(choice === "New" ? "button=New PGN…" : "button=Open folder…")
      .isExisting())
  )
    await showFiles(session);
  const requestType = choice === "Engine" ? "PickEnginePath" : "PickPgnPath";
  await answerNextPicker(requestType, path, session);
  if (choice === "Engine") {
    await main().$("aria/Add engine…").click();
  } else if (choice === "New") {
    await main().$("aria/New PGN…").click();
  } else {
    await main().$("aria/Open folder…").click();
  }
  await session.waitUntil(async () =>
    Boolean(await session.execute("return window.pickerRequest")),
  );
  if (choice === "Engine") return;
  expect(await session.execute("return window.pickerRequest.choice")).toBe(
    choice,
  );
  return session.execute("return window.pickerRequest.folder");
}

export async function startImport(
  app: WebdriverIO.Browser,
  source: string | CollectionFile | null,
  destination: string | null,
) {
  // Archive imports can open the destination dialog immediately.
  if (source !== null)
    await answerNextPicker("PickNewDatabasePath", destination, app);
  const file: CollectionFile | null =
    typeof source === "string" ? { kind: "Pgn", path: source } : source;
  await openFile(app, file);
  if (file?.kind === "Pgn") {
    await expect(documentTab(app, file.path)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const convert = app
      .$("main:not([hidden])")
      .$("button=Convert to database…");
    await expect(convert).toBeEnabled();
    await convert.click();
  }
  const lastPicker =
    source === null ? "PickCollectionFile" : "PickNewDatabasePath";
  await app.waitUntil(() =>
    app.execute<boolean, [string]>(
      "return window.pickerRequest?.type === arguments[0]",
      lastPicker,
    ),
  );
}

export async function importPgn(
  app: WebdriverIO.Browser,
  source: string | CollectionFile | null,
  destination: string | null,
) {
  await startImport(app, source, destination);
  if (source && destination) {
    await expect(documentTab(app, destination)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  } else {
    await expect(
      app.$("main:not([hidden])").$("button=Open file…"),
    ).toBeEnabled();
  }
}
