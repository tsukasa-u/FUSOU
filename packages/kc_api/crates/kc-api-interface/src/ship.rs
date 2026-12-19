use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub static KCS_SHIPS: LazyLock<Mutex<Ships>> = LazyLock::new(|| {
    Mutex::new(Ships {
        ships: HashMap::new(),
    })
});

pub static KCS_SHIPS_RESTORE: LazyLock<Mutex<Ships>> = LazyLock::new(|| {
    Mutex::new(Ships {
        ships: HashMap::new(),
    })
});

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "port.ts")]
pub struct Ships {
    pub ships: HashMap<i64, Ship>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "port.ts")]
pub struct Ship {
    pub id: i64,
    pub ship_id: Option<i64>,
    pub lv: Option<i64>, // レベル
    pub exp: Option<Vec<i64>>,
    pub nowhp: Option<i64>,         // 現在HP
    pub maxhp: Option<i64>,         // 最大HP
    pub soku: Option<i64>,          // 速力
    pub leng: Option<i64>,          // 射程
    pub slot: Option<Vec<i64>>,     // 装備
    pub onslot: Option<Vec<i64>>,   // 艦載機搭載数
    pub slot_ex: Option<i64>,       // 補強増設
    pub fuel: Option<i64>,          // 燃料
    pub bull: Option<i64>,          // 弾薬
    pub slotnum: Option<i64>,       // 装備スロット数
    pub cond: Option<i64>,          // 疲労度
    #[ts(optional)]
    pub cond_state: Option<i64>,    // 0:red,1:orange,2:normal,3:kiralow,4:kiramid,5:kirahigh
    pub karyoku: Option<Vec<i64>>,  // 火力
    pub raisou: Option<Vec<i64>>,   // 雷装
    pub taiku: Option<Vec<i64>>,    // 対空
    pub soukou: Option<Vec<i64>>,   // 装甲
    pub kaihi: Option<Vec<i64>>,    // 回避
    pub taisen: Option<Vec<i64>>,   // 対潜
    pub sakuteki: Option<Vec<i64>>, // 索敵
    pub lucky: Option<Vec<i64>>,    // 運
    pub sally_area: Option<i64>,
    pub sortie_tag_id: Option<i64>,
    pub sp_effect_items: Option<SpEffectItems>,
    #[ts(optional)]
    pub locked: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "port.ts")]
pub struct SpEffectItems {
    pub items: HashMap<i64, SpEffectItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "port.ts")]
pub struct SpEffectItem {
    pub kind: i64,
    pub raig: Option<i64>,
    pub souk: Option<i64>,
    pub houg: Option<i64>,
    pub kaih: Option<i64>,
}

impl Ships {
    pub fn load() -> Self {
        let ship_map = KCS_SHIPS.lock().unwrap();
        ship_map.clone()
    }

    pub fn load_cashe() -> Self {
        let restore_map = KCS_SHIPS_RESTORE.lock().unwrap();
        restore_map.clone()
    }

    pub fn restore(&self) {
        let mut ship_map = KCS_SHIPS.lock().unwrap();
        ship_map.clone_from(self);
    }

    pub fn cashe_restore() {
        let mut restore_map = KCS_SHIPS_RESTORE.lock().unwrap();
        let ship_map = KCS_SHIPS.lock().unwrap();
        restore_map.clone_from(&ship_map);
    }

    pub fn add_or(&self) {
        #[inline]
        fn replace_if_some<T: Clone>(dst: &mut Option<T>, src: Option<&T>) {
            if let Some(value) = src {
                if let Some(existing) = dst.as_mut() {
                    existing.clone_from(value);
                } else {
                    *dst = Some(value.clone());
                }
            }
        }

        let mut ship_map = KCS_SHIPS.lock().unwrap();
        for (key, ship) in &self.ships {
            if let Some(existing) = ship_map.ships.get_mut(key) {
                existing.id = ship.id;
                existing.ship_id = ship.ship_id.or(existing.ship_id);
                existing.lv = ship.lv.or(existing.lv);
                replace_if_some(&mut existing.exp, ship.exp.as_ref());
                existing.nowhp = ship.nowhp.or(existing.nowhp);
                existing.maxhp = ship.maxhp.or(existing.maxhp);
                existing.soku = ship.soku.or(existing.soku);
                existing.leng = ship.leng.or(existing.leng);
                replace_if_some(&mut existing.slot, ship.slot.as_ref());
                replace_if_some(&mut existing.onslot, ship.onslot.as_ref());
                existing.slot_ex = ship.slot_ex.or(existing.slot_ex);
                existing.fuel = ship.fuel.or(existing.fuel);
                existing.bull = ship.bull.or(existing.bull);
                existing.slotnum = ship.slotnum.or(existing.slotnum);
                existing.cond = ship.cond.or(existing.cond);
                existing.cond_state = ship.cond_state.or(existing.cond_state);
                replace_if_some(&mut existing.karyoku, ship.karyoku.as_ref());
                replace_if_some(&mut existing.raisou, ship.raisou.as_ref());
                replace_if_some(&mut existing.taiku, ship.taiku.as_ref());
                replace_if_some(&mut existing.soukou, ship.soukou.as_ref());
                replace_if_some(&mut existing.kaihi, ship.kaihi.as_ref());
                replace_if_some(&mut existing.taisen, ship.taisen.as_ref());
                replace_if_some(&mut existing.sakuteki, ship.sakuteki.as_ref());
                replace_if_some(&mut existing.lucky, ship.lucky.as_ref());
                existing.sally_area = ship.sally_area.or(existing.sally_area);
                existing.sortie_tag_id = ship.sortie_tag_id.or(existing.sortie_tag_id);
                replace_if_some(
                    &mut existing.sp_effect_items,
                    ship.sp_effect_items.as_ref(),
                );
                existing.locked = ship.locked.or(existing.locked);
            } else {
                ship_map.ships.insert(*key, ship.clone());
            }
        }
    }
}
