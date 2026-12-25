const key = "zobrist.theme";

/** The theme that the player chose in this browser, or System. */
export function savedTheme() {
  try {
    const name = window.localStorage.getItem(key);
    return name === "Light" || name === "Dark" ? name : "System";
  } catch {
    return "System";
  }
}

export function saveTheme(name: string) {
  try {
    if (name === "System") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, name);
  } catch {
    // When storage is unavailable the choice lasts until the page is closed.
  }
}
