from contextlib import ExitStack
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time


def wait_for(check, process):
    for _ in range(100):
        if process.poll() is not None:
            raise RuntimeError("egress process exited before readiness")
        if result := check():
            return result
        time.sleep(0.02)
    raise RuntimeError("egress readiness timed out")


def respond(upstream):
    for _ in range(4):
        client, _ = upstream.accept()
        with client, client.makefile("rb") as body:
            client.sendall(b"validated:" + body.read())


def connect(index):
    try:
        return socket.create_connection((f"127.0.0.{index}", 443), 3)
    except ConnectionRefusedError:
        return None


def main():
    fixture = Path(sys.argv[1]).resolve()
    broker_path = Path(sys.argv[2]).resolve()
    socket_dir = fixture / "allowed-egress"
    socket_dir.mkdir(mode=0o700)

    with ExitStack() as stack:
        upstream = stack.enter_context(socket.socket())
        upstream.bind(("127.0.0.1", 0))
        upstream.listen(4)
        upstream.settimeout(5)
        thread = threading.Thread(target=respond, args=(upstream,), daemon=True)
        thread.start()
        script = f"""
            import {{ runHostEgressBroker }} from {json.dumps(broker_path.as_uri())};
            import {{ createConnection }} from "node:net";
            await runHostEgressBroker({{
              socketDirectory: {json.dumps(str(socket_dir))},
              connectUpstream: () => createConnection({{
                host: "127.0.0.1", port: {upstream.getsockname()[1]}, allowHalfOpen: true
              }})
            }});
        """
        broker = subprocess.Popen(["node", "--input-type=module", "-e", script])
        stack.callback(broker.wait, 5)
        stack.callback(broker.terminate)
        names = ("verify.sock", "config.sock", "auth.sock", "web.sock")
        wait_for(lambda: all((socket_dir / name).is_socket() for name in names), broker)
        relay = subprocess.Popen(
            [fixture / "relay-app-net"],
            env={**os.environ, "FUSOU_TESTPLAY_EGRESS_SOCKET_DIRECTORY": str(socket_dir)},
        )
        stack.callback(relay.wait, 5)
        stack.callback(relay.terminate)
        for index in range(2, 6):
            with wait_for(lambda: connect(index), relay) as client:
                payload = f"route-{index}".encode()
                client.sendall(payload)
                client.shutdown(socket.SHUT_WR)
                with client.makefile("rb") as body:
                    assert body.read() == b"validated:" + payload
        thread.join(4)
        assert not thread.is_alive()
        unexpected = connect(6)
        if unexpected:
            unexpected.close()
            raise RuntimeError("unexpected loopback listener in relay namespace")
    print("4/4 fixed service routes and unconfigured loopback rejection verified")


if __name__ == "__main__":
    main()
