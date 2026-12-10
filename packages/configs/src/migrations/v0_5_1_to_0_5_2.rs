// Migrate the configs 0.5.1 schema to the 0.5.2 schema.

#[allow(clippy::unnecessary_wraps)] // Uniform MigrationFn signature
pub(super) fn migrate(
    document: &mut toml_edit::DocumentMut,
    changes: &mut Vec<&'static str>,
) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(auth) = document
        .get_mut("app")
        .and_then(|item| item.as_table_mut())
        .and_then(|app| app.get_mut("auth"))
        .and_then(|item| item.as_table_mut())
    {
        if auth.remove("auth_page_url").is_some() {
            changes.push("removed obsolete app.auth.auth_page_url");
        }
    }

    Ok(())
}
