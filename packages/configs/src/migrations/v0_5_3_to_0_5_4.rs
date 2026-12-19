// Migrate the configs 0.5.3 schema to the 0.5.4 schema.
// Adds [app.ui.item_shelves].show_resources / open_resources via default template merging
// while preserving all existing user settings.

#[allow(clippy::unnecessary_wraps)] // Uniform MigrationFn signature
pub(super) fn migrate(
    _document: &mut toml_edit::DocumentMut,
    _changes: &mut Vec<&'static str>,
) -> Result<(), Box<dyn std::error::Error>> {
    Ok(())
}
