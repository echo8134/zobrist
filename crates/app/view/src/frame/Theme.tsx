import { Check } from "lucide-react";
import { useId, useSyncExternalStore } from "react";
import styles from "./PageArea.module.css";

const {
  theme: section,
  themeChoices,
  themeChoice,
  themeSample,
  themeCheck,
} = styles;

/** The built-in themes of the desktop window. `src/themes.css` holds their colours. */
const themes = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
  { id: "midnight", label: "Midnight" },
  { id: "sepia", label: "Sepia" },
] as const;
type Theme = (typeof themes)[number]["id"];

const themeKey = "zobrist.theme";
let shown: Theme = "dark";
const listeners = new Set<() => void>();

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

function currentTheme() {
  return shown;
}

function show(theme: Theme) {
  shown = theme;
  document.documentElement.setAttribute("data-theme", theme);
}

function savedTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(themeKey);
    return themes.find(({ id }) => id === saved)?.id ?? "dark";
  } catch {
    return "dark";
  }
}

/** The desktop entry calls this before the first render, so the window never shows another theme first. */
export function startTheme() {
  show(savedTheme());
}

function chooseTheme(theme: Theme) {
  show(theme);
  try {
    window.localStorage.setItem(themeKey, theme);
  } catch {
    // When storage is unavailable the theme lasts for this session.
  }
  for (const notify of listeners) notify();
}

export function ThemeSettings() {
  const selected = useSyncExternalStore(subscribe, currentTheme, currentTheme);
  const name = useId();
  const legend = useId();

  return (
    <section className={section} aria-label="Theme">
      <h2>Theme</h2>
      <p>
        Changes apply to the whole window at once. Boards keep their colours.
      </p>
      <fieldset aria-labelledby={legend}>
        <legend id={legend}>App colours</legend>
        <div className={themeChoices}>
          {themes.map(({ id, label }) => (
            <label key={id} className={themeChoice}>
              <input
                type="radio"
                name={name}
                value={id}
                checked={selected === id}
                onChange={() => chooseTheme(id)}
              />
              <span className={themeSample} data-theme={id} />
              {label}
              <Check className={themeCheck} aria-hidden="true" />
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  );
}
