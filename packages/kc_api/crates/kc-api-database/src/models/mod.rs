/// Exhaustively destructures a `kc_api_interface` struct into local bindings.
///
/// This macro syntactically forbids `..` rest patterns. Every field on `$ty`
/// MUST appear in either `use: [...]` (persisted or used during conversion) or
/// `ignore: [...]` (explicitly acknowledged as intentionally omitted, with an
/// inline rationale comment).
///
/// Whenever a new field is added to a `kc_api_interface` struct, every model
/// converter using `unpack_interface!` immediately fails to compile (`E0027`)
/// until the field is consciously handled.
macro_rules! unpack_interface {
    (
        $src:expr => $ty:path {
            use: [
                $(
                    $(#[$use_meta:meta])*
                    $used:ident $(: $pat:pat)?
                ),* $(,)?
            ],
            ignore: [
                $(
                    $(#[$ign_meta:meta])*
                    $ignored:ident
                ),* $(,)?
            ] $(,)?
        }
    ) => {
        let $ty {
            $(
                $(#[$use_meta])*
                $used $(: $pat)?,
            )*
            $(
                $(#[$ign_meta])*
                $ignored: _,
            )*
        } = $src;
    };
    (
        $src:expr => $ty:path {
            use: [
                $(
                    $(#[$use_meta:meta])*
                    $used:ident $(: $pat:pat)?
                ),* $(,)?
            ] $(,)?
        }
    ) => {
        let $ty {
            $(
                $(#[$use_meta])*
                $used $(: $pat)?,
            )*
        } = $src;
    };
}

pub(crate) use unpack_interface;

pub mod airbase;
pub mod battle;
pub mod cell;
pub mod deck;
pub mod env_info;
pub mod quest;
pub mod remodel;
pub mod ship;
pub mod ship_growth;
pub mod soku_speed_observed;
pub mod slotitem;
