"""Loopback-free WebKit regression for the APP readiness text observer."""

import json
from pathlib import Path
import subprocess
import sys
import time


def window():
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gtk, WebKit2

    html = """
    <div id="launch">
      <h2>Run Proxy Server</h2><label><span>On</span><input type="checkbox" id="proxy" checked disabled onchange="toggle(this)"></label>
      <select><option selected>selected.test</option><option>Other</option></select>
      <h2>Open App</h2><label><span>On</span><input type="checkbox" id="app" checked disabled onchange="toggle(this)"></label>
      <h2>Open KanColle</h2><label><span>On</span><input type="checkbox" id="game" checked onchange="toggle(this)"></label>
      <button onclick="start()">Start</button>
    </div>
    <div id="main" hidden><button onclick="requestReadiness()">Read current readiness</button>
    <div id="report" hidden>
      <div>Overall: ready</div>
      <div id="updated"></div>
      <div>Proxy listener: verified</div>
      <div>PAC server: verified</div>
      <div>PAC application: verified</div>
      <div>Runtime Config / Freshness: verified</div>
      <div>Worker health: verified</div>
      <div>Forwarder initialization: verified</div>
      <div>Candidate evidence saving: verified</div>
      <div>Session grant: ready</div>
      <div>Current capture: ready</div>
    </div></div>
    <script>
      setTimeout(() => {
        document.querySelector('#proxy').disabled = false;
        document.querySelector('#app').disabled = false;
      }, 1800);
      function toggle(input) {
        input.previousElementSibling.textContent = input.checked ? "On" : "Off";
      }
      function start() {
        if (document.querySelector('#proxy').disabled || document.querySelector('#app').disabled ||
            document.querySelector('#game').checked ||
            !document.querySelector('#proxy').checked ||
            !document.querySelector('#app').checked ||
            document.querySelector('select').selectedIndex !== 0) return;
        document.querySelector('#launch').hidden = true;
        document.querySelector('#main').hidden = false;
      }
      let revision = 0;
      function requestReadiness() {
        document.querySelector('#updated').textContent = 'Confirmed at: ' + ++revision;
        document.querySelector('#report').hidden = false;
      }
    </script>
    """
    anchor = Gtk.Window()
    anchor.set_default_size(650, 480)
    view = WebKit2.WebView()
    anchor.add(view)
    view.load_html(html, "about:blank")
    anchor.show_all()
    Gtk.main()


def test():
    observer = Path(__file__).with_name("first-testplay-readiness.py")
    with subprocess.Popen([sys.executable, __file__, "--fixture"],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as fixture:
        try:
            def read(pid, *args):
                output = subprocess.check_output([sys.executable, str(observer), str(pid), *args], timeout=15)
                return json.loads(output)
            result = read(fixture.pid, "--prepare", "different.test")
            assert result == {"state": "APP_READINESS_UNAVAILABLE", "code": "app_auto_listen_not_confirmed"}, result
            assert read(fixture.pid, "--prepare", "selected.test") == {"state": "APP_PROXY_START_REQUESTED"}
            for _ in range(20):
                result = read(fixture.pid)
                if result.get("state") == "APP_READINESS_READBACK":
                    break
                time.sleep(0.15)
            else:
                raise AssertionError(result)
            assert result["report"]["overall"] == {"status": "ready", "code": None}
            assert len(result["report"]) == 10
            assert read(fixture.pid) == result
            assert read(1) == {"state": "APP_READINESS_UNAVAILABLE",
                               "code": "private_app_bus_required"}
        finally:
            fixture.terminate()
    print("APP readiness accessibility regression passed")


if __name__ == "__main__":
    if sys.argv[1:] == ["--fixture"]:
        window()
    else:
        test()
