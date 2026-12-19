use std::time::{SystemTime, UNIX_EPOCH};

use mpc_tls::SessionKeys;
use mpz_common::Context;
use mpz_memory_core::binary::Binary;
use mpz_vm_core::Vm;
use rangeset::set::RangeSet;
use tlsn_core::{
    VerifierOutput,
    config::prove::ProveRequest,
    connection::{HandshakeData, ServerName},
    transcript::{
        ContentType, Direction, PartialTranscript, Record, TlsTranscript, TranscriptCommitment,
    },
    webpki::ServerCertVerifier,
};

use crate::{
    Error, Result,
    transcript_internal::{
        TranscriptRefs,
        auth::verify_plaintext,
        commit::hash::{HashCommitWorkspace, verify_hash},
    },
};

#[allow(clippy::too_many_arguments)]
pub(crate) async fn verify<T: Vm<Binary> + Send + Sync>(
    ctx: &mut Context,
    vm: &mut T,
    keys: &SessionKeys,
    cert_verifier: &ServerCertVerifier,
    tls_transcript: &TlsTranscript,
    request: ProveRequest,
    handshake: Option<(ServerName, HandshakeData)>,
    transcript: Option<PartialTranscript>,
) -> Result<VerifierOutput> {
    measurement_marker("proof-verifier-start");
    let ciphertext_sent = collect_ciphertext(tls_transcript.sent());
    let ciphertext_recv = collect_ciphertext(tls_transcript.recv());
    measurement_marker("ciphertext-collected");

    let transcript = if let Some((auth_sent, auth_recv)) = request.reveal() {
        let Some(transcript) = transcript else {
            return Err(Error::internal().with_msg(
                "verification failed: prover requested to reveal data but did not send transcript",
            ));
        };

        if transcript.len_sent() != ciphertext_sent.len()
            || transcript.len_received() != ciphertext_recv.len()
        {
            return Err(
                Error::internal().with_msg("verification failed: transcript length mismatch")
            );
        }

        if transcript.sent_authed() != auth_sent {
            return Err(Error::internal().with_msg("verification failed: sent auth data mismatch"));
        }

        if transcript.received_authed() != auth_recv {
            return Err(
                Error::internal().with_msg("verification failed: received auth data mismatch")
            );
        }

        transcript
    } else {
        PartialTranscript::new(ciphertext_sent.len(), ciphertext_recv.len())
    };

    let server_name = if let Some((name, cert_data)) = handshake {
        let tlsn_core::connection::CertBinding::V1_2(binding) =
            tls_transcript.certificate_binding()
        else {
            return Err(
                Error::internal().with_msg("verification failed: unsupported cert binding version")
            );
        };
        cert_data
            .verify(
                cert_verifier,
                tls_transcript.time(),
                &binding.server_ephemeral_key,
                &name,
            )
            .map_err(|e| {
                Error::internal()
                    .with_msg("verification failed: certificate verification failed")
                    .with_source(e)
            })?;

        Some(name)
    } else {
        None
    };

    let (mut commit_sent, mut commit_recv) = (RangeSet::default(), RangeSet::default());
    if let Some(commit_config) = request.transcript_commit() {
        commit_config
            .iter_hash()
            .for_each(|(direction, idx, _)| match direction {
                Direction::Sent => commit_sent.union_mut(idx),
                Direction::Received => commit_recv.union_mut(idx),
            });
    }

    let (sent_refs, sent_proof) = verify_plaintext(
        vm,
        keys.client_write_key,
        keys.client_write_iv,
        &transcript,
        Direction::Sent,
        &ciphertext_sent,
        tls_transcript
            .sent()
            .iter()
            .filter(|record| record.typ == ContentType::ApplicationData),
        transcript.sent_authed(),
        &commit_sent,
    )
    .map_err(|e| {
        Error::internal()
            .with_msg("verification failed during sent plaintext verification")
            .with_source(e)
    })?;
    measurement_marker("sent-plaintext-setup-complete");
    let (recv_refs, recv_proof) = verify_plaintext(
        vm,
        keys.server_write_key,
        keys.server_write_iv,
        &transcript,
        Direction::Received,
        &ciphertext_recv,
        tls_transcript
            .recv()
            .iter()
            .filter(|record| record.typ == ContentType::ApplicationData),
        transcript.received_authed(),
        &commit_recv,
    )
    .map_err(|e| {
        Error::internal()
            .with_msg("verification failed during received plaintext verification")
            .with_source(e)
    })?;
    measurement_marker("received-plaintext-setup-complete");

    let transcript_refs = TranscriptRefs {
        sent: sent_refs,
        recv: recv_refs,
    };

    let mut transcript_commitments = Vec::new();
    if let Some(batch_size) = hash_commit_batch_size()? {
        let hash_inputs = request
            .transcript_commit()
            .filter(|commit_config| commit_config.has_hash())
            .map(|commit_config| commit_config.iter_hash().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        transcript_commitments.reserve(hash_inputs.len());
        let mut hash_workspace =
            HashCommitWorkspace::with_capacity(batch_size.min(hash_inputs.len()));

        vm.execute_all(ctx).await.map_err(|e| {
            Error::internal()
                .with_msg("verification failed during plaintext execution")
                .with_source(e)
        })?;

        for (batch_index, batch) in hash_inputs.chunks(batch_size).enumerate() {
            measurement_marker(&format!("hash-batch-{batch_index}-start"));
            hash_workspace
                .prepare_verifier(vm, &transcript_refs, batch.iter().cloned())
                .map_err(|e| {
                    Error::internal()
                        .with_msg("verification failed during hash commitment setup")
                        .with_source(e)
                })?;
            vm.execute_all(ctx).await.map_err(|e| {
                Error::internal()
                    .with_msg("verification failed during batched zk execution")
                    .with_source(e)
            })?;
            hash_workspace.try_recv().map_err(|e| {
                Error::internal()
                    .with_msg("verification failed during hash commitment finalization")
                    .with_source(e)
            })?;
            for commitment in hash_workspace.verifier_outputs() {
                transcript_commitments.push(TranscriptCommitment::Hash(commitment));
            }
            measurement_marker(&format!("hash-batch-{batch_index}-complete"));
        }
    } else {
        let mut hash_commitments = None;
        if let Some(commit_config) = request.transcript_commit()
            && commit_config.has_hash()
        {
            hash_commitments = Some(
                verify_hash(vm, &transcript_refs, commit_config.iter_hash().cloned()).map_err(
                    |e| {
                        Error::internal()
                            .with_msg("verification failed during hash commitment setup")
                            .with_source(e)
                    },
                )?,
            );
        }
        measurement_marker("hash-commitment-setup-complete");

        measurement_marker("zk-execution-start");
        vm.execute_all(ctx).await.map_err(|e| {
            Error::internal()
                .with_msg("verification failed during zk execution")
                .with_source(e)
        })?;
        measurement_marker("zk-execution-complete");

        if let Some(hash_commitments) = hash_commitments {
            for commitment in hash_commitments.try_recv().map_err(|e| {
                Error::internal()
                    .with_msg("verification failed during hash commitment finalization")
                    .with_source(e)
            })? {
                transcript_commitments.push(TranscriptCommitment::Hash(commitment));
            }
        }
    }

    sent_proof.verify().map_err(|e| {
        Error::internal()
            .with_msg("verification failed: sent plaintext proof invalid")
            .with_source(e)
    })?;
    measurement_marker("sent-proof-verified");
    recv_proof.verify().map_err(|e| {
        Error::internal()
            .with_msg("verification failed: received plaintext proof invalid")
            .with_source(e)
    })?;
    measurement_marker("received-proof-verified");

    Ok(VerifierOutput {
        server_name,
        transcript: request.reveal().is_some().then_some(transcript),
        transcript_commitments,
    })
}

fn measurement_marker(phase: &str) {
    if std::env::var_os("FUSOU_MPC_MEMORY_MEASUREMENT").is_some()
        && let Ok(now) = SystemTime::now().duration_since(UNIX_EPOCH)
    {
        eprintln!("MPC_PHASE,{},notary,{phase}", now.as_nanos());
    }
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

fn collect_ciphertext<'a>(records: impl IntoIterator<Item = &'a Record>) -> Vec<u8> {
    let mut ciphertext = Vec::new();
    records
        .into_iter()
        .filter(|record| record.typ == ContentType::ApplicationData)
        .for_each(|record| {
            ciphertext.extend_from_slice(&record.ciphertext);
        });
    ciphertext
}
