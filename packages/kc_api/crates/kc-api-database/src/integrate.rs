use apache_avro::{AvroSchema, Error};
use register_trait::{TraitForDecode, TraitForEncode};
use serde::{Deserialize, Serialize};

use crate::{decode, encode};

pub fn integrate<T>(datas: &[Vec<u8>]) -> Result<Vec<u8>, Error>
where
    T: TraitForEncode + TraitForDecode + AvroSchema + Serialize + for<'de> Deserialize<'de>,
{
    let mut merged_data = Vec::new();
    for data in datas {
        merged_data.extend(decode::decode::<T>(data)?);
    }

    encode::encode::<T>(&merged_data)
}
