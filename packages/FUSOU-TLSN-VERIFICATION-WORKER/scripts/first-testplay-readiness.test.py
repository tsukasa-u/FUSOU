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
    <button onclick="requestReadiness()">Read current readiness</button>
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
    </div>
    <script>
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
            def read(pid):
                output = subprocess.check_output([sys.executable, str(observer), str(pid)], timeout=12)
                return json.loads(output)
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
