use core::panic;
use std::collections::{hash_map, HashMap};
use std::fs::File;
use std::hash::BuildHasher;
use std::io::Write;
use std::path::Path;

use crate::{EnumFieldNumberSize, FieldSizeChecker, LogMapNumberSize};
use serde_json::Value;

fn record_number_size(
    log_map: &mut LogMapNumberSize,
    key: (String, String, String),
    val: i64,
    bit_size: i64,
    kind: EnumFieldNumberSize,
) {
    match log_map.entry(key) {
        hash_map::Entry::Vacant(e) => {
            e.insert(vec![val, val, bit_size, kind as i64]);
        }
        hash_map::Entry::Occupied(mut e) => {
            let value = e.get_mut();
            value[0] = value[0].min(val);
            value[1] = value[1].max(val);
            value[2] = value[2].max(bit_size);
        }
    }
}

impl<T> FieldSizeChecker for Vec<T>
where
    T: FieldSizeChecker,
{
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        for v in self {
            v.check_number(log_map, key.clone());
        }
    }
}

impl<T> FieldSizeChecker for Option<T>
where
    T: FieldSizeChecker,
{
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        if let Some(v) = self {
            v.check_number(log_map, key);
        }
    }
}

impl<T, U, S: BuildHasher> FieldSizeChecker for HashMap<T, U, S>
where
    T: FieldSizeChecker,
    U: FieldSizeChecker,
{
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        let key_for_keys = key
            .as_ref()
            .map(|(s, f, t)| (s.clone(), f.clone(), format!("key__{t}")));
        for (k, v) in self {
            v.check_number(log_map, key.clone());
            k.check_number(log_map, key_for_keys.clone());
        }
    }
}

impl FieldSizeChecker for Value {
    fn check_number(&self, _: &mut LogMapNumberSize, _: Option<(String, String, String)>) {}
}

impl FieldSizeChecker for i8 {
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        if let Some(key) = key {
            let bit_size = (0usize..7)
                .rposition(|x| ((*self).unsigned_abs() & (1u8 << x)) != 0)
                .unwrap_or(0) as i64
                + 1i64;
            record_number_size(
                log_map,
                key,
                i64::from(*self),
                bit_size,
                EnumFieldNumberSize::I8,
            );
        }
    }
}

impl FieldSizeChecker for i16 {
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        if let Some(key) = key {
            let bit_size = (0usize..15)
                .rposition(|x| ((*self).unsigned_abs() & (1u16 << x)) != 0)
                .unwrap_or(0) as i64
                + 1i64;
            record_number_size(
                log_map,
                key,
                i64::from(*self),
                bit_size,
                EnumFieldNumberSize::I16,
            );
        }
    }
}

impl FieldSizeChecker for i32 {
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        if let Some(key) = key {
            let bit_size = (0usize..31)
                .rposition(|x| ((*self).unsigned_abs() & (1u32 << x)) != 0)
                .unwrap_or(0) as i64
                + 1i64;
            record_number_size(
                log_map,
                key,
                i64::from(*self),
                bit_size,
                EnumFieldNumberSize::I32,
            );
        }
    }
}

impl FieldSizeChecker for i64 {
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        if let Some(key) = key {
            let bit_size = (0usize..64)
                .rposition(|x| ((*self).unsigned_abs() & (1u64 << x)) != 0)
                .unwrap_or(0) as Self
                + 1;
            record_number_size(log_map, key, *self, bit_size, EnumFieldNumberSize::I64);
        }
    }
}

impl FieldSizeChecker for i128 {
    fn check_number(&self, _: &mut LogMapNumberSize, _: Option<(String, String, String)>) {
        println!("not implemented");
    }
}

impl FieldSizeChecker for u8 {
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        if let Some(key) = key {
            let bit_size = (0usize..8)
                .rposition(|x| (*self & (1u8 << x)) != 0)
                .unwrap_or(0) as i64;
            record_number_size(
                log_map,
                key,
                i64::from(*self),
                bit_size,
                EnumFieldNumberSize::U8,
            );
        }
    }
}

impl FieldSizeChecker for u16 {
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        if let Some(key) = key {
            let bit_size = (0usize..16)
                .rposition(|x| (*self & (1u16 << x)) != 0)
                .unwrap_or(0) as i64;
            record_number_size(
                log_map,
                key,
                i64::from(*self),
                bit_size,
                EnumFieldNumberSize::U16,
            );
        }
    }
}

impl FieldSizeChecker for u32 {
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        if let Some(key) = key {
            let bit_size = (0usize..32)
                .rposition(|x| (*self & (1u32 << x)) != 0)
                .unwrap_or(0) as i64;
            record_number_size(
                log_map,
                key,
                i64::from(*self),
                bit_size,
                EnumFieldNumberSize::U32,
            );
        }
    }
}

impl FieldSizeChecker for u64 {
    fn check_number(&self, log_map: &mut LogMapNumberSize, key: Option<(String, String, String)>) {
        if let Some(key) = key {
            let bit_size = (0usize..64)
                .rposition(|x| (*self & (1u64 << x)) != 0)
                .unwrap_or(0) as i64;
            record_number_size(
                log_map,
                key,
                *self as i64,
                bit_size,
                EnumFieldNumberSize::U64,
            );
        }
    }
}

impl FieldSizeChecker for u128 {
    fn check_number(&self, _: &mut LogMapNumberSize, _: Option<(String, String, String)>) {
        println!("not implemented");
    }
}

impl FieldSizeChecker for isize {}
impl FieldSizeChecker for usize {}
impl FieldSizeChecker for f32 {}
impl FieldSizeChecker for f64 {}
impl FieldSizeChecker for bool {}
impl FieldSizeChecker for char {}
impl FieldSizeChecker for String {}

impl FieldSizeChecker for uuid::Uuid {}

//-------------------------------------------------------------------------

pub fn write_log_check_field_size(
    log_path: impl AsRef<Path>,
    log_map: &LogMapNumberSize,
) -> usize {
    let log_path = log_path.as_ref();
    let mut file = File::create(log_path)
        .unwrap_or_else(|_| panic!("\x1b[38;5;{}m can not create file\x1b[m ", 8));

    let local: chrono::DateTime<chrono::Local> = chrono::Local::now();
    writeln!(file, "check number size result [{local}]")
        .unwrap_or_else(|_| panic!("\x1b[38;5;{}m cannot write.\x1b[m ", 8));
    writeln!(
        file,
        "struct_name / field_name / type_name: min, max, bit_size, size",
    )
    .unwrap_or_else(|_| panic!("\x1b[38;5;{}m cannot write.\x1b[m ", 8));

    let mut invalid_count = 0;
    for ((struct_name, field_name, type_name), log) in log_map {
        let bit_size = log[2];
        let abs_size = log[3];
        // check the int type is i32 or i64. others are invalid.
        let unmatch_sign_flag = abs_size % 2 == 0;
        let unmatch_range_flag = match abs_size {
            x if x == EnumFieldNumberSize::U8 as i64
                || x == EnumFieldNumberSize::U16 as i64
                || x == EnumFieldNumberSize::U32 as i64
                || x == EnumFieldNumberSize::U64 as i64
                || x == EnumFieldNumberSize::I8 as i64
                || x == EnumFieldNumberSize::I16 as i64 =>
            {
                true
            }
            x if x == EnumFieldNumberSize::I32 as i64 => bit_size > 31,
            x if x == EnumFieldNumberSize::I64 as i64 => bit_size > 63 || bit_size <= 31,
            _ => panic!("unknown size. not implemented"),
        };

        if unmatch_range_flag || unmatch_sign_flag {
            invalid_count += 1;
            let size_name = match log[3] {
                x if x == EnumFieldNumberSize::U8 as i64 => "u8",
                x if x == EnumFieldNumberSize::U16 as i64 => "u16",
                x if x == EnumFieldNumberSize::U32 as i64 => "u32",
                x if x == EnumFieldNumberSize::U64 as i64 => "u64",
                x if x == EnumFieldNumberSize::I8 as i64 => "i8",
                x if x == EnumFieldNumberSize::I16 as i64 => "i16",
                x if x == EnumFieldNumberSize::I32 as i64 => "i32",
                x if x == EnumFieldNumberSize::I64 as i64 => "i64",
                _ => "unknown",
            };
            if unmatch_sign_flag {
                writeln!(
                    file,
                    "{} / {} / {}: {}, {}, {}, {}  <-- sign mismatch",
                    struct_name, field_name, type_name, log[0], log[1], log[2], size_name
                )
                .unwrap_or_else(|_| panic!("\x1b[38;5;{}m cannot write.\x1b[m ", 8));
            } else {
                writeln!(
                    file,
                    "{} / {} / {}: {}, {}, {}, {}  <-- range mismatch",
                    struct_name, field_name, type_name, log[0], log[1], log[2], size_name
                )
                .unwrap_or_else(|_| panic!("\x1b[38;5;{}m cannot write.\x1b[m ", 8));
            }
        }
    }
    println!(
        "\x1b[38;5;{}m some warnings are exist. check the log file({})\x1b[m ",
        10,
        log_path.display()
    );
    invalid_count
}
