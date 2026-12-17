export const en = {
  // Common
  "common.on": "On",
  "common.off": "Off",
  "common.disabled": "Disabled",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.save": "Save",
  "common.saving": "Saving...",
  "common.discard": "Discard",
  "common.dismiss": "Dismiss",
  "common.back": "Back",
  "common.next": "Next",
  "common.apply": "Apply",
  "common.copy": "Copy",
  "common.copied": "Copied",
  "common.browse": "Browse",
  "common.load": "Load",
  "common.loading": "Loading...",
  "common.refreshing": "Refreshing...",
  "common.checking": "Checking...",
  "common.restarting": "Restarting...",
  "common.delete": "Delete",
  "common.deleting": "Deleting...",
  "common.view": "View",
  "common.modified": "Modified",
  "common.restart_required": "Restart required",
  "common.applies_immediately": "Applies immediately",
  "common.available_after_launch": "Available after launch",
  "common.auto": "Auto",
  "common.custom": "Custom",
  "common.recommended": "Recommended",
  "common.unknown_error": "Unknown error",
  "common.open_setup_wizard": "Setup Wizard",

  // Navigation Tabs
  "tabs.start": "Start",
  "tabs.fleet": "Fleet",
  "tabs.ship": "Ship",
  "tabs.equip": "Equip",
  "tabs.item": "Item",
  "tabs.quest": "Quest",
  "tabs.uploads": "Uploads",
  "tabs.settings": "Settings",
  "tabs.logs": "Logs",
  "tabs.policy": "Policy",

  // Titlebar
  "titlebar.capture_screenshot": "Capture Screenshot (External Window)",
  "titlebar.capturing_screenshot": "Capturing screenshot...",
  "titlebar.capturing": "Capturing...",
  "titlebar.reload_external": "Reload External Window (Shift+Click: Reload App)",
  "titlebar.reload_app": "Reload App",
  "titlebar.mute_audio": "Mute Audio",
  "titlebar.unmute_audio": "Unmute Audio",
  "titlebar.game_volume": "Game volume",
  "titlebar.switch_dock": "Switch Panel Dock Position (Current: {position})",
  "titlebar.hide_game_title": "Hide Game View (keeps game running)",
  "titlebar.show_game_title": "Show Game View",
  "titlebar.hide_game": "Hide Game",
  "titlebar.show_game": "Show Game",
  "titlebar.minimize": "Minimize",
  "titlebar.maximize": "Maximize",
  "titlebar.restore": "Restore",
  "titlebar.close": "Close",

  // Start Page
  "start.title": "Launch Options",
  "start.subtitle":
    "Configure proxy routing, choose which windows to open, and launch FUSOU.",
  "start.wizard_button": "Quick Setup Wizard",
  "start.proxy_section": "Proxy Server",
  "start.run_proxy_title": "Run Proxy Server",
  "start.run_proxy_desc":
    "Run the local proxy server to observe response data from the KanColle server.",
  "start.already_running": "Already running",
  "start.state_mismatch": "State mismatch",
  "start.mismatch_title": "Proxy State Mismatch",
  "start.mismatch_pac_stopped":
    "Proxy server is running, but PAC server is stopped. Restart FUSOU from the System Tray.",
  "start.mismatch_proxy_stopped":
    "PAC server is running, but Proxy server is stopped. Restart FUSOU from the System Tray.",
  "start.mismatch_generic":
    "Something went wrong. Restart FUSOU from the System Tray.",
  "start.recheck_status": "Recheck status",
  "start.kc_server_title": "KanColle Server",
  "start.kc_server_desc":
    "Select your server or keep Auto Listen to use the configured server automatically.",
  "start.auto_listen": "Auto Listen",
  "start.windows_section": "Application Windows",
  "start.open_app_title": "Open App",
  "start.open_app_desc":
    "Open the internal FUSOU KanColle data viewer dashboard.",
  "start.open_kc_title": "Open KanColle",
  "start.open_kc_desc": "Open the KanColle game page in the built-in WebView.",
  "start.ready_title": "Ready to Launch?",
  "start.ready_desc":
    "Review your proxy and window options above. Click Start to launch the selected services and windows.",
  "start.launch_button": "Start",
  "start.launching": "Launching...",

  // Settings Page
  "settings.title": "Settings",
  "settings.subtitle":
    "Configure FUSOU application preferences, manage snapshot sync, upload auth diagnostics, and cached response loaders.",
  "settings.wizard_card_title": "Setup Wizard",
  "settings.wizard_card_desc":
    "Re-open the guided setup wizard to configure language, data sharing, COND display, and proxy port with presets or step-by-step guidance.",
  "settings.wizard_open_button": "Open Setup Wizard",
  "settings.sync_section": "Sync & Application",
  "settings.manual_snapshot_title": "Manual Snapshot Sync",
  "settings.manual_snapshot_desc":
    "Trigger an immediate snapshot synchronization with the configured server.",
  "settings.sync_snapshot_btn": "Sync Snapshot",
  "settings.syncing": "Syncing...",
  "settings.reload_ui_title": "Reload Application UI",
  "settings.reload_ui_desc":
    "Reload FUSOU dashboard pages without affecting the KanColle game window.",
  "settings.reload_ui_btn": "Reload UI",
  "settings.session_section": "Session & Authentication",
  "settings.session_health_title": "Upload Auth Session Health",
  "settings.session_health_desc":
    "Inspect cached anonymous dataset token availability, size, and expiration.",
  "settings.check_session_btn": "Check Session Health",
  "settings.session_label": "Session",
  "settings.session_present": "Present",
  "settings.session_missing": "Missing",
  "settings.status_label": "Status",
  "settings.status_ok": "Looks OK",
  "settings.status_invalid": "Invalid / Corrupted",
  "settings.dataset_token_label": "Dataset Token",
  "settings.expires_label": "Expires",
  "settings.clear_session_title": "Clear Local Session",
  "settings.clear_session_desc":
    "Remove cached local upload tokens on this device so anonymous authentication runs fresh on next login.",
  "settings.force_sign_out_btn": "Force Local Sign Out",
  "settings.signing_out": "Signing out...",
  "settings.confirm_sign_out_title": "Confirm Local Sign Out",
  "settings.confirm_sign_out_desc":
    "This clears cached local upload tokens on this device; they will be re-issued automatically on your next game login.",
  "settings.confirm_sign_out_btn": "Confirm Sign Out",
  "settings.web_link_title": "Link FUSOU-WEB Account",
  "settings.web_link_desc":
    "Issue a one-time link code (valid for 5 minutes) and open FUSOU-WEB to associate your dataset with your Web account without polling.",
  "settings.web_link_open_btn": "Open FUSOU-WEB",
  "settings.web_link_copy_btn": "Copy Link Code",
  "settings.web_linking": "Issuing...",
  "settings.cached_data_section": "Cached Game Data",
  "settings.load_all_title": "Load All Cached Data",
  "settings.load_all_desc":
    "Restore locally saved KanColle master and member response data in dependency order without querying the game server.",
  "settings.load_all_btn": "Load All Data",
  "settings.individual_loaders": "Individual Dataset Loaders",

  // Config Editor
  "config.file_label": "Configuration File",
  "config.open_file": "Open configs.toml",
  "config.reset_defaults": "Reset to Defaults",
  "config.load_error_title": "Failed to Load Configuration",
  "config.save_error_title": "Could Not Save Configuration",
  "config.pending_restart_title": "Restart Pending",
  "config.pending_restart_desc":
    "Saved changes for {keys} will take effect after restarting FUSOU.",
  "config.restart_failed_title": "Restart Failed",
  "config.restart_now": "Restart Now",
  "config.ui_display_section": "UI Display & Layout",
  "config.advanced_section": "Advanced Configuration",
  "config.modified_count": "{count} modified",
  "config.unsaved_one": "1 unsaved change",
  "config.unsaved_other": "{count} unsaved changes",
  "config.restart_required_count": "Restart required ({count})",
  "config.fix_validation": "Fix highlighted validation errors before saving.",
  "config.save_hint": "Changes are written to configs.toml when you save.",
  "config.save_changes": "Save Changes",
  "config.senders_title": "Specialized Observation Senders",
  "config.senders_desc":
    "Choose whether each telemetry collector uploads observations to FUSOU-WEB or saves local JSON Lines (.jsonl) files.",
  "config.senders_auth_note":
    "Remote uploads require Enable Authentication & Cloud Sync.",
  "config.sender_upload": "Upload",
  "config.sender_local_jsonl": "Local JSONL",
  "config.server_auto_listen": "Auto Listen (Detect automatically)",
  "config.server_custom": "Custom hostname / IP...",
  "config.value_required": "Value is required.",
  "config.desktop_required_restart":
    "Desktop runtime is required to restart FUSOU.",

  // Restart Modal
  "restart.title": "Restart Required to Apply Changes",
  "restart.desc":
    "Your settings have been saved to configs.toml. Restart FUSOU now to apply the updated configuration, or choose Restart Later to apply it on the next launch.",
  "restart.waiting_list": "Changes Waiting for Restart ({count})",
  "restart.note":
    "Restarting closes the game window and cleanly shuts down the local proxy before relaunching FUSOU.",
  "restart.later": "Restart Later",
  "restart.now": "Restart Now",

  // Uploads / Data Collection Status
  "uploads.title": "Uploads",
  "uploads.subtitle":
    "Inspect pending upload retry queues and local deduplication suppression keys.",
  "uploads.pending_section": "Pending Uploads",
  "uploads.pending_title": "Pending Upload Retry",
  "uploads.pending_desc":
    "Force retry pending uploads immediately without waiting for the next startup or retry interval. You can also retry or delete each pending item directly.",
  "uploads.refresh_status": "Refresh Status",
  "uploads.retry_now_btn": "Retry Pending Now",
  "uploads.run_retry": "Run Retry",
  "uploads.retrying": "Retrying...",
  "uploads.suppression_section": "Upload Suppression",
  "uploads.refresh_suppression": "Refresh Suppression",

  // Policy Panel
  "policy.back_to_app": "Back to App",
  "policy.title": "Communication Integrity Policy",
  "policy.subtitle": "Operational & Read-Only Observation Principles",
  "policy.principles_heading": "Design Principles",
  "policy.intro":
    "FUSOU APP is a read-only observation tool that displays information from in-game traffic. The following principles define how FUSOU operates.",
  "policy.item_1": "Read-only observation of in-game traffic",
  "policy.item_2": "No packet modification; pass-through only",
  "policy.item_3": "No extra requests sent to game servers",
  "policy.item_4": "No cheat or macro automation functionality",
  "policy.item_5": "No packet spoofing or identity falsification",
  "policy.contact_heading": "Contact",
  "policy.contact_desc":
    "For bug reports, feature requests, or policy inquiries, please reach out via the links below.",
  "policy.copyright_heading": "Copyright",
  "policy.copyright_desc":
    "Images and game data displayed in this tool are quoted in accordance with Article 32 of the Japanese Copyright Act. All rights belong to their respective owners.",

  // Update Page
  "update.title": "Application Update",
  "update.subtitle":
    "Check for new releases, review changelog notes, or install updates.",
  "update.check_btn": "Check for Updates",
  "update.checking_title": "Checking for updates",
  "update.checking_desc": "Contacting release server for the latest version...",
  "update.error_title": "Update Error",
  "update.error_hint":
    "Try checking again or install manually from GitHub Releases.",
  "update.open_releases": "Open GitHub Releases",
  "update.view_releases": "View GitHub Releases",
  "update.installed_title": "Update Installed",
  "update.installed_desc":
    "Installation is complete. Restart FUSOU to apply the new version.",
  "update.restart_btn": "Restart Application",
  "update.available_title": "New Version Available",
  "update.available_desc":
    "FUSOU v{version} is available to download and install.",
  "update.current_version": "Current Version",
  "update.available_version": "Available Version",
  "update.release_date": "Release Date",
  "update.not_specified": "Not specified",
  "update.release_notes": "Release Notes",
  "update.downloading": "Downloading & installing update...",
  "update.auto_restart_note":
    "The application will restart automatically after installation completes.",
  "update.auto_btn": "Update Automatically",
  "update.browser_preview_title": "Browser Preview Mode",
  "update.browser_preview_desc":
    "Automatic update checks run inside the FUSOU desktop app. You can browse release builds directly on GitHub.",
  "update.up_to_date_title": "You Are Up to Date",
  "update.up_to_date_desc":
    "You are already running the latest version of FUSOU.",
  "update.back_to_launch": "Back to Launch Page",

  // Not Found Page
  "not_found.title": "Page Not Found",
  "not_found.desc": "The requested page could not be found.",
  "not_found.back": "Back to Start",

  // Setup Wizard
  "wizard.header_title": "FUSOU Setup Wizard",
  "wizard.header_subtitle": "Configure essential settings in a few steps",
  "wizard.banner.first_install":
    "Welcome to FUSOU! Let's configure the minimum settings needed to get started.",
  "wizard.banner.wizard_introduced":
    "Your existing configuration has been loaded. Review language and recommended settings without losing your current setup.",
  "wizard.banner.major_update":
    "FUSOU has updated important configuration options. Your existing settings are preserved — please review the changes below.",
  "wizard.banner.manual":
    "Your current settings are pre-filled below. Adjust via a preset template or step by step.",
  "wizard.step.language": "Language",
  "wizard.step.mode": "Template",
  "wizard.step.data": "Data",
  "wizard.step.display": "Display",
  "wizard.step.proxy": "Proxy",
  "wizard.step.review": "Review",

  // Wizard Step 1: Language & Theme
  "wizard.lang.title": "Display Language / 言語設定",
  "wizard.lang.desc":
    "Choose your preferred UI language. Changes apply immediately.",
  "wizard.lang.ja": "日本語 (Japanese)",
  "wizard.lang.ja_desc": "Display all menus, settings, and fleet data in Japanese.",
  "wizard.lang.en": "English",
  "wizard.lang.en_desc": "Display all menus, settings, and fleet data in English.",
  "wizard.lang.auto": "Follow OS Language (Auto)",
  "wizard.lang.auto_desc":
    "Automatically match your operating system language.",
  "wizard.theme.title": "Color Theme",
  "wizard.theme.light": "Light",
  "wizard.theme.dark": "Dark",

  // Wizard Step 2: Mode / Preset Selection
  "wizard.mode.title": "Choose How to Configure",
  "wizard.mode.desc":
    "Pick a ready-made template for quick setup, or customize each item step by step.",
  "wizard.mode.current_badge": "Matches current settings",
  "wizard.mode.changes_badge": "{count} change(s) from current",
  "wizard.mode.no_changes_badge": "No changes from current",
  "wizard.mode.keep_current_title": "Keep Current Settings & Customize",
  "wizard.mode.keep_current_desc":
    "Start from your existing configs.toml values and adjust only what you need step by step.",
  "wizard.mode.apply_template_btn": "Review & Apply Template",
  "wizard.mode.customize_btn": "Customize Step by Step",

  // Wizard Presets
  "wizard.preset.recommended.title": "Recommended (Community Data Contributor)",
  "wizard.preset.recommended.desc":
    "Contribute anonymized battle, asset, and observation data to FUSOU while showing full fleet info (including COND values).",
  "wizard.preset.local_only.title": "Local Storage Only (No Cloud Upload)",
  "wizard.preset.local_only.desc":
    "Disable all cloud uploads and save battle tables and JSONL logs only to your local PC.",
  "wizard.preset.viewer_only.title": "Viewer Only (Minimal / Read-Only)",
  "wizard.preset.viewer_only.desc":
    "No cloud upload and no local saving. Hides numeric COND values for a lightweight, minimal display.",
  "wizard.preset.oss_companion.title": "External OSS Companion (Fixed Proxy Port)",
  "wizard.preset.oss_companion.desc":
    "Fixes the local proxy port (default 3128) so external OSS tools can connect to FUSOU as their upstream proxy.",

  // Wizard Step 3: Data Consent & Storage
  "wizard.data.title": "Data Submission & Local Storage",
  "wizard.data.desc":
    "Decide whether to contribute anonymized game observation data and whether to save records on your PC.",
  "wizard.data.consent_title": "Do you consent to anonymized cloud data submission?",
  "wizard.data.consent_desc":
    "FUSOU only observes read-only game responses. No passwords, DMM credentials, or packet modifications are ever used.",
  "wizard.data.consent_yes": "Yes, enable anonymous cloud sync",
  "wizard.data.consent_no": "No, keep everything offline",
  "wizard.data.cloud_section": "Cloud Data to Submit",
  "wizard.data.cloud_disabled_note":
    "Cloud submission is off. Enable consent above to choose which datasets to submit.",
  "wizard.data.cloud_select_all": "Select all",
  "wizard.data.cloud_clear_all": "Clear all",
  "wizard.data.cloud_battle": "Battle & Port Database (Shared R2)",
  "wizard.data.cloud_battle_desc":
    "Upload battle logs and master tables to the shared FUSOU dataset.",
  "wizard.data.cloud_assets": "Game Asset Sync",
  "wizard.data.cloud_assets_desc":
    "Upload newly cached game images/metadata (JS/audio excluded).",
  "wizard.data.cloud_quest": "Quest Tree Observations (Experimental)",
  "wizard.data.cloud_ship_growth": "Ship Growth Observations",
  "wizard.data.cloud_soku": "Fleet Speed (Soku) Observations",
  "wizard.data.cloud_remodel": "Remodel Recipe Observations (Experimental)",
  "wizard.data.local_section": "Local Storage (Save on Your PC)",
  "wizard.data.local_db": "Save Battle & Port Data Locally",
  "wizard.data.local_db_desc":
    "Write KanColle battle and master tables to your local storage directory.",
  "wizard.data.local_jsonl": "Save Observation Logs Locally (.jsonl)",
  "wizard.data.local_jsonl_desc":
    "Save Quest, Ship Growth, Speed, and Remodel observations as local JSON Lines files.",
  "wizard.data.local_jsonl_details": "Individual local JSONL toggles",

  // Wizard Step 4: Extended Info Display & Window Mode
  "wizard.display.title": "Extended Info Display & Window Layout",
  "wizard.display.desc":
    "Configure whether to show extended values (such as numeric COND) and choose your preferred window layout.",
  "wizard.display.cond_title": "Show Numeric COND Value (Fatigue / Morale)",
  "wizard.display.cond_desc":
    "Choose whether to display exact numeric ship condition values (like other OSS viewers) or keep them hidden as \"--\" while retaining icons.",
  "wizard.display.cond_on": "Show numeric COND (e.g. 49 / 85)",
  "wizard.display.cond_off": "Hide numeric COND (show \"--\" with icons only)",
  "wizard.display.window_title": "Window Mode",
  "wizard.display.window_desc":
    "Choose between two separate windows or a single docked window combining FUSOU and the game view.",
  "wizard.display.window_separate": "Separate Windows",
  "wizard.display.window_separate_desc":
    "Open FUSOU dashboard and KanColle game in independent windows.",
  "wizard.display.window_combined": "Combined Single Window",
  "wizard.display.window_combined_desc":
    "Dock FUSOU panel beside or below the game view in one window.",

  // Wizard Step 5: External OSS Proxy Fixed Port
  "wizard.proxy.title": "Proxy Port Settings (For External OSS Tools)",
  "wizard.proxy.desc":
    "Configure whether FUSOU uses an automatic port or a fixed local proxy port.",
  "wizard.proxy.auto_title": "Automatic Port (Recommended for FUSOU Standalone)",
  "wizard.proxy.auto_desc":
    "Automatically picks an available port on each launch (proxy_server_port = 0).",
  "wizard.proxy.fixed_title": "Fixed Port (For Using Other OSS Tools)",
  "wizard.proxy.fixed_desc":
    "Bind FUSOU's local proxy to a fixed port so external tools can connect reliably.",
  "wizard.proxy.upstream_explanation":
    "This fixed port is the value you enter as the Upstream Proxy in other OSS tools (such as 74EO, ElectronicObserver, or poi). Fixing this port avoids having to reconfigure those tools every time FUSOU restarts.",
  "wizard.proxy.port_label": "Proxy Server Port (1024–65535 recommended)",
  "wizard.proxy.preview_label": "Upstream Proxy Address for Other OSS Tools",
  "wizard.proxy.pac_advanced": "Advanced: Fixed PAC Server Port (Optional)",
  "wizard.proxy.pac_port_label": "PAC Server Port (0 = automatic)",
  "wizard.proxy.pac_port_desc":
    "Normally leave at 0. Set a fixed port only if another tool references FUSOU's proxy.pac URL directly.",

  // Wizard Step 6: Review & Apply
  "wizard.review.title": "Review & Apply Settings",
  "wizard.review.desc":
    "Check the summary of changes to be written to configs.toml. Unlisted settings remain untouched.",
  "wizard.review.no_changes":
    "No settings were changed from your current configuration. Click Finish to complete the setup wizard.",
  "wizard.review.before": "Before",
  "wizard.review.after": "After",
  "wizard.review.restart_warning":
    "{count} setting(s) require restarting FUSOU to take effect.",
  "wizard.review.finish_btn": "Save & Finish",
  "wizard.review.skip_btn": "Skip (Don't show again)",
  "wizard.review.later_btn": "Remind me next launch",
  "wizard.done.title": "Setup Complete",
  "wizard.done.restart_desc":
    "Your settings have been saved. Restart FUSOU now to apply proxy, sync, or window mode changes.",
  "wizard.done.restart_later": "Restart Later & Close",

  // Game Viewers (Materials, Fleets, NDocks, AirBase, Items, Quests, Spec, Battles, Logs)
  "materials.title": "Materials",
  "materials.empty":
    "Loading Material Data ... or resources are completely depleted",
  "fleet.title": "Fleets",
  "fleet.all_hidden": "All fleets are hidden by UI config.",
  "fleet.loading": "Loading Fleet Data ...",
  "fleet.first": "1st Fleet",
  "fleet.second": "2nd Fleet",
  "fleet.third": "3rd Fleet",
  "fleet.fourth": "4th Fleet",
  "ndock.title": "Repair Docks",
  "ndock.loading": "Loading Repair Dock Data ...",
  "ndock.empty_slot": "Empty",
  "airbase.title": "Air Base",
  "airbase.loading": "Loading Air Base Data ...",
  "items.title": "Items",
  "items.normal": "Normal Items",
  "items.special": "Special Items",
  "items.purchased": "Purchased Items",
  "items.resources": "Resource Shelf",
  "items.furniture": "Furniture Store",
  "items.search_placeholder": "Search items...",
  "quests.title": "Quests",
  "quests.accepted": "Accepted",
  "quests.available": "Available",
  "quests.completed": "Completed",
  "quests.search_placeholder": "Search quests...",
  "battles.title": "Battles",
  "battles.loading": "Waiting for Battle Data ...",
  "spec.ship_list": "Ship List",
  "spec.equip_list": "Equipment List",
  "spec.ship_table_title": "Ship Specification Table",
  "spec.equip_table_title": "Equipment Specification Table",
  "spec.select_properties": "Select Properties",
  "spec.visible_columns": "Visible Columns",
  "spec.categorized": "Categorized",
  "spec.filtered": "Filtered",
  "spec.done": "Done",
  "spec.reset_filter": "Reset Filter",
  "spec.clear_all": "Clear All",
  "spec.show_all": "Show All",
  "spec.hide_all": "Hide All",
  "spec.or": "OR",
  "spec.input_number": "Input Number",
  "spec.min": "Min",
  "spec.max": "Max",
  "spec.eq": "Eq",
  "spec.sort": "Sort",
  "spec.reset_sort": "Reset Sort",
  "spec.order": "Order",
  "spec.asc": "ASC",
  "spec.desc": "DESC",
  "spec.sort_parameters": "Sort Parameters",
  "spec.sort_default": "Default",
  "spec.sort_column": "Sort by this column",
  "spec.search_name": "Search Name",
  "spec.search": "Search",
  "spec.clear_search": "Clear search",
  "spec.locked": "Locked",
  "spec.none": "None",
  "spec.speed.slow": "Slow",
  "spec.speed.fast": "Fast",
  "spec.speed.fast_plus": "Fast+",
  "spec.speed.fastest": "Fastest",
  "spec.range.short": "Short",
  "spec.range.medium": "Medium",
  "spec.range.long": "Long",
  "spec.range.very_long": "Very Long",
  "spec.prop.ship_name": "Ship Name",
  "spec.prop.equip_name": "Equip Name",
  "spec.prop.ship_type": "Ship Type",
  "spec.prop.equip_type": "Equip Type",
  "spec.prop.level": "Level",
  "spec.prop.equip_level": "Level",
  "spec.prop.durability": "Durability",
  "spec.prop.firepower": "Firepower",
  "spec.prop.torpedo": "Torpedo",
  "spec.prop.anti_air": "Anti-Air",
  "spec.prop.speed": "Speed",
  "spec.prop.armor": "Armor",
  "spec.prop.evasion": "Evasion",
  "spec.prop.anti_submarine": "Anti-Submarine",
  "spec.prop.luck": "Luck",
  "spec.prop.aircraft": "Aircraft",
  "spec.prop.recon": "Recon",
  "spec.prop.range": "Range",
  "spec.prop.proficiency": "Proficiency",
  "spec.prop.bomb": "Bomb",
  "spec.prop.anti_bomber": "Anti-Bomber",
  "spec.prop.interception": "Interception",
  "spec.prop.distance": "Distance",
  "logs.search_placeholder": "Filter logs...",
  "logs.clear": "Clear",
  "logs.auto_scroll": "Auto-scroll",
  "logs.live": "Live",
  "logs.paused": "Paused",
} as const;

export type TranslationKey = keyof typeof en;
