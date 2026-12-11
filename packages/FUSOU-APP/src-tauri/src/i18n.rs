#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResolvedLocale {
    Ja,
    En,
}

#[cfg(windows)]
fn detect_os_locale() -> Option<String> {
    use windows_sys::Win32::Globalization::GetUserDefaultLocaleName;

    let mut buf = [0u16; 85];
    let len = unsafe { GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32) };
    if len > 1 {
        // Returned length includes null terminator
        let slice = &buf[..(len as usize - 1)];
        return String::from_utf16(slice).ok();
    }
    None
}

#[cfg(not(windows))]
fn is_posix_c_locale(val: &str) -> bool {
    let lower = val.to_ascii_lowercase();
    lower == "c"
        || lower == "posix"
        || lower.starts_with("c.")
        || lower.starts_with("posix.")
}

#[cfg(not(windows))]
fn detect_os_locale() -> Option<String> {
    for key in ["LC_ALL", "LC_MESSAGES", "LANGUAGE", "LANG"] {
        if let Ok(val) = std::env::var(key) {
            for part in val.split(':') {
                let trimmed = part.trim();
                if !trimmed.is_empty() && !is_posix_c_locale(trimmed) {
                    return Some(trimmed.to_string());
                }
            }
        }
    }
    None
}

fn is_japanese_locale_tag(tag: &str) -> bool {
    let lower = tag.trim().to_ascii_lowercase();
    lower == "ja"
        || lower.starts_with("ja-")
        || lower.starts_with("ja_")
        || lower.starts_with("ja.")
}

pub fn resolve_locale_setting(setting: &str, os_locale: Option<&str>) -> ResolvedLocale {
    match setting.trim().to_ascii_lowercase().as_str() {
        "ja" => ResolvedLocale::Ja,
        "en" => ResolvedLocale::En,
        _ => {
            if let Some(os) = os_locale {
                if is_japanese_locale_tag(os) {
                    return ResolvedLocale::Ja;
                }
            }
            ResolvedLocale::En
        }
    }
}

pub fn current_locale() -> ResolvedLocale {
    let setting = configs::get_user_configs_for_app().language.get_locale();
    let os_locale = detect_os_locale();
    resolve_locale_setting(&setting, os_locale.as_deref())
}

pub fn tr<'a>(ja: &'a str, en: &'a str) -> &'a str {
    match current_locale() {
        ResolvedLocale::Ja => ja,
        ResolvedLocale::En => en,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_explicit_and_auto_locales() {
        assert_eq!(resolve_locale_setting("ja", Some("en-US")), ResolvedLocale::Ja);
        assert_eq!(resolve_locale_setting("en", Some("ja-JP")), ResolvedLocale::En);
        assert_eq!(resolve_locale_setting("auto", Some("ja-JP")), ResolvedLocale::Ja);
        assert_eq!(resolve_locale_setting("auto", Some("ja_JP.UTF-8")), ResolvedLocale::Ja);
        assert_eq!(resolve_locale_setting("auto", Some("en-US")), ResolvedLocale::En);
        assert_eq!(resolve_locale_setting("auto", Some("jam")), ResolvedLocale::En);
        assert_eq!(resolve_locale_setting("auto", None), ResolvedLocale::En);
        assert_eq!(resolve_locale_setting("unknown", Some("ja")), ResolvedLocale::Ja);
    }
}
