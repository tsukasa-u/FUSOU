use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::util::get_ROAMING_DIR;

/// Bump this constant whenever a major configuration or onboarding change
/// should automatically present the setup wizard again to existing users.
pub const CURRENT_SETUP_WIZARD_VERSION: u32 = 1;

const STATE_FILE_NAME: &str = "setup-wizard-state.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SetupWizardPersistedState {
    #[serde(default)]
    pub completed_version: u32,
    #[serde(default)]
    pub completed_at: Option<String>,
    #[serde(default)]
    pub app_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SetupWizardStatus {
    pub should_show: bool,
    pub completed_version: u32,
    pub current_version: u32,
    pub trigger_reason: String,
    pub has_existing_config: bool,
}

pub struct SetupWizardState(pub Mutex<SetupWizardStatus>);

impl SetupWizardState {
    pub fn new(status: SetupWizardStatus) -> Self {
        Self(Mutex::new(status))
    }

    pub fn snapshot(&self) -> SetupWizardStatus {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn mark_completed(&self, completed_version: u32) {
        let mut guard = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.completed_version = guard.completed_version.max(completed_version);
        guard.should_show = guard.completed_version < guard.current_version;
        if !guard.should_show {
            guard.trigger_reason = "completed".to_string();
        }
        guard.has_existing_config = true;
    }
}

pub fn state_file_path() -> PathBuf {
    get_ROAMING_DIR().join("flags").join(STATE_FILE_NAME)
}

pub fn load_persisted_state_from_path(path: &Path) -> SetupWizardPersistedState {
    match fs::read_to_string(path) {
        Ok(contents) => match serde_json::from_str::<SetupWizardPersistedState>(&contents) {
            Ok(state) => state,
            Err(err) => {
                tracing::warn!(
                    path = %path.display(),
                    error = %err,
                    "Failed to parse setup wizard state file; falling back to version 0"
                );
                SetupWizardPersistedState::default()
            }
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            SetupWizardPersistedState::default()
        }
        Err(err) => {
            tracing::warn!(
                path = %path.display(),
                error = %err,
                "Failed to read setup wizard state file; falling back to version 0"
            );
            SetupWizardPersistedState::default()
        }
    }
}

static STATE_FILE_LOCK: Mutex<()> = Mutex::new(());

pub fn save_persisted_state_to_path(
    path: &Path,
    state: &SetupWizardPersistedState,
) -> Result<(), String> {
    let _guard = STATE_FILE_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed to create setup wizard state directory: {err}"))?;
    }
    let existing = load_persisted_state_from_path(path);
    let merged = SetupWizardPersistedState {
        completed_version: existing.completed_version.max(state.completed_version),
        ..state.clone()
    };
    let payload = serde_json::to_string_pretty(&merged)
        .map_err(|err| format!("Failed to serialize setup wizard state: {err}"))?;
    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, payload.as_bytes())
        .map_err(|err| format!("Failed to write temporary setup wizard state: {err}"))?;
    if let Err(rename_err) = fs::rename(&tmp_path, path) {
        // Windows rename fails if destination already exists on some filesystems; fall back to direct write.
        let write_result = fs::write(path, payload.as_bytes());
        let _ = fs::remove_file(&tmp_path);
        write_result.map_err(|err| {
            format!("Failed to persist setup wizard state (rename: {rename_err}, write: {err})")
        })?;
    }
    Ok(())
}

pub fn evaluate_launch_status(
    config_existed_before_startup: bool,
    persisted: &SetupWizardPersistedState,
    current_version: u32,
) -> SetupWizardStatus {
    if !config_existed_before_startup {
        return SetupWizardStatus {
            should_show: true,
            completed_version: 0,
            current_version,
            trigger_reason: "first_install".to_string(),
            has_existing_config: false,
        };
    }

    if persisted.completed_version == 0 {
        return SetupWizardStatus {
            should_show: true,
            completed_version: 0,
            current_version,
            trigger_reason: "wizard_introduced".to_string(),
            has_existing_config: true,
        };
    }

    if persisted.completed_version < current_version {
        return SetupWizardStatus {
            should_show: true,
            completed_version: persisted.completed_version,
            current_version,
            trigger_reason: "major_update".to_string(),
            has_existing_config: true,
        };
    }

    SetupWizardStatus {
        should_show: false,
        completed_version: persisted.completed_version,
        current_version,
        trigger_reason: "completed".to_string(),
        has_existing_config: true,
    }
}

pub fn load_launch_status(config_existed_before_startup: bool) -> SetupWizardStatus {
    let persisted = load_persisted_state_from_path(&state_file_path());
    evaluate_launch_status(
        config_existed_before_startup,
        &persisted,
        CURRENT_SETUP_WIZARD_VERSION,
    )
}

pub fn persist_completed_version(completed_version: u32) -> Result<(), String> {
    let state = SetupWizardPersistedState {
        completed_version,
        completed_at: Some(chrono::Utc::now().to_rfc3339()),
        app_version: Some(env!("CARGO_PKG_VERSION").to_string()),
    };
    save_persisted_state_to_path(&state_file_path(), &state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_all_launch_trigger_scenarios() {
        let empty = SetupWizardPersistedState::default();

        let first = evaluate_launch_status(false, &empty, 1);
        assert!(first.should_show);
        assert_eq!(first.trigger_reason, "first_install");
        assert!(!first.has_existing_config);

        let introduced = evaluate_launch_status(true, &empty, 1);
        assert!(introduced.should_show);
        assert_eq!(introduced.trigger_reason, "wizard_introduced");
        assert!(introduced.has_existing_config);

        let completed_v1 = SetupWizardPersistedState {
            completed_version: 1,
            completed_at: None,
            app_version: Some("0.8.2".to_string()),
        };
        let done = evaluate_launch_status(true, &completed_v1, 1);
        assert!(!done.should_show);
        assert_eq!(done.trigger_reason, "completed");

        let major = evaluate_launch_status(true, &completed_v1, 2);
        assert!(major.should_show);
        assert_eq!(major.trigger_reason, "major_update");
        assert_eq!(major.completed_version, 1);
        assert_eq!(major.current_version, 2);

        // Even if state file existed, deleting configs.toml resets onboarding to first_install
        let reset = evaluate_launch_status(false, &completed_v1, 1);
        assert!(reset.should_show);
        assert_eq!(reset.trigger_reason, "first_install");
    }

    #[test]
    fn persists_and_recovers_from_corrupted_state_file() {
        let mut dir = std::env::temp_dir();
        dir.push(format!(
            "fusou-setup-wizard-state-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let path = dir.join("setup-wizard-state.json");

        assert_eq!(load_persisted_state_from_path(&path).completed_version, 0);

        let state = SetupWizardPersistedState {
            completed_version: 1,
            completed_at: Some("2026-12-11T00:00:00Z".to_string()),
            app_version: Some("0.8.2".to_string()),
        };
        save_persisted_state_to_path(&path, &state).unwrap();
        assert_eq!(load_persisted_state_from_path(&path), state);

        // Overwrite works cleanly
        let state_v2 = SetupWizardPersistedState {
            completed_version: 2,
            completed_at: Some("2026-12-12T00:00:00Z".to_string()),
            app_version: Some("0.9.0".to_string()),
        };
        save_persisted_state_to_path(&path, &state_v2).unwrap();
        assert_eq!(load_persisted_state_from_path(&path), state_v2);

        // Corrupted JSON recovers gracefully to 0
        fs::write(&path, "{ invalid json").unwrap();
        assert_eq!(load_persisted_state_from_path(&path).completed_version, 0);

        let _ = fs::remove_dir_all(&dir);
    }
}
