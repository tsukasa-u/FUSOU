use regex::Regex;
use std::{
    collections::HashSet,
    fs::{self, File},
    hash::RandomState,
    io::Write,
    path::Path,
};

fn collect_registered_structs_from_dir(dir: &Path, re: &Regex, out: &mut HashSet<String, RandomState>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_registered_structs_from_dir(&path, re, out);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("rs") {
            if let Ok(content) = fs::read_to_string(&path) {
                for cap in re.captures_iter(&content) {
                    if let Some(name) = cap.name("name") {
                        out.insert(name.as_str().to_string());
                    }
                }
            }
        }
    }
}

fn collect_registered_structs() -> HashSet<String, RandomState> {
    let re = Regex::new(r#"register_struct\([^)]*name\s*=\s*"(?P<name>[^"]+)""#)
        .expect("valid regex for register_struct");
    let mut registered = HashSet::new();
    let endpoints_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("endpoints");
    collect_registered_structs_from_dir(&endpoints_dir, &re, &mut registered);
    registered
}

pub fn check_struct_defined(target_path: &str) {
    let files = register_trait::test::get_cached_test_data_files(target_path);
    let mut books = HashSet::<String>::new();
    for file_path in files {
        let Some(file_name) = file_path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let file_path_splited: Vec<&str> = file_name.split('@').collect();
        let mut iter = file_path_splited.iter();
        if iter.next().is_some_and(|s| s.ends_with('S')) {
            let mut book = Vec::<String>::new();
            for &i in iter {
                if let Some(stem) = i
                    .strip_suffix(".json")
                    .or_else(|| i.strip_suffix(".JSON"))
                {
                    book.push(stem.to_string());
                    break;
                }
                book.push(i.to_string());
            }
            let s: String = book.join("/");
            books.insert(s);
        }
    }

    let cfg_hash_set: HashSet<String, RandomState> = collect_registered_structs();

    let diff = books.difference(&cfg_hash_set);
    let diff_not_in_data = cfg_hash_set.difference(&books);

    let content = diff.clone().collect::<HashSet<&String, RandomState>>();
    let diff_count = content.len();

    let mut file = File::create("./tests/struct_defined.log").unwrap();
    file.write_all(
        format!(
            "unregistered struct ({}/{})\n",
            diff_count,
            books.len()
        )
        .as_bytes(),
    )
    .expect("write failed");
    file.write_all(format!("{content:#?}\n").as_bytes())
        .expect("write failed");

    file.write_all(b"\n").expect("write failed");
    file.write_all(
        format!(
            "registered struct ({}/{})\n",
            cfg_hash_set.len(),
            books.len()
        )
        .as_bytes(),
    )
    .expect("write failed");
    file.write_all(format!("{cfg_hash_set:#?}\n").as_bytes())
        .expect("write failed");

    file.write_all(b"\n").expect("write failed");
    file.write_all(
        format!(
            "struct not in test data ({}/{})\n",
            diff_not_in_data.clone().count(),
            cfg_hash_set.len()
        )
        .as_bytes(),
    )
    .expect("write failed");
    file.write_all(format!("{diff_not_in_data:#?}\n").as_bytes())
        .expect("write failed");

    file.write_all(b"\n").expect("write failed");
    file.write_all(format!("all struct ({})\n", cfg_hash_set.len()).as_bytes())
        .expect("write failed");
    file.write_all(format!("{cfg_hash_set:#?}\n").as_bytes())
        .expect("write failed");

    assert!(
        diff_count == 0,
        "\x1b[38;5;{}m There are some not implemented struct for test response data ({}/{}) {:#?}\x1b[m",
        8,
        diff_count,
        books.len(),
        content
    );
}
