use crate::InterfaceWrapper;
use kc_api_dto::endpoints as kcapi_main;
use kc_api_interface::deck_port::{Basic, DeckPort, DeckPorts};
use std::collections::HashMap;

impl From<kcapi_main::api_port::port::ApiBasic> for InterfaceWrapper<Basic> {
    fn from(basic: kcapi_main::api_port::port::ApiBasic) -> Self {
        Self(Basic {
            member_id: basic.api_member_id,
        })
    }
}

impl From<Vec<kcapi_main::api_port::port::ApiDeckPort>> for InterfaceWrapper<DeckPorts> {
    fn from(deck_ports: Vec<kcapi_main::api_port::port::ApiDeckPort>) -> Self {
        let mut deck_port_list = HashMap::with_capacity(4);
        for deck_port in deck_ports {
            deck_port_list.insert(
                deck_port.api_id,
                InterfaceWrapper::<DeckPort>::from(deck_port).unwrap(),
            );
        }
        Self(DeckPorts {
            deck_ports: deck_port_list,
            combined_flag: None,
        })
    }
}

impl From<kcapi_main::api_port::port::ApiDeckPort> for InterfaceWrapper<DeckPort> {
    fn from(deck_port: kcapi_main::api_port::port::ApiDeckPort) -> Self {
        Self(DeckPort {
            id: deck_port.api_id,
            name: deck_port.api_name,
            mission: deck_port.api_mission,
            ship: Some(deck_port.api_ship),
            chart_seiku_value: None,
            chart_tp_value: None,
        })
    }
}

impl From<kcapi_main::api_port::port::ApiData> for InterfaceWrapper<DeckPorts> {
    fn from(api_data: kcapi_main::api_port::port::ApiData) -> Self {
        let combined_ships = if api_data.api_combined_flag.is_some_and(|flag| flag > 0)
            && api_data.api_deck_port.len() >= 2
        {
            let first = &api_data.api_deck_port[0].api_ship;
            let second = &api_data.api_deck_port[1].api_ship;
            let mut merged = Vec::with_capacity(first.len() + second.len());
            merged.extend_from_slice(first);
            merged.extend_from_slice(second);
            Some(merged)
        } else {
            None
        };
        let mut deck_ports = Self::from(api_data.api_deck_port).unwrap();
        deck_ports.combined_flag = api_data.api_combined_flag;
        if let Some(merged) = combined_ships {
            if let Some(deck_port) = deck_ports.deck_ports.get_mut(&1) {
                deck_port.ship = Some(merged);
            }
        }
        Self(deck_ports)
    }
}

impl From<kcapi_main::api_get_member::deck::ApiData> for InterfaceWrapper<DeckPort> {
    fn from(deck_port: kcapi_main::api_get_member::deck::ApiData) -> Self {
        Self(DeckPort {
            id: deck_port.api_id,
            name: deck_port.api_name,
            mission: deck_port.api_mission,
            ship: Some(deck_port.api_ship),
            chart_seiku_value: None,
            chart_tp_value: None,
        })
    }
}
