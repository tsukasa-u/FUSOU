import { chmod, lstat, rm } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const HOST_EGRESS_ROUTES = Object.freeze([
  Object.freeze({ socket: "verify.sock", host: "tlsn-verify.fusou.dev", port: 443 }),
  Object.freeze({ socket: "config.sock", host: "tlsn-config.fusou.dev", port: 443 }),
  Object.freeze({ socket: "auth.sock", host: "yakmlupdjpgsbxfopjja.supabase.co", port: 443 }),
  Object.freeze({ socket: "web.sock", host: "tlsn-web.fusou.dev", port: 443 }),
]);

const SOCKET_NAMES = new Set(HOST_EGRESS_ROUTES.map(({ socket }) => socket));
const DEFAULT_SOCKET_DIRECTORY = join(dirname(fileURLToPath(import.meta.url)), "allowed-egress");

async function assertPrivateDirectory(directory) {
  const info = await lstat(directory).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info?.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() ||
      (info.mode & 0o077) !== 0 || resolve(directory) !== directory) {
    throw new Error("Host egress socket directory must be an owner-only real directory");
  }
}

function connectFixedService({ host, port }) {
  return createConnection({ host, port, allowHalfOpen: true });
}

export async function startHostEgressBroker({
  socketDirectory = DEFAULT_SOCKET_DIRECTORY,
  connectUpstream = connectFixedService,
} = {}) {
  if (!isAbsolute(socketDirectory) || typeof connectUpstream !== "function") {
    throw new Error("Invalid host egress broker configuration");
  }
  await assertPrivateDirectory(socketDirectory);

  const servers = [];
  const connections = new Set();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const socket of connections) socket.destroy();
    const closeErrors = [];
    await Promise.all(servers.map(async ({ server, path }) => {
      if (server.listening) {
        await new Promise((resolveClose, rejectClose) => {
          server.close((error) => error ? rejectClose(error) : resolveClose());
        }).catch((error) => closeErrors.push(error));
      }
      const info = await lstat(path).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (info) {
        if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
          closeErrors.push(new Error("Refusing to remove an unapproved host egress socket path"));
        } else {
          await rm(path);
        }
      }
    }));
    if (closeErrors.length) {
      throw new AggregateError(closeErrors, "Host egress broker cleanup failed");
    }
  };

  try {
    for (const route of HOST_EGRESS_ROUTES) {
      const path = join(socketDirectory, route.socket);
      if (!SOCKET_NAMES.has(route.socket)) {
        throw new Error("Host egress broker route is not approved");
      }
      const server = createServer({ allowHalfOpen: true }, (client) => {
        connections.add(client);
        client.once("close", () => connections.delete(client));
        let upstream;
        try {
          upstream = connectUpstream(route);
        } catch {
          client.destroy();
          return;
        }
        connections.add(upstream);
        upstream.once("close", () => connections.delete(upstream));
        client.once("error", () => upstream.destroy());
        upstream.once("error", () => client.destroy());
        client.pipe(upstream);
        upstream.pipe(client);
      });
      await new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(path, resolveListen);
      });
      servers.push({ server, path });
      await chmod(path, 0o600);
    }
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Host egress broker setup and cleanup failed");
    }
    throw error;
  }

  return { close };
}

export async function runHostEgressBroker(options) {
  const broker = await startHostEgressBroker(options);
  return new Promise((resolveExit, rejectExit) => {
    let stopping = false;
    const stop = (signal) => {
      if (stopping) return;
      stopping = true;
      process.removeListener("SIGINT", onInterrupt);
      process.removeListener("SIGTERM", onTerminate);
      broker.close().then(
        () => resolveExit(signal === "SIGINT" ? 130 : 0),
        rejectExit,
      );
    };
    const onInterrupt = () => stop("SIGINT");
    const onTerminate = () => stop("SIGTERM");
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.exitCode = await runHostEgressBroker();
  } catch (error) {
    console.error(`host egress broker: ${error.message}`);
    process.exitCode = 1;
  }
}
