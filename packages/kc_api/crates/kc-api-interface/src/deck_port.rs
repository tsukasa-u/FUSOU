use std::sync::LazyLock;
use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub static KCS_BASIC: LazyLock<Mutex<Basic>> = LazyLock::new(|| Mutex::new(Basic { member_id: String::new() }));

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "port.ts")]
pub struct Basic {
    pub member_id: String,
}

impl Basic {
    pub fn load() -> Self {
        let badic = KCS_BASIC.lock().unwrap();
        badic.clone()
    }

    pub fn restore(&self) {
        let mut basic = KCS_BASIC.lock().unwrap();
        *basic = self.clone();
    }
}

pub static KCS_DECKS: LazyLock<Mutex<DeckPorts>> = LazyLock::new(|| {
    Mutex::new(DeckPorts {
        deck_ports: HashMap::new(),
        combined_flag: None,
    })
});

pub static KCS_DECKS_RESTORE: LazyLock<Mutex<DeckPorts>> = LazyLock::new(|| {
    Mutex::new(DeckPorts {
        deck_ports: HashMap::new(),
        combined_flag: None,
    })
});

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "port.ts")]
pub struct DeckPorts {
    pub deck_ports: HashMap<i64, DeckPort>,
    pub combined_flag: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "port.ts")]
pub struct DeckPort {
    pub id: i64,
    pub name: String,
    pub mission: Vec<i64>,
    pub ship: Option<Vec<i64>>,
    pub chart_seiku_value: Option<i64>,
    pub chart_tp_value: Option<i64>,
}

impl DeckPorts {
    pub fn load() -> Self {
        let deck_ports = KCS_DECKS.lock().unwrap();
        deck_ports.clone()
    }

    pub fn load_cashe() -> Self {
        let restore_decks = KCS_DECKS_RESTORE.lock().unwrap();
        restore_decks.clone()
    }

    pub fn restore(&self) {
        let mut deck_ports = KCS_DECKS.lock().unwrap();
        *deck_ports = self.clone();
    }

    pub fn cashe_restore() {
        let mut restore_decks = KCS_DECKS_RESTORE.lock().unwrap();
        let deck_ports = KCS_DECKS.lock().unwrap();
        *restore_decks = deck_ports.clone();
    }
}
