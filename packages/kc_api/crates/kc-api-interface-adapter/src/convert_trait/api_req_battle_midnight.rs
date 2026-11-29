use kc_api_interface::battle::Battle;
use kc_api_interface::interface::{Add, EmitData};

use kc_api_dto::endpoints::api_req_battle_midnight::*;

use crate::{register_trait, InterfaceWrapper, TraitForConvert};

register_trait!(Req, (battle, sp_midnight));

impl TraitForConvert for battle::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let battle = InterfaceWrapper::<Battle>::from(api_data.clone()).unwrap();
        Some(vec![
            EmitData::Add(Add::Battle(battle)),
        ])
    }
}

impl TraitForConvert for sp_midnight::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let battle = InterfaceWrapper::<Battle>::from(api_data.clone()).unwrap();
        Some(vec![
            EmitData::Add(Add::Battle(battle)),
        ])
    }
}
