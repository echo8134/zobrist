import { Database } from "lucide-react";
import type { Component } from "../../component";
import styles from "./DatabasePane.module.css";
import { DatabasesPage } from "./DatabasesPage";

const { panel } = styles;

export const databases = {
  name: "Databases",
  beside: {
    view: () => (
      <section className={panel} aria-label="Databases">
        <h2>Databases</h2>
        <p>Nothing to show yet.</p>
      </section>
    ),
    tile: {
      name: "Database",
      limit: Number.POSITIVE_INFINITY,
      minimum: { width: 270, height: 150 },
      zone: "Notation",
    },
  },
  page: {
    icon: Database,
    view: ({ app }) => <DatabasesPage onOpened={app.openOnBoard} />,
  },
} as const satisfies Component;
