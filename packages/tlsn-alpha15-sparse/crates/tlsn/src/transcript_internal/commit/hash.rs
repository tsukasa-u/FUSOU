//! Plaintext hash commitments.

use std::collections::HashMap;

use mpz_core::bitvec::BitVec;
#[cfg(feature = "hash-blake3")]
use mpz_hash::blake3::Blake3;
#[cfg(feature = "hash-keccak256")]
use mpz_hash::keccak256::Keccak256;
use mpz_hash::sha256::Sha256;
use mpz_memory_core::{
    DecodeFutureTyped, MemoryExt, Vector,
    binary::{Binary, U8},
};
use mpz_vm_core::{Vm, VmError, prelude::*};
use rangeset::set::RangeSet;
use tlsn_core::{
    hash::{Blinder, Hash, HashAlgId, TypedHash},
    transcript::{
        Direction,
        hash::{PlaintextHash, PlaintextHashSecret},
    },
};

use crate::{Role, transcript_internal::TranscriptRefs};

type HashCommitInnerOutput = (
    Direction,
    RangeSet<usize>,
    HashAlgId,
    Array<U8, 32>,
    Vector<U8>,
);

/// Future which will resolve to the committed hash values.
#[derive(Debug)]
pub(crate) struct HashCommitFuture {
    #[allow(clippy::type_complexity)]
    futs: Vec<(
        Direction,
        RangeSet<usize>,
        HashAlgId,
        DecodeFutureTyped<BitVec, Vec<u8>>,
    )>,
}

impl HashCommitFuture {
    /// Tries to receive the value, returning an error if the value is not
    /// ready.
    pub(crate) fn try_recv(mut self) -> Result<Vec<PlaintextHash>, HashCommitError> {
        let mut output = Vec::with_capacity(self.futs.len());
        self.try_recv_into(&mut output)?;
        Ok(output)
    }

    fn try_recv_into(&mut self, output: &mut Vec<PlaintextHash>) -> Result<(), HashCommitError> {
        output.clear();
        for (direction, idx, alg, mut fut) in self.futs.drain(..) {
            let hash = fut
                .try_recv()
                .map_err(|_| HashCommitError::decode())?
                .ok_or_else(HashCommitError::decode)?;
            output.push(PlaintextHash {
                direction,
                idx,
                hash: TypedHash {
                    alg,
                    value: Hash::try_from(hash).map_err(HashCommitError::convert)?,
                },
            });
        }

        Ok(())
    }
}

/// Prove plaintext hash commitments.
pub(crate) fn prove_hash(
    vm: &mut dyn Vm<Binary>,
    refs: &TranscriptRefs,
    idxs: impl IntoIterator<Item = (Direction, RangeSet<usize>, HashAlgId)>,
) -> Result<(HashCommitFuture, Vec<PlaintextHashSecret>), HashCommitError> {
    let mut inner_output = Vec::new();
    let mut hashers = HashMap::new();
    hash_commit_inner(
        vm,
        Role::Prover,
        refs,
        idxs,
        &mut inner_output,
        &mut hashers,
    )?;
    let mut futs = Vec::with_capacity(inner_output.len());
    let mut secrets = Vec::with_capacity(inner_output.len());
    for (direction, idx, alg, hash_ref, blinder_ref) in inner_output {
        let blinder: Blinder = rand::random();

        vm.assign(blinder_ref, blinder.as_bytes().to_vec())?;
        vm.commit(blinder_ref)?;

        let hash_fut = vm.decode(Vector::<U8>::from(hash_ref))?;

        futs.push((direction, idx.clone(), alg, hash_fut));
        secrets.push(PlaintextHashSecret {
            direction,
            idx,
            blinder,
            alg,
        });
    }

    Ok((HashCommitFuture { futs }, secrets))
}

/// Verify plaintext hash commitments.
pub(crate) fn verify_hash(
    vm: &mut dyn Vm<Binary>,
    refs: &TranscriptRefs,
    idxs: impl IntoIterator<Item = (Direction, RangeSet<usize>, HashAlgId)>,
) -> Result<HashCommitFuture, HashCommitError> {
    let mut inner_output = Vec::new();
    let mut hashers = HashMap::new();
    hash_commit_inner(
        vm,
        Role::Verifier,
        refs,
        idxs,
        &mut inner_output,
        &mut hashers,
    )?;
    let mut futs = Vec::with_capacity(inner_output.len());
    for (direction, idx, alg, hash_ref, blinder_ref) in inner_output {
        vm.commit(blinder_ref)?;

        let hash_fut = vm.decode(Vector::<U8>::from(hash_ref))?;

        futs.push((direction, idx, alg, hash_fut));
    }

    Ok(HashCommitFuture { futs })
}

#[derive(Clone)]
enum Hasher {
    Sha256(Sha256),
    #[cfg(feature = "hash-blake3")]
    Blake3(Blake3),
    #[cfg(feature = "hash-keccak256")]
    Keccak256(Keccak256),
}

pub(crate) struct HashCommitWorkspace {
    future: HashCommitFuture,
    secrets: Vec<PlaintextHashSecret>,
    output: Vec<PlaintextHash>,
    inner_output: Vec<HashCommitInnerOutput>,
    hashers: HashMap<HashAlgId, Hasher>,
}

impl HashCommitWorkspace {
    pub(crate) fn with_capacity(capacity: usize) -> Self {
        let capacity = capacity.max(1);
        Self {
            future: HashCommitFuture {
                futs: Vec::with_capacity(capacity),
            },
            secrets: Vec::with_capacity(capacity),
            output: Vec::with_capacity(capacity),
            inner_output: Vec::with_capacity(capacity),
            hashers: HashMap::with_capacity(1),
        }
    }

    pub(crate) fn prepare_prover(
        &mut self,
        vm: &mut dyn Vm<Binary>,
        refs: &TranscriptRefs,
        idxs: impl IntoIterator<Item = (Direction, RangeSet<usize>, HashAlgId)>,
    ) -> Result<(), HashCommitError> {
        self.clear_batch();
        hash_commit_inner(
            vm,
            Role::Prover,
            refs,
            idxs,
            &mut self.inner_output,
            &mut self.hashers,
        )?;
        self.hashers.clear();
        for (direction, idx, alg, hash_ref, blinder_ref) in self.inner_output.drain(..) {
            let blinder: Blinder = rand::random();
            vm.assign(blinder_ref, blinder.as_bytes().to_vec())?;
            vm.commit(blinder_ref)?;
            let hash_fut = vm.decode(Vector::<U8>::from(hash_ref))?;
            self.future
                .futs
                .push((direction, idx.clone(), alg, hash_fut));
            self.secrets.push(PlaintextHashSecret {
                direction,
                idx,
                blinder,
                alg,
            });
        }
        Ok(())
    }

    pub(crate) fn prepare_verifier(
        &mut self,
        vm: &mut dyn Vm<Binary>,
        refs: &TranscriptRefs,
        idxs: impl IntoIterator<Item = (Direction, RangeSet<usize>, HashAlgId)>,
    ) -> Result<(), HashCommitError> {
        self.clear_batch();
        hash_commit_inner(
            vm,
            Role::Verifier,
            refs,
            idxs,
            &mut self.inner_output,
            &mut self.hashers,
        )?;
        self.hashers.clear();
        for (direction, idx, alg, hash_ref, blinder_ref) in self.inner_output.drain(..) {
            vm.commit(blinder_ref)?;
            let hash_fut = vm.decode(Vector::<U8>::from(hash_ref))?;
            self.future.futs.push((direction, idx, alg, hash_fut));
        }
        Ok(())
    }

    pub(crate) fn try_recv(&mut self) -> Result<(), HashCommitError> {
        self.future.try_recv_into(&mut self.output)
    }

    pub(crate) fn prover_outputs(
        &mut self,
    ) -> impl Iterator<Item = (PlaintextHash, PlaintextHashSecret)> + '_ {
        self.output.drain(..).zip(self.secrets.drain(..))
    }

    pub(crate) fn verifier_outputs(&mut self) -> impl Iterator<Item = PlaintextHash> + '_ {
        self.output.drain(..)
    }

    fn clear_batch(&mut self) {
        self.future.futs.clear();
        self.secrets.clear();
        self.output.clear();
        self.inner_output.clear();
        self.hashers.clear();
    }
}

/// Commit plaintext hashes of the transcript.
#[allow(clippy::type_complexity)]
fn hash_commit_inner(
    vm: &mut dyn Vm<Binary>,
    role: Role,
    refs: &TranscriptRefs,
    idxs: impl IntoIterator<Item = (Direction, RangeSet<usize>, HashAlgId)>,
    output: &mut Vec<HashCommitInnerOutput>,
    hashers: &mut HashMap<HashAlgId, Hasher>,
) -> Result<(), HashCommitError> {
    output.clear();
    hashers.clear();
    for (direction, idx, alg) in idxs {
        let blinder = vm.alloc_vec::<U8>(16)?;
        match role {
            Role::Prover => vm.mark_private(blinder)?,
            Role::Verifier => vm.mark_blind(blinder)?,
        }

        let hash = match alg {
            HashAlgId::SHA256 => {
                let mut hasher = if let Some(Hasher::Sha256(hasher)) = hashers.get(&alg).cloned() {
                    hasher
                } else {
                    let hasher = Sha256::new_with_init(vm).map_err(HashCommitError::hasher)?;
                    hashers.insert(alg, Hasher::Sha256(hasher.clone()));
                    hasher
                };

                let refs = match direction {
                    Direction::Sent => &refs.sent,
                    Direction::Received => &refs.recv,
                };

                for range in idx.iter() {
                    hasher.update(&refs.get(range).expect("plaintext refs are valid"));
                }

                hasher.update(&blinder);
                hasher.finalize(vm).map_err(HashCommitError::hasher)?
            }
            #[cfg(feature = "hash-blake3")]
            HashAlgId::BLAKE3 => {
                let mut hasher = if let Some(Hasher::Blake3(hasher)) = hashers.get(&alg).cloned() {
                    hasher
                } else {
                    let hasher = Blake3::new(vm).map_err(HashCommitError::hasher)?;
                    hashers.insert(alg, Hasher::Blake3(hasher.clone()));
                    hasher
                };

                let refs = match direction {
                    Direction::Sent => &refs.sent,
                    Direction::Received => &refs.recv,
                };

                for range in idx.iter() {
                    hasher
                        .update(vm, &refs.get(range).expect("plaintext refs are valid"))
                        .map_err(HashCommitError::hasher)?;
                }
                hasher
                    .update(vm, &blinder)
                    .map_err(HashCommitError::hasher)?;
                hasher.finalize(vm).map_err(HashCommitError::hasher)?
            }
            #[cfg(feature = "hash-keccak256")]
            HashAlgId::KECCAK256 => {
                let mut hasher = if let Some(Hasher::Keccak256(hasher)) = hashers.get(&alg).cloned()
                {
                    hasher
                } else {
                    let hasher = Keccak256::new_with_init(vm).map_err(HashCommitError::hasher)?;
                    hashers.insert(alg, Hasher::Keccak256(hasher.clone()));
                    hasher
                };

                let refs = match direction {
                    Direction::Sent => &refs.sent,
                    Direction::Received => &refs.recv,
                };

                for range in idx.iter() {
                    hasher
                        .update(vm, &refs.get(range).expect("plaintext refs are valid"))
                        .map_err(HashCommitError::hasher)?;
                }

                hasher
                    .update(vm, &blinder)
                    .map_err(HashCommitError::hasher)?;
                hasher.finalize(vm).map_err(HashCommitError::hasher)?
            }
            alg => {
                return Err(HashCommitError::unsupported_alg(alg));
            }
        };

        output.push((direction, idx, alg, hash, blinder));
    }

    Ok(())
}

/// Error type for hash commitments.
#[derive(Debug, thiserror::Error)]
#[error(transparent)]
pub(crate) struct HashCommitError(#[from] ErrorRepr);

impl HashCommitError {
    fn decode() -> Self {
        Self(ErrorRepr::Decode)
    }

    fn convert(e: &'static str) -> Self {
        Self(ErrorRepr::Convert(e))
    }

    fn hasher<E>(e: E) -> Self
    where
        E: Into<Box<dyn std::error::Error + Send + Sync>>,
    {
        Self(ErrorRepr::Hasher(e.into()))
    }

    fn unsupported_alg(alg: HashAlgId) -> Self {
        Self(ErrorRepr::UnsupportedAlg { alg })
    }
}

#[derive(Debug, thiserror::Error)]
#[error("hash commit error: {0}")]
enum ErrorRepr {
    #[error("VM error: {0}")]
    Vm(VmError),
    #[error("failed to decode hash")]
    Decode,
    #[error("failed to convert hash: {0}")]
    Convert(&'static str),
    #[error("unsupported hash algorithm: {alg}")]
    UnsupportedAlg { alg: HashAlgId },
    #[error("hasher error: {0}")]
    Hasher(Box<dyn std::error::Error + Send + Sync>),
}

impl From<VmError> for HashCommitError {
    fn from(value: VmError) -> Self {
        Self(ErrorRepr::Vm(value))
    }
}
