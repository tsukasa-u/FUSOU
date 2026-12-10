#![allow(dead_code)]

use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::sync::{LazyLock, Mutex};

static DISCORD_CLIENT: LazyLock<Mutex<Option<DiscordIpcClient>>> =
    LazyLock::new(|| Mutex::new(None));

fn get_enable_integration() -> bool {
    configs::get_user_configs_for_app()
        .discord
        .get_enable_discord_integration()
}

fn non_empty_trimmed(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

fn resolve_client_id_from(
    config_client_id: Option<&str>,
    runtime_env: Option<&str>,
    build_env: Option<&str>,
) -> Option<String> {
    non_empty_trimmed(config_client_id)
        .or_else(|| non_empty_trimmed(runtime_env))
        .or_else(|| non_empty_trimmed(build_env))
}

fn resolve_client_id() -> Option<String> {
    let config_id = configs::get_user_configs_for_app().discord.get_client_id();
    let runtime_env = std::env::var("DISCORD_CLIENT_ID").ok();
    resolve_client_id_from(
        Some(config_id.as_str()),
        runtime_env.as_deref(),
        std::option_env!("DISCORD_CLIENT_ID"),
    )
}

fn create_client() -> Result<DiscordIpcClient, String> {
    let Some(client_id) = resolve_client_id() else {
        return Err(
            "Discord client_id is not configured (set app.discord.client_id in configs.toml or DISCORD_CLIENT_ID)"
                .to_string(),
        );
    };

    Ok(DiscordIpcClient::new(&client_id))
}

fn ensure_client_initialized(client_slot: &mut Option<DiscordIpcClient>) -> bool {
    if client_slot.is_some() {
        return true;
    }

    match create_client() {
        Ok(client) => {
            *client_slot = Some(client);
            true
        }
        Err(e) => {
            tracing::error!("Failed to initialize Discord client: {}", e);
            false
        }
    }
}

pub fn connect() {
    if !get_enable_integration() {
        return;
    }

    let mut guard = DISCORD_CLIENT.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if !ensure_client_initialized(&mut guard) {
        return;
    }

    if let Some(client) = guard.as_mut() {
        match client.connect() {
            Ok(()) => tracing::info!("Connected to Discord"),
            Err(e) => tracing::error!("Failed to connect to Discord: {}", e),
        }
    }
}

pub fn set_activity(state: &str, details: &str) {
    if !get_enable_integration() {
        return;
    }

    let result = {
        let mut guard = DISCORD_CLIENT
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.as_mut().map(|client| {
            client.set_activity(
                activity::Activity::new()
                    .state(state)
                    .details(details)
                    .timestamps(activity::Timestamps::new().start(0)),
            )
        })
    };

    match result {
        None => {
            tracing::debug!("Skipping Discord activity update because client is not initialized");
        }
        Some(Err(e)) => tracing::error!("Failed to set Discord activity: {e}"),
        Some(Ok(())) => {}
    }
}

pub fn set_activity_button(state: &str, details: &str, label: &str, url: &str) {
    if !get_enable_integration() {
        return;
    }

    let elapsed_time =
        match std::time::SystemTime::now().duration_since(std::time::SystemTime::UNIX_EPOCH) {
            Ok(elapsed) => elapsed.as_secs() as i64,
            Err(_) => 0,
        };

    let buttons = vec![activity::Button::new(label, url)];
    let discord_cfg = configs::get_user_configs_for_app().discord;
    let large_image = discord_cfg.get_custom_image_url();
    let custom_message = discord_cfg.get_custom_message();
    let custom_details = discord_cfg.get_custom_details();

    let activity_payload = if discord_cfg.get_use_custom_message() {
        if discord_cfg.get_use_custom_image() {
            activity::Activity::new()
                .state(&custom_message)
                .details(&custom_details)
                .timestamps(activity::Timestamps::new().start(elapsed_time))
                .assets(activity::Assets::new().large_image(large_image.as_str()))
        } else {
            activity::Activity::new()
                .state(&custom_message)
                .details(&custom_details)
                .timestamps(activity::Timestamps::new().start(elapsed_time))
        }
    } else {
        activity::Activity::new()
            .state(state)
            .details(details)
            .timestamps(activity::Timestamps::new().start(elapsed_time))
            .buttons(buttons)
    };

    let result = {
        let mut guard = DISCORD_CLIENT
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .as_mut()
            .map(|client| client.set_activity(activity_payload))
    };

    match result {
        None => {
            tracing::debug!("Skipping Discord activity update because client is not initialized");
        }
        Some(Err(e)) => tracing::error!("Failed to set Discord activity: {e}"),
        Some(Ok(())) => {}
    }
}

pub fn close() {
    let mut guard = DISCORD_CLIENT.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(client) = guard.as_mut() else {
        return;
    };

    if let Err(e) = client.clear_activity() {
        tracing::debug!("Failed to clear Discord activity before close: {}", e);
    }

    match client.close() {
        Ok(()) => tracing::info!("Disconnected from Discord"),
        Err(e) => tracing::error!("Failed to disconnect from Discord: {}", e),
    }

    *guard = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_client_id_prefers_config_then_runtime_env_then_build_env() {
        assert_eq!(
            resolve_client_id_from(Some(" 111 "), Some("222"), Some("333")),
            Some("111".to_string())
        );
        assert_eq!(
            resolve_client_id_from(Some("   "), Some(" 222 "), Some("333")),
            Some("222".to_string())
        );
        assert_eq!(
            resolve_client_id_from(None, Some(""), Some(" 333 ")),
            Some("333".to_string())
        );
        assert_eq!(resolve_client_id_from(Some(""), Some(" "), None), None);
    }
}
