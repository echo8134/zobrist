import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { clock } from "./Accounts";
import type { ServerStatus } from "./api";
import { StatusList } from "./Server";

const values = (status: ServerStatus) =>
  [
    ...renderToStaticMarkup(<StatusList status={status} />).matchAll(
      /<dt>([^<]*)<\/dt><dd>([^<]*)</g,
    ),
  ].map(([, name, value]) => `${name}: ${value}`);

test("the state of the server names what the system does not tell", () => {
  const started = 1_766_671_200;
  const since = `Running since: ${clock.format(started * 1000)}`;
  expect(
    values({
      version: "0.5.0",
      started,
      memoryBytes: 120 * 1024 ** 2,
      disk: { totalBytes: 200 * 1024 ** 3, freeBytes: 160 * 1024 ** 3 },
    }),
  ).toEqual([
    "Version: 0.5.0",
    since,
    "Memory in use: 120 MB",
    "Disk: 160 GB of 200 GB free",
  ]);
  expect(values({ version: "0.5.0", started })).toEqual([
    "Version: 0.5.0",
    since,
    "Memory in use: Unknown",
    "Disk: Unknown",
  ]);
});
