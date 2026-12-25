//! Shorter ways to write blocks of bytes and runs of numbers.

use std::cell::RefCell;
use std::io;

use zstd::bulk::{Compressor, Decompressor};

use crate::codec::damaged;

/// The first byte of a packed block. Bytes that zstd cannot shorten follow as they are.
const AS_IT_IS: u8 = 0;
const ZSTD: u8 = 1;
/// Higher levels take longer and save less than one percent.
const LEVEL: i32 = 3;

// Each holds tables that are worth keeping from block to block.
thread_local! {
    static COMPRESSOR: RefCell<Option<Compressor<'static>>> = const { RefCell::new(None) };
    static DECOMPRESSOR: RefCell<Option<Decompressor<'static>>> = const { RefCell::new(None) };
}

/// Adds a block to the output, packed if that makes it shorter.
pub(super) fn pack(block: &[u8], output: &mut Vec<u8>) -> io::Result<()> {
    let packed = COMPRESSOR.with_borrow_mut(|compressor| {
        let compressor = match compressor {
            Some(compressor) => compressor,
            None => compressor.insert(Compressor::new(LEVEL)?),
        };
        compressor.compress(block)
    })?;
    let (way, bytes) = if packed.len() < block.len() {
        (ZSTD, packed.as_slice())
    } else {
        (AS_IT_IS, block)
    };
    output.push(way);
    output.extend_from_slice(bytes);
    Ok(())
}

/// Replaces the content of the output with a block that takes at most this many bytes.
pub(super) fn unpack(packed: &[u8], most: usize, output: &mut Vec<u8>) -> io::Result<()> {
    let (way, bytes) = packed.split_first().ok_or_else(damaged)?;
    output.clear();
    match *way {
        AS_IT_IS if bytes.len() <= most => output.extend_from_slice(bytes),
        ZSTD => {
            let length = zstd::zstd_safe::get_frame_content_size(bytes)
                .ok()
                .flatten()
                .and_then(|length| usize::try_from(length).ok())
                .filter(|length| *length <= most)
                .ok_or_else(damaged)?;
            output.reserve(length);
            DECOMPRESSOR.with_borrow_mut(|decompressor| {
                let decompressor = match decompressor {
                    Some(decompressor) => decompressor,
                    None => decompressor.insert(Decompressor::new()?),
                };
                decompressor
                    .decompress_to_buffer(bytes, output)
                    .map_err(|_| damaged())
            })?;
        }
        _ => return Err(damaged()),
    }
    if output.len() > most {
        return Err(damaged());
    }
    Ok(())
}

/// How many bits a number takes.
pub(super) fn bits(number: u64) -> u32 {
    u64::BITS - number.leading_zeros()
}

/// Writes numbers bit by bit, the lowest bits first.
pub(super) struct BitWriter<'a> {
    output: &'a mut Vec<u8>,
    waiting: u64,
    count: u32,
}

impl<'a> BitWriter<'a> {
    pub(super) fn new(output: &'a mut Vec<u8>) -> Self {
        Self {
            output,
            waiting: 0,
            count: 0,
        }
    }

    /// Writes a number that takes at most this many bits, of which there are at most 32.
    pub(super) fn write(&mut self, number: u64, bits: u32) {
        self.waiting |= number << self.count;
        self.count += bits;
        while self.count >= 8 {
            self.output.push(self.waiting.to_le_bytes()[0]);
            self.waiting >>= 8;
            self.count -= 8;
        }
    }

    /// Writes the part of a number above its low bits as that many zeros and a one, and then the
    /// low bits. This suits numbers that are mostly small.
    pub(super) fn write_mostly_small(&mut self, number: u64, low: u32) {
        for _ in 0..number >> low {
            self.write(0, 1);
        }
        self.write(1, 1);
        self.write(number & ((1 << low) - 1), low);
    }

    /// Fills the last byte with zeros.
    pub(super) fn finish(self) {
        if self.count > 0 {
            self.output.push(self.waiting.to_le_bytes()[0]);
        }
    }
}

/// Reads what [`BitWriter`] wrote. Behind the end it finds zeros.
pub(super) struct BitReader<'a> {
    input: &'a [u8],
    /// The next bit.
    place: usize,
}

impl<'a> BitReader<'a> {
    pub(super) fn new(input: &'a [u8]) -> Self {
        Self { input, place: 0 }
    }

    /// At least the next 57 bits.
    fn next_bits(&self) -> u64 {
        let rest = self.input.get(self.place / 8..).unwrap_or_default();
        let word = rest.first_chunk().copied().unwrap_or_else(|| {
            let mut bytes = [0; 8];
            bytes[..rest.len()].copy_from_slice(rest);
            bytes
        });
        u64::from_le_bytes(word) >> (self.place % 8)
    }

    pub(super) fn read(&mut self, bits: u32) -> u64 {
        let number = self.next_bits() & ((1 << bits) - 1);
        self.place += bits as usize;
        number
    }

    pub(super) fn read_mostly_small(&mut self, low: u32) -> io::Result<u64> {
        let mut high = 0;
        loop {
            let zeros = self.next_bits().trailing_zeros().min(56);
            high += u64::from(zeros);
            self.place += zeros as usize;
            if self.place >= self.input.len() * 8 {
                return Err(damaged());
            }
            if zeros < 56 {
                break;
            }
        }
        self.place += 1;
        Ok(high << low | self.read(low))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_come_back_as_they_were() -> io::Result<()> {
        let mut state = 1_u32;
        let noise = std::iter::repeat_with(|| {
            state = state.wrapping_mul(0x9e37_79b1).wrapping_add(7);
            state.to_be_bytes()[0]
        });
        let noise: Vec<u8> = noise.take(16_384).collect();
        for (block, most) in [
            (&b""[..], 1),
            (&[7; 16_384], 40),
            (&noise, 16_385),
            (b"a", 2),
        ] {
            let mut packed = Vec::new();
            pack(block, &mut packed)?;
            assert!(packed.len() <= most, "{} bytes", packed.len());
            let mut unpacked = vec![1; 3];
            unpack(&packed, 16_384, &mut unpacked)?;
            assert_eq!(unpacked, block);
        }
        Ok(())
    }

    #[test]
    fn a_block_that_is_too_long_or_packed_in_an_unknown_way_is_damage() -> io::Result<()> {
        let mut output = Vec::new();
        let mut packed = Vec::new();
        pack(&[7; 16_384], &mut packed)?;
        assert!(unpack(&packed, 16_383, &mut output).is_err());
        assert!(unpack(&packed[..packed.len() - 1], 16_384, &mut output).is_err());
        assert!(unpack(&[0, 1, 2, 3], 2, &mut output).is_err());
        assert!(unpack(&[2, 1, 2, 3], 16_384, &mut output).is_err());
        assert!(unpack(&[], 16_384, &mut output).is_err());
        Ok(())
    }

    #[test]
    fn numbers_come_back_with_as_many_bits_as_they_need() -> io::Result<()> {
        let mut bytes = Vec::new();
        let mut writer = BitWriter::new(&mut bytes);
        writer.write(0x1234_5678, 32);
        writer.write(5, 3);
        writer.write(0, 0);
        writer.write_mostly_small(300, 1);
        writer.write_mostly_small(0, 0);
        writer.write_mostly_small(1000, 12);
        writer.finish();
        assert_eq!(bytes.len(), 26);
        assert_eq!(bytes[..5], [0x78, 0x56, 0x34, 0x12, 5]);
        let mut reader = BitReader::new(&bytes);
        assert_eq!(reader.read(32), 0x1234_5678);
        assert_eq!(reader.read(3), 5);
        assert_eq!(reader.read(0), 0);
        assert_eq!(reader.read_mostly_small(1)?, 300);
        assert_eq!(reader.read_mostly_small(0)?, 0);
        assert_eq!(reader.read_mostly_small(12)?, 1000);
        assert!(BitReader::new(&[0; 40]).read_mostly_small(3).is_err());
        Ok(())
    }
}
