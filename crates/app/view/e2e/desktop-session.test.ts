import { expect, test } from "vitest";
import { freePort } from "./desktop-session";

test("no port is given out twice while its first owner still runs", async () => {
  const ports: number[] = [];
  for (let start = 0; start < 400; start++) ports.push(await freePort());
  expect(new Set(ports).size).toBe(400);
});
