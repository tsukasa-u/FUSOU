use std::fs;
use std::io;
use std::net::{Ipv4Addr, Shutdown, SocketAddrV4, TcpListener, TcpStream};
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use std::thread;

const ROUTES: [(u8, &str); 4] = [
    (2, "verify.sock"),
    (3, "config.sock"),
    (4, "auth.sock"),
    (5, "web.sock"),
];
const MAX_CONNECTIONS_PER_SERVICE: usize = 64;

fn require_private_directory(path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !path.is_absolute()
        || !metadata.is_dir()
        || metadata.uid() != fs::metadata("/proc/self")?.uid()
        || metadata.permissions().mode() & 0o077 != 0
        || fs::canonicalize(path)? != path
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "expected a private, absolute relay socket directory",
        ));
    }
    Ok(())
}

fn private_socket(directory: &Path, name: &str) -> io::Result<PathBuf> {
    let path = directory.join(name);
    let socket = fs::symlink_metadata(&path)?;
    if !socket.file_type().is_socket()
        || socket.permissions().mode() & 0o077 != 0
        || socket.uid() != fs::symlink_metadata(directory)?.uid()
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "expected a private dedicated service socket",
        ));
    }
    Ok(path)
}

fn duplex(tcp: TcpStream, unix: UnixStream) -> io::Result<()> {
    let (mut tcp_reader, mut unix_writer) = (tcp.try_clone()?, unix.try_clone()?);
    let (mut unix_reader, mut tcp_writer) = (unix, tcp);
    thread::scope(|scope| {
        scope.spawn(move || {
            let ok = io::copy(&mut tcp_reader, &mut unix_writer).is_ok();
            let _ = unix_writer.shutdown(if ok { Shutdown::Write } else { Shutdown::Both });
            if !ok {
                let _ = tcp_reader.shutdown(Shutdown::Both);
            }
        });
        let ok = io::copy(&mut unix_reader, &mut tcp_writer).is_ok();
        let _ = tcp_writer.shutdown(if ok { Shutdown::Write } else { Shutdown::Both });
        if !ok {
            let _ = unix_reader.shutdown(Shutdown::Both);
        }
    });
    Ok(())
}

struct ConnectionSlot(Arc<AtomicUsize>);

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

fn serve(listener: TcpListener, directory: PathBuf, name: &'static str) -> io::Result<()> {
    let active = Arc::new(AtomicUsize::new(0));
    for client in listener.incoming() {
        let client = client?;
        if active
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
                (count < MAX_CONNECTIONS_PER_SERVICE).then_some(count + 1)
            })
            .is_err()
        {
            continue;
        }
        let slot = ConnectionSlot(active.clone());
        let directory = directory.clone();
        thread::Builder::new().spawn(move || {
            let _slot = slot;
            if let Ok(server) = private_socket(&directory, name).and_then(UnixStream::connect) {
                let _ = duplex(client, server);
            }
        })?;
    }
    Ok(())
}

fn run() -> io::Result<()> {
    let directory = std::env::var_os("FUSOU_TESTPLAY_EGRESS_SOCKET_DIRECTORY")
        .map(PathBuf::from)
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "missing relay socket directory",
            )
        })?;
    require_private_directory(&directory)?;

    let mut listeners = Vec::new();
    for (octet, name) in ROUTES {
        private_socket(&directory, name)?;
        let address = SocketAddrV4::new(Ipv4Addr::new(127, 0, 0, octet), 443);
        listeners.push((TcpListener::bind(address)?, name));
    }
    thread::scope(|scope| {
        for (listener, name) in listeners {
            let directory = directory.clone();
            scope.spawn(move || {
                if let Err(error) = serve(listener, directory, name) {
                    eprintln!("dedicated service relay: {error}");
                    std::process::exit(1);
                }
            });
        }
    });
    Ok(())
}

fn main() -> io::Result<()> {
    run()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::time::Duration;

    #[test]
    fn preserves_bytes_and_half_close_in_both_directions() -> io::Result<()> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let mut client = TcpStream::connect(listener.local_addr()?)?;
        let (tcp, _) = listener.accept()?;
        let (unix, mut service) = UnixStream::pair()?;
        client.set_read_timeout(Some(Duration::from_secs(3)))?;
        service.set_read_timeout(Some(Duration::from_secs(3)))?;
        let relay = thread::spawn(move || duplex(tcp, unix));

        client.write_all(b"client request")?;
        client.shutdown(Shutdown::Write)?;
        let mut request = Vec::new();
        service.read_to_end(&mut request)?;
        assert_eq!(request, b"client request");

        service.write_all(b"service response")?;
        service.shutdown(Shutdown::Write)?;
        let mut response = Vec::new();
        client.read_to_end(&mut response)?;
        assert_eq!(response, b"service response");
        relay.join().expect("relay thread terminated")?;
        Ok(())
    }
}
