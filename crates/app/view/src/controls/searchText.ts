// Unicode does not take these letters apart. Greek writes the last one differently at the end of
// a word.
const plainLetters: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  þ: "th",
  ø: "o",
  ɔ: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  ɖ: "d",
  ɗ: "d",
  ħ: "h",
  ŧ: "t",
  ı: "i",
  ŋ: "n",
  ə: "e",
  ɛ: "e",
  ɓ: "b",
  ǥ: "g",
  ɣ: "g",
  ƙ: "k",
  ƴ: "y",
  ς: "σ",
};
const specialLetter = new RegExp(
  `[${Object.keys(plainLetters).join("")}]`,
  "g",
);

/**
 * The text in plain lowercase letters, so that a search finds a name typed without its accents.
 * Rust searches databases by the same rule in `crates/store/src/search_text.rs`.
 */
export function searchText(text: string) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(specialLetter, (letter) => plainLetters[letter] ?? letter);
}
