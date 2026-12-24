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

    /// Whether bytes with some whole names between others can hold a name with the text. The
    /// letters of ASCII among them are lowercase.
    pub(super) fn may_be_in(&self, lowercase: &[u8]) -> bool {
        // Only names with other letters differ from their plain form in more than case.
        let next = lowercase.get(1..).unwrap_or_default();
        let starts_other_letter =
            |start, next| u8::from(start >= 0xc2) & u8::from(next & 0xc0 == 0x80);
        holds(lowercase, self.0.as_bytes()) || any_pair(lowercase, next, starts_other_letter)
    }

    /// Whether this one name can hold the text. It saves most names the work of [`Self::is_in`].
    pub(super) fn may_be_in_name(&self, name: &[u8]) -> bool {
        let part = self.0.as_bytes();
        let mut places = name.windows(part.len().max(1));
        part.is_empty() || places.any(|place| place.eq_ignore_ascii_case(part)) || !name.is_ascii()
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

/// Whether the bytes hold this part. Whole groups are compared at once, since few hold both its
/// first and its last byte at the right distance.
fn holds(bytes: &[u8], part: &[u8]) -> bool {
    const TOGETHER: usize = 128;
    let &[first, .., last] = part else {
        return part.first().is_none_or(|only| bytes.contains(only));
    };
    let ends = bytes.get(part.len() - 1..).unwrap_or_default();
    let groups = bytes.chunks(TOGETHER).zip(ends.chunks(TOGETHER));
    groups.enumerate().any(|(group, (starts, ends))| {
        let fits = |start, end| u8::from(start == first) & u8::from(end == last);
        let start = group * TOGETHER;
        any_pair(starts, ends, fits)
            && (start..)
                .zip(starts.iter().zip(ends))
                .any(|(start, (one, other))| {
                    *one == first && *other == last && bytes[start..].starts_with(part)
                })
    })
}

/// Whether a test gives one instead of zero for some pair. Without a branch for each pair the
/// compiler tests many of them with one instruction.
fn any_pair(left: &[u8], right: &[u8], test: impl Fn(u8, u8) -> u8) -> bool {
    let pairs = left.iter().zip(right);
    pairs.fold(0, |found, (left, right)| found | test(*left, *right)) != 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_is_found_wherever_it_lies() {
        let text = "The quick brown fox jumps over the lazy dog. "
            .repeat(4)
            .into_bytes();
        for start in 0..text.len() {
            for end in start..text.len().min(start + 70) {
                assert!(holds(&text, &text[start..end]), "{start}..{end}");
            }
        }
        for missing in ["z ", "foxy", "dog. T.", "#"] {
            assert!(!holds(&text, missing.as_bytes()), "{missing}");
        }
        assert!(!holds(b"fo", b"fox"));
        assert!(!holds(b"", b"f"));
    }

    #[test]
    fn a_name_that_holds_the_text_is_never_ruled_out() {
        for (text, name) in [
            ("karpov", "Karpov"),
            ("karpov", "\u{212a}arpov"),
            ("ivar", "\u{130}var"),
            ("odegard", "Ødegård"),
            ("Müller", "MULLER"),
            ("Карпов", "КАРПОВ"),
            ("", "Karpov"),
        ] {
            let text = SearchText::new(text);
            assert!(text.is_in(name), "{text:?} {name}");
            let bytes = format!("\u{3}{name}\u{5}").to_ascii_lowercase();
            assert!(text.may_be_in(bytes.as_bytes()), "{text:?} {name}");
            assert!(text.may_be_in_name(name.as_bytes()), "{text:?} {name}");
        }
        let others = b"\xc2\x05carlsen, m\x80\xff\x07";
        assert!(!SearchText::new("karpov").may_be_in(others));
        assert!(!SearchText::new("Карпов").may_be_in(others));
        assert!(!SearchText::new("karpov").may_be_in_name(b"Carlsen, M"));
        assert!(!SearchText::new("karpov").may_be_in_name(b"Karp"));
        for letter in '\u{80}'..=char::MAX {
            let mut bytes = [0; 4];
            let bytes = letter.encode_utf8(&mut bytes).as_bytes();
            assert!(SearchText::new("x").may_be_in(bytes), "{letter:?}");
        }
    }
}
