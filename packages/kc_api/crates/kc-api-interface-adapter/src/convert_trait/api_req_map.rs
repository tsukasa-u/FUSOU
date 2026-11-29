use kc_api_interface::cells::{Cell, Cells, KCS_SORTIE_DECK_ID};
use kc_api_interface::interface::{Add, EmitData, Identifier, Set};

use kc_api_dto::endpoints::api_req_map::*;

use crate::{register_trait, InterfaceWrapper, TraitForConvert};

register_trait!(Req, (next, select_eventmap_rank, start_air_base));
register_trait!(Res, (select_eventmap_rank, start_air_base));

impl TraitForConvert for start::Req {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        if let Ok(mut deck_id) = KCS_SORTIE_DECK_ID.lock() {
            *deck_id = Some(self.api_deck_id);
        }
        Some(vec![])
    }
}

impl TraitForConvert for next::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let cell = InterfaceWrapper::<Cell>::from(api_data.clone()).unwrap();
        Some(vec![EmitData::Add(Add::Cell(Box::new(cell)))])
    }
}

impl TraitForConvert for start::Res {
    type Output = EmitData;
    fn convert(&self) -> Option<Vec<EmitData>> {
        let api_data = self.api_data.as_ref()?;
        let cells = InterfaceWrapper::<Cells>::from(api_data.clone()).unwrap();
        Some(vec![
            EmitData::Set(Set::Cells(Box::new(cells))),
            EmitData::Identifier(Identifier::MapStart(())),
        ])
    }
}
