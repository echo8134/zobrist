//! Finding names by the plain letters that players type.
//!
//! The view filters lists that it already holds by the same rule in `src/controls/searchText.ts`.

use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

/// Part of a name to search for, without regard to case, accents and special letters.
#[derive(Clone, Debug)]
pub struct SearchText(String);

impl SearchText {
    /// Prepares the text that a player typed. An empty one is part of every name.
    #[must_use]
    pub fn new(text: &str) -> Self {
        Self(plain(text))
    }

    /// Whether the name holds the text, in either spelling.
    #[must_use]
    pub fn is_in(&self, name: &str) -> bool {
        self.0.is_empty() || plain(name).contains(&self.0)
    }
}

/// Lowercase letters without accents.
fn plain(text: &str) -> String {
    // Most names of a large collection need nothing else.
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    let mut plain = String::with_capacity(text.len());
    for letter in text.chars().flat_map(char::to_lowercase).nfd() {
        // Unicode does not take these letters apart.
        plain.push_str(match letter {
            mark if is_combining_mark(mark) => "",
            'ß' => "ss",
            'æ' => "ae",
            'œ' => "oe",
            'þ' => "th",
            'ø' | 'ɔ' => "o",
            'ł' => "l",
            'đ' | 'ð' | 'ɖ' | 'ɗ' => "d",
            'ħ' => "h",
            'ŧ' => "t",
            'ı' => "i",
            'ŋ' => "n",
            'ə' | 'ɛ' => "e",
            'ɓ' => "b",
            'ǥ' | 'ɣ' => "g",
            'ƙ' => "k",
            'ƴ' => "y",
            // Greek writes this letter differently at the end of a word.
            'ς' => "σ",
            _ => {
                plain.push(letter);
                continue;
            }
        });
    }
    plain
}
