// Common integration logic for port table data

use kc_api::database::integrate::integrate;
use kc_api::database::models::airbase::{AirBase, PlaneInfo};
use kc_api::database::models::battle::{
    AirBaseAirAttack, AirBaseAirAttackList, AirBaseAssult, Battle, CarrierBaseAssault,
    DestructionBattle,
    ClosingRaigeki, FriendlySupportHourai, FriendlySupportHouraiList, Hougeki, HougekiList,
    MidnightHougeki, MidnightHougekiList, NightSupportHourai, OpeningAirAttack,
    OpeningAirAttackList, OpeningRaigeki, OpeningTaisen, OpeningTaisenList, SupportAirattack,
    SupportHourai, BattleResult
};
use kc_api::database::models::cell::Cells;
use kc_api::database::models::deck::{EnemyDeck, FriendDeck, OwnDeck, SupportDeck};
use kc_api::database::models::env_info::EnvInfo;
use kc_api::database::models::ship::{EnemyShip, FriendShip, OwnShip};
use kc_api::database::models::slotitem::{EnemySlotItem, FriendSlotItem, OwnSlotItem};
use kc_api::database::table::PortTableEnum;

/// Integrate multiple port table files by table name
/// Returns the integrated bytes or an error
pub fn integrate_by_table_name(
    table_name: &str,
    file_contents: &[Vec<u8>],
) -> Result<Vec<u8>, String> {
    let table_enum = table_name
        .parse::<PortTableEnum>()
        .map_err(|()| format!("Invalid table name: {table_name}"))?;

    match table_enum {
        PortTableEnum::EnvInfo => integrate::<EnvInfo>(file_contents),
        PortTableEnum::Cells => integrate::<Cells>(file_contents),
        PortTableEnum::AirBase => integrate::<AirBase>(file_contents),
        PortTableEnum::PlaneInfo => integrate::<PlaneInfo>(file_contents),
        PortTableEnum::OwnSlotItem => integrate::<OwnSlotItem>(file_contents),
        PortTableEnum::EnemySlotItem => integrate::<EnemySlotItem>(file_contents),
        PortTableEnum::FriendSlotItem => integrate::<FriendSlotItem>(file_contents),
        PortTableEnum::OwnShip => integrate::<OwnShip>(file_contents),
        PortTableEnum::EnemyShip => integrate::<EnemyShip>(file_contents),
        PortTableEnum::FriendShip => integrate::<FriendShip>(file_contents),
        PortTableEnum::OwnDeck => integrate::<OwnDeck>(file_contents),
        PortTableEnum::SupportDeck => integrate::<SupportDeck>(file_contents),
        PortTableEnum::EnemyDeck => integrate::<EnemyDeck>(file_contents),
        PortTableEnum::FriendDeck => integrate::<FriendDeck>(file_contents),
        PortTableEnum::AirBaseAirAttack => integrate::<AirBaseAirAttack>(file_contents),
        PortTableEnum::AirBaseAirAttackList => integrate::<AirBaseAirAttackList>(file_contents),
        PortTableEnum::AirBaseAssult => integrate::<AirBaseAssult>(file_contents),
        PortTableEnum::CarrierBaseAssault => integrate::<CarrierBaseAssault>(file_contents),
        PortTableEnum::ClosingRaigeki => integrate::<ClosingRaigeki>(file_contents),
        PortTableEnum::FriendlySupportHourai => integrate::<FriendlySupportHourai>(file_contents),
        PortTableEnum::FriendlySupportHouraiList => {
            integrate::<FriendlySupportHouraiList>(file_contents)
        }
        PortTableEnum::Hougeki => integrate::<Hougeki>(file_contents),
        PortTableEnum::HougekiList => integrate::<HougekiList>(file_contents),
        PortTableEnum::MidnightHougeki => integrate::<MidnightHougeki>(file_contents),
        PortTableEnum::MidnightHougekiList => integrate::<MidnightHougekiList>(file_contents),
        PortTableEnum::NightSupportHourai => integrate::<NightSupportHourai>(file_contents),
        PortTableEnum::NightSupportAirattack | PortTableEnum::SupportAirattack => {
            integrate::<SupportAirattack>(file_contents)
        }
        PortTableEnum::OpeningAirAttack => integrate::<OpeningAirAttack>(file_contents),
        PortTableEnum::OpeningAirAttackList => integrate::<OpeningAirAttackList>(file_contents),
        PortTableEnum::OpeningRaigeki => integrate::<OpeningRaigeki>(file_contents),
        PortTableEnum::OpeningTaisen => integrate::<OpeningTaisen>(file_contents),
        PortTableEnum::OpeningTaisenList => integrate::<OpeningTaisenList>(file_contents),
        PortTableEnum::SupportHourai => integrate::<SupportHourai>(file_contents),
        PortTableEnum::Battle => integrate::<Battle>(file_contents),
        PortTableEnum::BattleResult => integrate::<BattleResult>(file_contents),
        PortTableEnum::DestructionBattle => integrate::<DestructionBattle>(file_contents),
    }
    .map_err(|e| e.to_string())
}
