use crate::models::unpack_interface;
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct QuestIngestEvent {
    pub timestamp_ms: i64,
    pub event_type: String,
    pub quest_id: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct QuestIngestSnapshotQuest {
    pub quest_id: i64,
    pub quest_type: i64,
    pub category: i64,
    pub label_type: i64,
    pub title: String,
    pub detail: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct QuestIngestSnapshot {
    pub timestamp_ms: i64,
    pub page_no: i64,
    pub quests: Vec<QuestIngestSnapshotQuest>,
}

impl From<kc_api_interface::quest::QuestEvent> for QuestIngestEvent {
    fn from(event: kc_api_interface::quest::QuestEvent) -> Self {
        unpack_interface!(event => kc_api_interface::quest::QuestEvent {
            use: [timestamp, event_type, quest_id],
        });
        Self {
            timestamp_ms: timestamp,
            event_type,
            quest_id,
        }
    }
}

impl From<kc_api_interface::quest::Quests> for QuestIngestSnapshot {
    fn from(snapshot: kc_api_interface::quest::Quests) -> Self {
        unpack_interface!(snapshot => kc_api_interface::quest::Quests {
            use: [timestamp, page_no, quests],
            ignore: [
                count,          // pagination metadata (UI-only)
                completed_kind, // UI tab metadata
                exec_count,     // active quest slot counter
                exec_type,      // active quest filter
                completed,      // completion state tracked via QuestIngestEvent
            ],
        });

        let mut quests = quests
            .into_values()
            .map(|q| {
                unpack_interface!(q => kc_api_interface::quest::Quest {
                    use: [no, quest_type, category, label_type, title, detail],
                    ignore: [
                        state,         // per-user active/completed state (excluded from shared catalog)
                        voice_id,      // audio playback metadata
                        get_material,  // reward details (tracked separately)
                        bonus_flag,    // UI bonus indicator
                        progress_flag, // per-user progress state
                        invalid_flag,  // UI lock indicator
                        lost_badges,   // UI badge indicator
                    ],
                });
                QuestIngestSnapshotQuest {
                    quest_id: no,
                    quest_type,
                    category,
                    label_type,
                    title,
                    detail,
                }
            })
            .collect::<Vec<_>>();

        quests.sort_by_key(|q| q.quest_id);

        Self {
            timestamp_ms: timestamp.unwrap_or_else(|| {
                let elapsed = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default();
                elapsed.as_millis() as i64
            }),
            page_no: page_no.max(0),
            quests,
        }
    }
}