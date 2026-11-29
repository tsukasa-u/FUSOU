#![cfg(test)]

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

static RE_METADATA: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"---\r?\n.*\r?\n.*\r?\n.*\r?\n.*\s*---\r?\n").unwrap());
static RE_TIMESTAMP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"Timestamp: ([0-9]+)").unwrap());

#[derive(Clone, Copy)]
pub enum FormatType {
    Json,
    QueryString,
}

fn remove_metadata(data: &str) -> String {
    let data_removed_bom = data.replace('\u{feff}', "");
    let data_removed_svdata = data_removed_bom.replace("svdata=", "");
    RE_METADATA.replace(&data_removed_svdata, "").into_owned()
}

fn normalize_for_mask_seacret(
    key: &str,
    val: Value,
    keys: &mut Vec<String>,
    mask_patterns: &[Regex],
) -> Value {
    if !mask_patterns.is_empty() {
        let joined_keys = keys.join(".");
        if mask_patterns.iter().any(|re| re.is_match(&joined_keys)) {
            return match val {
                Value::Number(_) => Value::Number(i64::MIN.into()),
                Value::String(_) => {
                    Value::String(format!("__MASKED_{}__", key.to_uppercase()))
                }
                Value::Bool(_) => Value::Bool(false),
                Value::Null => Value::Null,
                Value::Array(_) => Value::Array(Vec::new()),
                Value::Object(_) => Value::Object(serde_json::Map::new()),
            };
        }
    }
    match val {
        Value::Number(n) => Value::Number(n),

        Value::String(s) => {
            if key == "api_token" {
                Value::String("__MASKED_API_TOKEN__".to_string())
            } else {
                Value::String(s)
            }
        }

        Value::Array(arr) => {
            let normalized_arr = arr
                .into_iter()
                .map(|v| normalize_for_mask_seacret(key, v, keys, mask_patterns))
                .collect();
            Value::Array(normalized_arr)
        }

        Value::Object(map) => {
            let mut normalized_map = serde_json::Map::with_capacity(map.len());
            for (k, v) in map {
                keys.push(k.clone());
                let normalized_v = normalize_for_mask_seacret(&k, v, keys, mask_patterns);
                keys.pop();
                normalized_map.insert(k, normalized_v);
            }
            Value::Object(normalized_map)
        }
        Value::Bool(b) => Value::Bool(b),
        Value::Null => Value::Null,
    }
}

fn keep_test_data(
    val: Value,
    another_val: Value,
    file_name: &str,
    snap_file_path: &str,
    timestamp: &str,
    format_type: FormatType,
    mask_patterns: &[&str],
) {
    let compiled_masks: Vec<Regex> = mask_patterns
        .iter()
        .map(|mask| Regex::new(mask).unwrap())
        .collect();
    let (key_root, another_key_root) = match format_type {
        FormatType::Json => ("res", "req"),
        FormatType::QueryString => ("req", "res"),
    };
    let mut keys = vec![key_root.to_string()];
    let val_masked = normalize_for_mask_seacret(key_root, val, &mut keys, &compiled_masks);
    let serialized = match format_type {
        FormatType::Json => serde_json::to_string_pretty(&val_masked).unwrap(),
        FormatType::QueryString => serde_qs::to_string(&val_masked).unwrap(),
    };
    keys.clear();
    keys.push(another_key_root.to_string());
    let another_val_masked =
        normalize_for_mask_seacret(another_key_root, another_val, &mut keys, &compiled_masks);
    let another_serialized = match format_type {
        FormatType::QueryString => serde_json::to_string_pretty(&another_val_masked).unwrap(),
        FormatType::Json => serde_qs::to_string(&another_val_masked).unwrap(),
    };

    let file_name_formatted = file_name
        .split_once('@')
        .map(|(_prefix, suffix)| format!("{timestamp}#@{suffix}"))
        .expect("can not get 1th of file name splitted with '@'");

    let trimmed_snap_dir = snap_file_path.trim_end_matches('/');
    let req_file_name_formatted = {
        let formatted = file_name_formatted
            .split_once('#')
            .map_or_else(|| file_name_formatted.clone(), |(p, s)| format!("{p}Q{s}"));
        format!("{trimmed_snap_dir}/{formatted}")
    };
    let res_file_name_formatted = {
        let formatted = file_name_formatted
            .split_once('#')
            .map_or_else(|| file_name_formatted.clone(), |(p, s)| format!("{p}S{s}"));
        format!("{trimmed_snap_dir}/{formatted}")
    };

    let mut req_file = File::create(req_file_name_formatted).expect("can not create file");
    match format_type {
        FormatType::Json => writeln!(req_file, "{another_serialized}").expect("can not write."),
        FormatType::QueryString => writeln!(req_file, "{serialized}").expect("can not write."),
    }
    let mut res_file = File::create(res_file_name_formatted).expect("can not create file");
    match format_type {
        FormatType::Json => writeln!(res_file, "{serialized}").expect("can not write."),
        FormatType::QueryString => {
            writeln!(res_file, "{another_serialized}").expect("can not write.");
        }
    }
    println!(
        "\x1b[38;5;{}m added test data to snap file path: {snap_file_path}\x1b[m ",
        10
    );
}

fn normalize_for_test(key: &str, val: Value) -> Value {
    match val {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                match i.cmp(&0) {
                    std::cmp::Ordering::Greater => Value::String("__POS_INT__".to_string()),
                    std::cmp::Ordering::Less => Value::String("__NEG_INT__".to_string()),
                    std::cmp::Ordering::Equal => Value::String("__ZERO_INT__".to_string()),
                }
            } else if let Some(f) = n.as_f64() {
                if f > 0.0 {
                    Value::String("__POS_FLOAT__".to_string())
                } else if f < 0.0 {
                    Value::String("__NEG_FLOAT__".to_string())
                } else {
                    Value::String("__ZERO_FLOAT__".to_string())
                }
            } else {
                Value::Number(n)
            }
        }

        Value::String(_s) => Value::String(format!("__{}__", key.to_uppercase())),

        Value::Array(arr) => {
            let normalized_set: HashSet<Value> = arr
                .into_iter()
                .map(|v| normalize_for_test(key, v))
                .collect();
            let mut normalized_vec: Vec<Value> = normalized_set.into_iter().collect();
            normalized_vec.sort_by_cached_key(ToString::to_string);
            Value::Array(normalized_vec)
        }

        Value::Object(map) => {
            let mut seen: HashSet<(String, Value)> = HashSet::with_capacity(map.len());
            let mut normalized_vec: Vec<(String, Value)> = map
                .into_iter()
                .filter_map(|(k, v)| {
                    let normalized_v = normalize_for_test(&k, v);
                    if seen.insert((k.clone(), normalized_v.clone())) {
                        if k.parse::<i64>().is_ok() {
                            Some((format!("__{}__INT_KEY__", key.to_uppercase()), normalized_v))
                        } else {
                            Some((k, normalized_v))
                        }
                    } else {
                        None
                    }
                })
                .collect();
            normalized_vec.sort_by_cached_key(|(k, v)| format!("{k}: {v}"));
            let normalized_map: serde_json::Map<String, Value> =
                normalized_vec.into_iter().collect();
            Value::Object(normalized_map)
        }

        Value::Bool(b) => Value::Bool(b),
        Value::Null => Value::Null,
    }
}

fn test_match_stored_set(
    expected_set: &HashSet<(String, Value)>,
    snap_set: &HashSet<(String, Value)>,
) -> bool {
    expected_set.is_subset(snap_set)
}

fn convert_test_data_to_value<T, U>(
    data_removed_metadata: &str,
    format_type: FormatType,
    file_path: &Path,
) -> Value
where
    T: serde::de::DeserializeOwned + serde::Serialize,
    U: serde::de::DeserializeOwned + serde::Serialize,
{
    match format_type {
        FormatType::Json => {
            let parsed: U = serde_json::from_str(data_removed_metadata).unwrap_or_else(|_| {
                panic!(
                    "failed to parse test data file as JSON: {}",
                    file_path.display()
                )
            });
            serde_json::to_value(&parsed).unwrap_or_else(|_| {
                panic!(
                    "failed to convert test data to Value: {}",
                    file_path.display()
                )
            })
        }
        FormatType::QueryString => {
            let data_replaced = data_removed_metadata
                .replace("%5B", "[")
                .replace("%5D", "]")
                .replace("%2C", ",")
                .replace("%3A", ":");
            let parsed: T = serde_qs::from_str(&data_replaced).unwrap_or_else(|_| {
                panic!(
                    "failed to parse test data file as query string: {}",
                    file_path.display()
                )
            });
            serde_json::to_value(&parsed).unwrap_or_else(|_| {
                panic!(
                    "failed to convert test data to Value: {}",
                    file_path.display()
                )
            })
        }
    }
}

fn get_timestamp_from_file_content(file_path: &Path) -> String {
    let file_content = std::fs::read_to_string(file_path)
        .unwrap_or_else(|_| panic!("failed to read test data file: {}", file_path.display()));
    file_content
        .lines()
        .find_map(|line| {
            RE_TIMESTAMP
                .captures(line)
                .and_then(|caps| caps.get(1).map(|m| m.as_str().to_string()))
        })
        .unwrap_or_else(|| {
            let (prefix, _) = file_path
                .file_name()
                .unwrap_or_else(|| panic!("failed to get file name: {}", file_path.display()))
                .to_str()
                .unwrap_or_else(|| {
                    panic!(
                        "failed to convert file name to str: {}",
                        file_path.display()
                    )
                })
                .split_once('@')
                .unwrap_or_else(|| panic!("failed to split file name: {}", file_path.display()));
            let splited_under = match prefix.split_once('_') {
                Some((_, suffix)) => suffix,
                None => prefix,
            };

            splited_under
                .strip_suffix(['S', 'Q'])
                .map_or_else(
                    || {
                        panic!(
                            "failed to get timestamp from file name: {}",
                            file_path.display()
                        )
                    },
                    str::to_string,
                )
        })
}

fn merge_keys_and_value_set(
    target_key_value_set: HashSet<(String, Value)>,
    snap_key_value_set: &mut HashSet<(String, Value)>,
) {
    snap_key_value_set.extend(target_key_value_set);
}

fn store_key_and_value_set(
    val: &Value,
    keys: &mut Vec<String>,
    key_value_set: &mut HashSet<(String, Value)>,
) {
    match val {
        Value::Object(map) => {
            for (k, v) in map {
                keys.push(k.clone());
                store_key_and_value_set(v, keys, key_value_set);
                keys.pop();
            }
        }
        Value::Array(arr) => {
            for v in arr {
                store_key_and_value_set(v, keys, key_value_set);
            }
        }
        _ => {
            let joined_keys = keys.join(".");
            key_value_set.insert((joined_keys, val.clone()));
        }
    }
}

fn convert_content_to_value<T, U>(file_path: &Path, format_type: FormatType) -> Value
where
    T: serde::de::DeserializeOwned + serde::Serialize,
    U: serde::de::DeserializeOwned + serde::Serialize,
{
    let file_content = std::fs::read_to_string(file_path)
        .unwrap_or_else(|_| panic!("failed to read test data file: {}", file_path.display()));
    let data_removed_metadata = remove_metadata(&file_content);
    convert_test_data_to_value::<T, U>(&data_removed_metadata, format_type, file_path)
}

pub fn custom_match_normalize<T, U>(
    test_data_paths: impl Iterator<Item = PathBuf>,
    another_test_data_paths: impl Iterator<Item = PathBuf>,
    snap_file_paths: impl Iterator<Item = PathBuf>,
    snap_file_directory_path: impl AsRef<str>,
    format_type: FormatType,
    log_path: impl AsRef<Path>,
    mask_patterns: &[&str],
) where
    T: serde::de::DeserializeOwned + serde::Serialize,
    U: serde::de::DeserializeOwned + serde::Serialize,
{
    let snap_file_directory_path = snap_file_directory_path.as_ref();
    let mut snap_values_normalized: Vec<Value> = snap_file_paths
        .map(|snap_file_path| {
            let val = convert_content_to_value::<T, U>(&snap_file_path, format_type);
            normalize_for_test("req_or_res", val)
        })
        .collect();
    let mut snap_sotred_set: HashSet<(String, Value)> = HashSet::new();
    let mut keys_buf = vec!["req_or_res".to_string()];
    for snap_value in &snap_values_normalized {
        store_key_and_value_set(snap_value, &mut keys_buf, &mut snap_sotred_set);
    }

    let another_timestamp_map: HashMap<i64, PathBuf> = another_test_data_paths
        .filter_map(|path| {
            let ts_int = get_timestamp_from_file_content(&path)
                .parse::<i64>()
                .unwrap_or(0);
            (ts_int > 0).then_some((ts_int, path))
        })
        .collect();

    for test_data_path in test_data_paths {
        let expected_value = convert_content_to_value::<T, U>(&test_data_path, format_type);
        let expected_value_normalized = normalize_for_test("req_or_res", expected_value.clone());

        let mut expected_stored_set: HashSet<(String, Value)> = HashSet::new();
        keys_buf.truncate(1);
        store_key_and_value_set(
            &expected_value_normalized,
            &mut keys_buf,
            &mut expected_stored_set,
        );

        if !test_match_stored_set(&expected_stored_set, &snap_sotred_set) {
            println!(
                "\x1b[38;5;{}m unmatched snapshot, tray to add test data {} to snap file path {snap_file_directory_path}\x1b[m ",
                13,
                test_data_path.display(),
            );

            let test_file_name = test_data_path
                .file_name()
                .unwrap_or_else(|| panic!("failed to get file name: {}", test_data_path.display()))
                .to_str()
                .unwrap_or_else(|| {
                    panic!(
                        "failed to convert file name to str: {}",
                        test_data_path.display()
                    )
                });

            let timestamp = get_timestamp_from_file_content(&test_data_path);
            let ts_int = timestamp.parse::<i64>().unwrap_or(0);
            if ts_int == 0 {
                continue;
            }

            let matched_path = match format_type {
                FormatType::Json => another_timestamp_map
                    .keys()
                    .filter(|&&ts| ts <= ts_int && ts + 2000 >= ts_int)
                    .max()
                    .and_then(|ts| another_timestamp_map.get(ts)),
                FormatType::QueryString => another_timestamp_map
                    .keys()
                    .filter(|&&ts| ts >= ts_int && ts <= ts_int + 2000)
                    .min()
                    .and_then(|ts| another_timestamp_map.get(ts)),
            };
            let Some(another_test_data_path) = matched_path else {
                println!(
                    "\x1b[38;5;{}m another test data file not found for timestamp: {timestamp}\x1b[m ",
                    9
                );
                continue;
            };
            if !another_test_data_path.exists() {
                println!(
                    "\x1b[38;5;{}m another test data file not found: {}\x1b[m ",
                    9,
                    another_test_data_path.display()
                );
                continue;
            }
            let another_format_type = match format_type {
                FormatType::Json => FormatType::QueryString,
                FormatType::QueryString => FormatType::Json,
            };
            let another_expected_value =
                convert_content_to_value::<T, U>(another_test_data_path, another_format_type);

            keep_test_data(
                expected_value,
                another_expected_value,
                test_file_name,
                snap_file_directory_path,
                &timestamp,
                format_type,
                mask_patterns,
            );
            merge_keys_and_value_set(expected_stored_set, &mut snap_sotred_set);
        }
    }

    let mut file = File::create(log_path)
        .unwrap_or_else(|_| panic!("\x1b[38;5;{}m can not create file\x1b[m ", 8));

    let local: chrono::DateTime<chrono::Local> = chrono::Local::now();
    writeln!(file, "test result [{local}]")
        .unwrap_or_else(|_| panic!("\x1b[38;5;{}m cannot write.\x1b[m ", 8));
    snap_values_normalized.sort_by_cached_key(ToString::to_string);
    for normalized in &snap_values_normalized {
        writeln!(file, "{normalized:?}")
            .unwrap_or_else(|_| panic!("\x1b[38;5;{}m cannot write.\x1b[m ", 8));
    }
}

fn filter_range_start_end(
    file_path: &Path,
    range_start: Option<i64>,
    range_end: Option<i64>,
) -> bool {
    let ts_int = get_timestamp_from_file_content(file_path)
        .parse::<i64>()
        .unwrap_or(0);
    if ts_int == 0 {
        return false;
    }
    match (range_start, range_end) {
        (Some(start), Some(end)) => ts_int >= start && ts_int < end,
        (Some(start), None) => ts_int >= start,
        (None, Some(end)) => ts_int < end,
        (None, None) => true,
    }
}

pub fn glob_match_normalize_with_range<T, U>(
    test_data_path: impl AsRef<str>,
    pattern_str: impl AsRef<str>,
    snap_file_path: impl AsRef<str>,
    format_type: FormatType,
    log_path: impl AsRef<Path>,
    range: (Option<i64>, Option<i64>),
    mask_patterns: Option<&[&str]>,
) where
    T: serde::de::DeserializeOwned + serde::Serialize,
    U: serde::de::DeserializeOwned + serde::Serialize,
{
    let test_data_path = test_data_path.as_ref();
    let pattern_str = pattern_str.as_ref();
    let snap_file_path = snap_file_path.as_ref();
    let (range_start, range_end) = range;

    let target_pattern = match format_type {
        FormatType::Json => format!("S{pattern_str}"),
        FormatType::QueryString => format!("Q{pattern_str}"),
    };
    let another_target_pattern = match format_type {
        FormatType::Json => format!("Q{pattern_str}"),
        FormatType::QueryString => format!("S{pattern_str}"),
    };

    let target_files = register_trait::test::get_cached_test_data_files(test_data_path);
    let target_file_iter = target_files
        .iter()
        .filter(|file_path| {
            let s = file_path.to_str().unwrap_or("");
            let base = s.strip_suffix(".json").unwrap_or(s);
            base.ends_with(&target_pattern)
                && filter_range_start_end(file_path, range_start, range_end)
        })
        .cloned();

    let another_target_file_iter = target_files
        .iter()
        .filter(|file_path| {
            let s = file_path.to_str().unwrap_or("");
            let base = s.strip_suffix(".json").unwrap_or(s);
            base.ends_with(&another_target_pattern)
                && filter_range_start_end(file_path, range_start, range_end)
        })
        .cloned();

    let snap_files = Path::new(snap_file_path)
        .read_dir()
        .unwrap_or_else(|_| panic!("\x1b[38;5;{}m read_dir call failed\x1b[m ", 8));
    let snap_file_iter = snap_files
        .map(|dir_entry| dir_entry.unwrap().path())
        .filter(|file_path| {
            let s = file_path.to_str().unwrap_or("");
            let base = s.strip_suffix(".json").unwrap_or(s);
            base.ends_with(&target_pattern)
                && filter_range_start_end(file_path, range_start, range_end)
        });

    custom_match_normalize::<T, U>(
        target_file_iter,
        another_target_file_iter,
        snap_file_iter,
        snap_file_path,
        format_type,
        log_path,
        mask_patterns.unwrap_or(&[]),
    );
    println!(
        "\x1b[38;5;{}m completed test data normalization for target pattern: {target_pattern}\x1b[m ",
        10
    );
}

pub fn glob_match_normalize<T, U>(
    test_data_path: impl AsRef<str>,
    pattern_str: impl AsRef<str>,
    snap_file_path: impl AsRef<str>,
    format_type: FormatType,
    log_path: impl AsRef<Path>,
    mask_patterns: Option<&[&str]>,
) where
    T: serde::de::DeserializeOwned + serde::Serialize,
    U: serde::de::DeserializeOwned + serde::Serialize,
{
    let range = register_trait::test::active_epoch_range();
    glob_match_normalize_with_range::<T, U>(
        test_data_path,
        pattern_str,
        snap_file_path,
        format_type,
        log_path,
        range,
        mask_patterns,
    );
}
