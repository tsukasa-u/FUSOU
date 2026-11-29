use std::sync::LazyLock;
use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub static KCS_MATERIALS: LazyLock<Mutex<Materials>> = LazyLock::new(|| {
    Mutex::new(Materials {
        materials: HashMap::new(),
        furniture_coin: None,
    })
});

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "port.ts")]
pub struct Materials {
    pub materials: HashMap<usize, i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub furniture_coin: Option<i64>,
}

impl Materials {
    pub fn load() -> Self {
        KCS_MATERIALS.lock().unwrap().clone()
    }

    pub fn restore(&self) {
        *KCS_MATERIALS.lock().unwrap() = self.clone();
    }

    pub fn add_or(&self) {
        let mut materials = KCS_MATERIALS.lock().unwrap();
        for (key, value) in &self.materials {
            materials.materials.insert(*key, *value);
        }
    }
}
