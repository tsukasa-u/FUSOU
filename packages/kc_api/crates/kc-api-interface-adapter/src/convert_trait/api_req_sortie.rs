use kc_api_interface::battle::Battle;
use kc_api_interface::cells::KCS_CELLS_INDEX;
use kc_api_interface::interface::{Add, EmitData};

use kc_api_dto::endpoints::api_req_sortie::*;

use crate::{register_trait, InterfaceWrapper, TraitForConvert};

register_trait!(
    Req,
    (airbattle, battle, goback_port, ld_airbattle)
);

impl TraitForConvert for goback_port::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        if self.api_result != 1 {
            return Some(vec![]);
        }
        let cell_no = KCS_CELLS_INDEX
            .lock()
            .ok()
            .and_then(|cells| cells.last().copied())?;
        Some(vec![EmitData::Add(Add::Battle(Battle::escape_accepted(
            cell_no,
        )))])
    }
}

impl TraitForConvert for battleresult::Req {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        Some(vec![])
    }
}

impl TraitForConvert for battleresult::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let battle = InterfaceWrapper::<Battle>::from(api_data.clone()).unwrap();
        Some(vec![EmitData::Add(Add::Battle(battle))])
    }
}

impl TraitForConvert for airbattle::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let battle = InterfaceWrapper::<Battle>::from(api_data.clone()).unwrap();
        Some(vec![EmitData::Add(Add::Battle(battle))])
    }
}

impl TraitForConvert for battle::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        // let ships: Ships = self.api_data.clone().into();
        let api_data = self.api_data.as_ref()?;
        let battle = InterfaceWrapper::<Battle>::from(api_data.clone()).unwrap();
        Some(vec![
            // EmitData::Add(Add::Ships(ships)),
            EmitData::Add(Add::Battle(battle)),
        ])
    }
}

impl TraitForConvert for ld_airbattle::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        // let ships: Ships = self.api_data.clone().into();
        let api_data = self.api_data.as_ref()?;
        let battle = InterfaceWrapper::<Battle>::from(api_data.clone()).unwrap();
        Some(vec![
            // EmitData::Add(Add::Ships(ships)),
            EmitData::Add(Add::Battle(battle)),
        ])
    }
}
