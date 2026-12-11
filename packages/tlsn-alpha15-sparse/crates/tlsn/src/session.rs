use std::{
    future::Future,
    pin::Pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    task::{Context, Poll, Waker},
};

use futures::{AsyncRead, AsyncWrite};
use mpz_common::{executor::SpawnFn, io::Io, mux::Mux, Executor};
use tlsn_core::config::{prover::ProverConfig, verifier::VerifierConfig};
use tlsn_mux::{Connection, Handle};

use crate::{
    prover::{state as prover_state, Prover},
    verifier::{state as verifier_state, Verifier},
    Error, Result,
};

/// A TLSNotary session over a communication channel.
///
/// Wraps an async IO stream and provides multiplexing for the protocol. Use
/// [`new_prover`](Self::new_prover) or [`new_verifier`](Self::new_verifier) to
/// create protocol participants.
///
/// The session must be polled continuously (either directly or via
/// [`split`](Self::split)) to drive the underlying connection. After the
/// session closes, the underlying IO can be reclaimed with
/// [`try_take`](Self::try_take).
///
/// **Important**: The order in which provers and verifiers are created must
/// match on both sides. For example, if the prover side calls `new_prover`
/// then `new_verifier`, the verifier side must call `new_verifier` then
/// `new_prover`.
#[must_use = "session must be polled continuously to make progress, including during closing."]
pub struct Session<Io> {
    conn: Option<Connection<Io>>,
    executor: Executor,
    handle: Handle,
}

impl<Io> Session<Io>
where
    Io: AsyncRead + AsyncWrite + Unpin,
{
    /// Creates a new session.
    pub fn new(io: Io) -> Self {
        Self::with_worker_spawn(io, None)
    }

    /// Creates a session with explicit mux receive limits.
    ///
    /// This is available only in the FUSOU large-mux build so local studies
    /// can measure flow-control memory without changing the default profile.
    #[cfg(feature = "fusou-large-mux")]
    pub fn new_with_mux_limits(
        io: Io,
        max_connection_receive_window: usize,
        max_num_streams: usize,
    ) -> Self {
        Self::with_worker_spawn_and_mux_limits(
            io,
            None,
            Some((max_connection_receive_window, max_num_streams)),
        )
    }

    /// Creates a session with caller-owned worker scheduling.
    ///
    /// The callback must schedule each entry-point independently; running one
    /// inline blocks construction. Dropping the session handle requests worker
    /// shutdown, but the caller must separately observe entry-point completion.
    pub fn new_with_worker_spawn<F>(io: Io, spawn: F) -> Self
    where
        F: Fn(Box<dyn FnOnce() + Send + 'static>) -> std::io::Result<()> + Send + Sync + 'static,
    {
        Self::with_worker_spawn(io, Some(Box::new(spawn)))
    }

    fn with_worker_spawn(io: Io, spawn: Option<SpawnFn>) -> Self {
        Self::with_worker_spawn_and_mux_limits(io, spawn, None)
    }

    fn with_worker_spawn_and_mux_limits(
        io: Io,
        spawn: Option<SpawnFn>,
        mux_limits: Option<(usize, usize)>,
    ) -> Self {
        let mut mux_config = tlsn_mux::Config::default();

        #[cfg(feature = "fusou-large-mux")]
        {
            let (receive_window, max_num_streams) =
                mux_limits.unwrap_or((2560 * 1024 * 1024, 10240));
            if max_num_streams <= 512 {
                mux_config.set_max_num_streams(max_num_streams);
                mux_config.set_max_connection_receive_window(Some(receive_window));
            } else {
                mux_config.set_max_connection_receive_window(Some(receive_window));
                mux_config.set_max_num_streams(max_num_streams);
            }
        }
        #[cfg(not(feature = "fusou-large-mux"))]
        {
            debug_assert!(mux_limits.is_none());
        }
        mux_config.set_keep_alive(true);
        mux_config.set_close_sync(true);

        let conn = tlsn_mux::Connection::new(io, mux_config);
        let handle = conn.handle().expect("handle should be available");
        let executor = build_executor(
            MuxHandle {
                handle: handle.clone(),
            },
            spawn,
        );

        Self {
            conn: Some(conn),
            executor,
            handle,
        }
    }

    /// Creates a new prover.
    pub fn new_prover(
        &mut self,
        config: ProverConfig,
    ) -> Result<Prover<prover_state::Initialized>> {
        let ctx = self.executor.new_context().map_err(|e| {
            Error::internal()
                .with_msg("failed to create new prover")
                .with_source(e)
        })?;

        Ok(Prover::new(ctx, self.handle.clone(), config))
    }

    /// Creates a new verifier.
    pub fn new_verifier(
        &mut self,
        config: VerifierConfig,
    ) -> Result<Verifier<verifier_state::Initialized>> {
        let ctx = self.executor.new_context().map_err(|e| {
            Error::internal()
                .with_msg("failed to create new verifier")
                .with_source(e)
        })?;

        Ok(Verifier::new(ctx, self.handle.clone(), config))
    }

    /// Returns `true` if the session is closed.
    pub fn is_closed(&self) -> bool {
        self.conn
            .as_ref()
            .map(|mux| mux.is_complete())
            .unwrap_or_default()
    }

    /// Closes the session.
    ///
    /// This will cause the session to begin closing. Session must continue to
    /// be polled until completion.
    pub fn close(&mut self) {
        if let Some(conn) = self.conn.as_mut() {
            conn.close()
        }
    }

    /// Attempts to take the IO, returning an error if it is not available.
    pub fn try_take(&mut self) -> Result<Io> {
        let conn = self.conn.take().ok_or_else(|| {
            Error::io().with_msg("failed to take the session io, it was already taken")
        })?;

        match conn.try_into_io() {
            Err(conn) => {
                self.conn = Some(conn);
                Err(Error::io()
                    .with_msg("failed to take the session io, session was not completed yet"))
            }
            Ok(conn) => Ok(conn),
        }
    }

    /// Polls the session.
    pub fn poll(&mut self, cx: &mut Context<'_>) -> Poll<Result<()>> {
        self.conn
            .as_mut()
            .ok_or_else(|| {
                Error::io()
                    .with_msg("failed to poll the session connection because it has been taken")
            })?
            .poll(cx)
            .map_err(|e| {
                Error::io()
                    .with_msg("error occurred while polling the session connection")
                    .with_source(e)
            })
    }

    /// Splits the session into a driver and handle.
    ///
    /// The driver must be polled to make progress. The handle is used
    /// for creating provers/verifiers and closing the session.
    pub fn split(self) -> (SessionDriver<Io>, SessionHandle) {
        let should_close = Arc::new(AtomicBool::new(false));
        let waker = Arc::new(Mutex::new(None::<Waker>));

        (
            SessionDriver {
                conn: self.conn,
                should_close: should_close.clone(),
                waker: waker.clone(),
            },
            SessionHandle {
                executor: self.executor,
                should_close,
                waker,
                handle: self.handle,
            },
        )
    }
}

impl<Io> Future for Session<Io>
where
    Io: AsyncRead + AsyncWrite + Unpin,
{
    type Output = Result<()>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        Session::poll(&mut (*self), cx)
    }
}

/// The polling half of a split session.
///
/// Must be polled continuously to drive the session. Returns the underlying
/// IO when the session closes.
#[must_use = "driver must be polled to make progress"]
pub struct SessionDriver<Io> {
    conn: Option<Connection<Io>>,
    should_close: Arc<AtomicBool>,
    waker: Arc<Mutex<Option<Waker>>>,
}

impl<Io> SessionDriver<Io>
where
    Io: AsyncRead + AsyncWrite + Unpin,
{
    /// Polls the driver.
    pub fn poll(&mut self, cx: &mut Context<'_>) -> Poll<Result<Io>> {
        // Store the waker so the handle can wake us when close() is called.
        {
            let mut waker_guard = self.waker.lock().unwrap();
            *waker_guard = Some(cx.waker().clone());
        }

        let conn = self
            .conn
            .as_mut()
            .ok_or_else(|| Error::io().with_msg("session driver already completed"))?;

        if self.should_close.load(Ordering::Acquire) {
            conn.close();
        }

        match conn.poll(cx) {
            Poll::Ready(Ok(())) => {}
            Poll::Ready(Err(e)) => {
                return Poll::Ready(Err(Error::io()
                    .with_msg("error polling session connection")
                    .with_source(e)));
            }
            Poll::Pending => return Poll::Pending,
        }

        let conn = self.conn.take().unwrap();
        Poll::Ready(
            conn.try_into_io()
                .map_err(|_| Error::io().with_msg("failed to take session io")),
        )
    }
}

impl<Io> Future for SessionDriver<Io>
where
    Io: AsyncRead + AsyncWrite + Unpin,
{
    type Output = Result<Io>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        SessionDriver::poll(&mut *self, cx)
    }
}

/// The control half of a split session.
///
/// Used to create provers/verifiers and control the session lifecycle.
pub struct SessionHandle {
    executor: Executor,
    should_close: Arc<AtomicBool>,
    waker: Arc<Mutex<Option<Waker>>>,
    handle: Handle,
}

impl SessionHandle {
    /// Creates a new prover.
    pub fn new_prover(
        &mut self,
        config: ProverConfig,
    ) -> Result<Prover<prover_state::Initialized>> {
        let ctx = self.executor.new_context().map_err(|e| {
            Error::internal()
                .with_msg("failed to create new prover")
                .with_source(e)
        })?;

        Ok(Prover::new(ctx, self.handle.clone(), config))
    }

    /// Creates a new verifier.
    pub fn new_verifier(
        &mut self,
        config: VerifierConfig,
    ) -> Result<Verifier<verifier_state::Initialized>> {
        let ctx = self.executor.new_context().map_err(|e| {
            Error::internal()
                .with_msg("failed to create new verifier")
                .with_source(e)
        })?;

        Ok(Verifier::new(ctx, self.handle.clone(), config))
    }

    /// Signals the session to close.
    ///
    /// The driver must continue to be polled until it completes.
    pub fn close(&self) {
        self.should_close.store(true, Ordering::Release);
        if let Some(waker) = self.waker.lock().unwrap().take() {
            waker.wake();
        }
    }
}

/// Multiplexer controller providing streams.
struct MuxHandle {
    handle: Handle,
}

impl std::fmt::Debug for MuxHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MuxHandle").finish_non_exhaustive()
    }
}

impl Mux for MuxHandle {
    fn open(&self, id: &[u8]) -> Result<Io, std::io::Error> {
        let stream = self.handle.new_stream(id).map_err(std::io::Error::other)?;
        let io = Io::from_io(stream);

        Ok(io)
    }
}

/// Builds a work-stealing executor with the given muxer.
fn build_executor(mux: MuxHandle, spawn: Option<SpawnFn>) -> Executor {
    #[cfg(all(feature = "web", target_arch = "wasm32"))]
    let cores = web_spawn::available_parallelism().map(|n| n.get());

    #[cfg(not(all(feature = "web", target_arch = "wasm32")))]
    let cores = std::thread::available_parallelism().map(|n| n.get());

    let builder = Executor::builder().num_threads(cores.unwrap_or(8));

    #[cfg(all(feature = "web", target_arch = "wasm32"))]
    let builder = builder.spawn(|f| {
        let _ = web_spawn::spawn(f);
        Ok(())
    });

    match spawn {
        Some(spawn) => builder.spawn(spawn).build(mux),
        None => builder.build(mux),
    }
}
