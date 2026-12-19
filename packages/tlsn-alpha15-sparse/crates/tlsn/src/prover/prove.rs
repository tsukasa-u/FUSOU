use std::time::{SystemTime, UNIX_EPOCH};

use mpc_tls::SessionKeys;
use mpz_common::Context;
use mpz_memory_core::binary::Binary;
use mpz_vm_core::Vm;
use rangeset::set::RangeSet;
use tlsn_core::{
    ProverOutput,
    config::prove::ProveConfig,
    transcript::{
        ContentType, Direction, TlsTranscript, Transcript, TranscriptCommitment, TranscriptSecret,
    },
};

use crate::{
    Error, Result,
    transcript_internal::{
        TranscriptRefs,
        auth::prove_plaintext,
        commit::hash::{HashCommitWorkspace, prove_hash},
    },
};

pub(crate) async fn prove<T: Vm<Binary> + Send + Sync>(
    ctx: &mut Context,
    vm: &mut T,
    keys: &SessionKeys,
    transcript: &Transcript,
    tls_transcript: &TlsTranscript,
    config: &ProveConfig,
) -> Result<ProverOutput> {
    let mut output = ProverOutput {
        transcript_commitments: Vec::default(),
        transcript_secrets: Vec::default(),
    };

    let (reveal_sent, reveal_recv) = config.reveal().cloned().unwrap_or_default();
    let (mut commit_sent, mut commit_recv) = (RangeSet::default(), RangeSet::default());
    if let Some(commit_config) = config.transcript_commit() {
        commit_config
            .iter_hash()
            .for_each(|((direction, idx), _)| match direction {
                Direction::Sent => commit_sent.union_mut(idx),
                Direction::Received => commit_recv.union_mut(idx),
            });
    }

    let transcript_refs = TranscriptRefs {
        sent: prove_plaintext(
            vm,
            keys.client_write_key,
            keys.client_write_iv,
            transcript.sent(),
            tls_transcript
                .sent()
                .iter()
                .filter(|record| record.typ == ContentType::ApplicationData),
            &reveal_sent,
            &commit_sent,
        )
        .map_err(|e| {
            Error::internal()
                .with_msg("proving failed during sent plaintext commitment")
                .with_source(e)
        })?,
        recv: prove_plaintext(
            vm,
            keys.server_write_key,
            keys.server_write_iv,
            transcript.received(),
            tls_transcript
                .recv()
                .iter()
                .filter(|record| record.typ == ContentType::ApplicationData),
            &reveal_recv,
            &commit_recv,
        )
        .map_err(|e| {
            Error::internal()
                .with_msg("proving failed during received plaintext commitment")
                .with_source(e)
        })?,
    };

    if let Some(batch_size) = hash_commit_batch_size()? {
        let hash_inputs = config
            .transcript_commit()
            .filter(|commit_config| commit_config.has_hash())
            .map(|commit_config| {
                commit_config
                    .iter_hash()
                    .map(|((direction, idx), alg)| (*direction, idx.clone(), *alg))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        output.transcript_commitments.reserve(hash_inputs.len());
        output.transcript_secrets.reserve(hash_inputs.len());
        let mut hash_workspace =
            HashCommitWorkspace::with_capacity(batch_size.min(hash_inputs.len()));

        vm.execute_all(ctx).await.map_err(|e| {
            Error::internal()
                .with_msg("proving failed during plaintext execution")
                .with_source(e)
        })?;

        for (batch_index, batch) in hash_inputs.chunks(batch_size).enumerate() {
            measurement_marker(&format!("hash-batch-{batch_index}-start"));
            hash_workspace
                .prepare_prover(vm, &transcript_refs, batch.iter().cloned())
                .map_err(|e| {
                    Error::internal()
                        .with_msg("proving failed during hash commitment setup")
                        .with_source(e)
                })?;
            vm.execute_all(ctx).await.map_err(|e| {
                Error::internal()
                    .with_msg("proving failed during batched hash execution")
                    .with_source(e)
            })?;
            hash_workspace.try_recv().map_err(|e| {
                Error::internal()
                    .with_msg("proving failed during hash commitment finalization")
                    .with_source(e)
            })?;
            for (commitment, secret) in hash_workspace.prover_outputs() {
                output
                    .transcript_commitments
                    .push(TranscriptCommitment::Hash(commitment));
                output
                    .transcript_secrets
                    .push(TranscriptSecret::Hash(secret));
            }
            measurement_marker(&format!("hash-batch-{batch_index}-complete"));
        }
    } else {
        let hash_commitments = if let Some(commit_config) = config.transcript_commit()
            && commit_config.has_hash()
        {
            Some(
                prove_hash(
                    vm,
                    &transcript_refs,
                    commit_config
                        .iter_hash()
                        .map(|((dir, idx), alg)| (*dir, idx.clone(), *alg)),
                )
                .map_err(|e| {
                    Error::internal()
                        .with_msg("proving failed during hash commitment setup")
                        .with_source(e)
                })?,
            )
        } else {
            None
        };

        vm.execute_all(ctx).await.map_err(|e| {
            Error::internal()
                .with_msg("proving failed during zk execution")
                .with_source(e)
        })?;

        if let Some((hash_fut, hash_secrets)) = hash_commitments {
            let hash_commitments = hash_fut.try_recv().map_err(|e| {
                Error::internal()
                    .with_msg("proving failed during hash commitment finalization")
                    .with_source(e)
            })?;
            for (commitment, secret) in hash_commitments.into_iter().zip(hash_secrets) {
                output
                    .transcript_commitments
                    .push(TranscriptCommitment::Hash(commitment));
                output
                    .transcript_secrets
                    .push(TranscriptSecret::Hash(secret));
            }
        }
    }

    Ok(output)
}

fn hash_commit_batch_size() -> Result<Option<usize>> {
    match std::env::var("FUSOU_MPC_HASH_COMMIT_BATCH_SIZE") {
        Ok(value) if value == "unbatched" => {
            measurement_marker("hash-commit-batching-disabled");
            Ok(None)
        }
        Ok(value) => {
            let batch_size = value.parse::<usize>().map_err(|error| {
                Error::config()
                    .with_msg("invalid FUSOU_MPC_HASH_COMMIT_BATCH_SIZE")
                    .with_source(error)
            })?;
            if batch_size == 0 {
                return Err(
                    Error::config().with_msg("FUSOU_MPC_HASH_COMMIT_BATCH_SIZE must be positive")
                );
            }
            measurement_marker(&format!("hash-commit-batch-size-{batch_size}"));
            Ok(Some(batch_size))
        }
        Err(std::env::VarError::NotPresent) => {
            measurement_marker("hash-commit-batch-size-1");
            Ok(Some(1))
        }
        Err(error) => Err(Error::config()
            .with_msg("could not read FUSOU_MPC_HASH_COMMIT_BATCH_SIZE")
            .with_source(error)),
    }
}

fn measurement_marker(phase: &str) {
    if std::env::var_os("FUSOU_MPC_MEMORY_MEASUREMENT").is_some()
        && let Ok(now) = SystemTime::now().duration_since(UNIX_EPOCH)
    {
        eprintln!("MPC_PHASE,{},prover,{phase}", now.as_nanos());
    }
}
