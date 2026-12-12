// Migrate the configs 0.5.2 schema to the 0.5.3 schema.
// Adds [app.language].locale = "auto" via default template merging while preserving all existing settings.

#[allow(clippy::unnecessary_wraps)] // Uniform MigrationFn signature
pub(super) fn migrate(
    _document: &mut toml_edit::DocumentMut,
    _changes: &mut Vec<&'static str>,
) -> Result<(), Box<dyn std::error::Error>> {
    Ok(())
}
