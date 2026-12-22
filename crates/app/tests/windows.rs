//! Checks that the desktop executable is built for the Windows GUI subsystem.
#![cfg(windows)]

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};

#[test]
fn desktop_exe_uses_windows_gui_subsystem() -> io::Result<()> {
    let mut exe = File::open(env!("CARGO_BIN_EXE_zobrist-app"))?;
    // e_lfanew at 0x3C points to the PE signature. The optional header follows the
    // 4-byte signature and 20-byte COFF header; its Subsystem field is at offset 68.
    let mut e_lfanew = [0_u8; 4];
    exe.seek(SeekFrom::Start(0x3C))?;
    exe.read_exact(&mut e_lfanew)?;
    exe.seek(SeekFrom::Start(
        u64::from(u32::from_le_bytes(e_lfanew)) + 24 + 68,
    ))?;
    let mut subsystem = [0_u8; 2];
    exe.read_exact(&mut subsystem)?;
    assert_eq!(
        u16::from_le_bytes(subsystem),
        2,
        "expected Windows GUI subsystem"
    );
    Ok(())
}
