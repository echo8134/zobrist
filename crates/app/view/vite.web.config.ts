import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import view from "./vite.config.ts";

// The worker finds its other half beside it under the same name, so both keep their names.
const stockfish = [
  "stockfish-19-lite-single.js",
  "stockfish-19-lite-single.wasm",
  "stockfish-license.txt",
];

export default defineConfig({
  plugins: [
    ...(view.plugins ?? []),
    {
      name: "stockfish",
      generateBundle() {
        for (const name of stockfish) {
          this.emitFile({
            type: "asset",
            fileName: `assets/${name}`,
            source: readFileSync(
              new URL(`src/web/stockfish/${name}`, import.meta.url),
            ),
          });
        }
      },
    },
  ],
  build: {
    outDir: "../../../target/web",
    rolldownOptions: { input: "web.html" },
  },
});
