"""Read the running APP's TLSN readiness from its private accessibility bus."""

import json
import os
import re
import sys
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib


STAGES = {
    "Proxy listener": "proxy_listener",
    "PAC server": "pac_server",
    "PAC application": "pac_application",
    "Runtime Config / Freshness": "runtime_config_freshness",
    "Worker health": "worker_health",
    "Forwarder initialization": "forwarder_initialization",
    "Candidate evidence saving": "candidate_capture",
    "Session grant": "session_grant",
    "Current capture": "capture",
}
OVERALL = frozenset(
    "not_started disabled pending failed ready candidate_capture_disabled grant_expired "
    "capture_in_progress cleanup_unconfirmed unavailable".split()
)
STAGE_STATUSES = frozenset(
    "not_started pending verified failed skipped ready expired in_use cleanup_in_progress "
    "not_ready in_progress cleanup_unconfirmed unavailable".split()
)
VALUE = re.compile(r"([a-z_]{1,40})(?: \(([a-z][a-z0-9_]{0,63})\))?")


class ReadinessError(Exception):
    pass


def document_nodes(pid):
    desktop = Atspi.get_desktop(0)
    apps = (
        desktop.get_child_at_index(index)
        for index in range(min(desktop.get_child_count(), 32))
    )
    roots = [app for app in apps if app and app.get_process_id() == pid]
    nodes = []
    pending = [(node, False) for node in roots]
    for _ in range(2048):
        if not pending:
            return nodes
        node, in_document = pending.pop()
        if node is None:
            continue
        role = node.get_role()
        in_document |= role == Atspi.Role.DOCUMENT_WEB
        if role in (Atspi.Role.FRAME, Atspi.Role.DOCUMENT_WEB) and not node.get_state_set().contains(Atspi.StateType.SHOWING):
            continue
        if in_document and node.get_state_set().contains(Atspi.StateType.SHOWING):
            nodes.append(node)
        pending.extend(
            (node.get_child_at_index(index), in_document)
            for index in reversed(range(min(node.get_child_count(), 512)))
        )
    raise ReadinessError("accessibility_tree_limit")


def press(nodes, name):
    roles = (Atspi.Role.PUSH_BUTTON, Atspi.Role.PAGE_TAB, Atspi.Role.TOGGLE_BUTTON, Atspi.Role.LINK)
    controls = [node for node in nodes if node.get_role() in roles and node.get_name() == name]
    if len(controls) != 1:
        return False
    action = controls[0].get_action_iface()
    return bool(action and action.get_n_actions() and action.do_action(0))


def option_toggle(nodes, label):
    headings = [index for index, node in enumerate(nodes)
                if node.get_role() == Atspi.Role.HEADING and node.get_name() == label]
    if len(headings) != 1:
        raise ReadinessError("app_launch_options_unavailable")
    toggles = []
    for node in nodes[headings[0] + 1:]:
        if node.get_role() == Atspi.Role.HEADING or node.get_name() == "Start":
            break
        if node.get_role() == Atspi.Role.CHECK_BOX:
            toggles.append(node)
    if len(toggles) != 1 or toggles[0].get_name() not in ("On", "Off"):
        raise ReadinessError("app_launch_options_unavailable")
    return toggles[0]


def checked(node):
    return node.get_state_set().contains(Atspi.StateType.CHECKED)


def enabled(node):
    state = node.get_state_set()
    return state.contains(Atspi.StateType.ENABLED) and state.contains(Atspi.StateType.SENSITIVE)


def auto_listen_selected(nodes, target):
    combos = [node for node in nodes if node.get_role() == Atspi.Role.COMBO_BOX]
    if len(combos) != 1 or combos[0].get_child_count() != 1:
        return False
    menu = combos[0].get_child_at_index(0)
    if menu is None or menu.get_role() != Atspi.Role.MENU or menu.get_child_count() < 1:
        return False
    option = menu.get_child_at_index(0)
    return bool(option and option.get_name() in (target, "Auto Listen") and
                option.get_state_set().contains(Atspi.StateType.SELECTED))


def prepare_app(pid, target):
    initialize(pid)
    deadline = time.monotonic() + 9
    while time.monotonic() < deadline:
        nodes = document_nodes(pid)
        try:
            options = [option_toggle(nodes, label)
                       for label in ("Run Proxy Server", "Open App", "Open KanColle")]
            if all(enabled(option) for option in options):
                break
            time.sleep(0.15)
        except ReadinessError:
            time.sleep(0.15)
    else:
        raise ReadinessError("app_launch_options_not_enabled")
    # Never activate Start until the game-open option has been read back as off.
    for label, expected in (("Open KanColle", False), ("Run Proxy Server", True), ("Open App", True)):
        nodes = document_nodes(pid)
        option = option_toggle(nodes, label)
        if not enabled(option):
            raise ReadinessError("app_launch_options_not_enabled")
        if checked(option) != expected:
            action = option.get_action_iface()
            if not action or not action.get_n_actions() or not action.do_action(0):
                raise ReadinessError("app_launch_option_change_failed")
            time.sleep(0.2)
    nodes = document_nodes(pid)
    if (not all(enabled(option_toggle(nodes, label))
                for label in ("Run Proxy Server", "Open App", "Open KanColle")) or
            checked(option_toggle(nodes, "Open KanColle")) or
            not checked(option_toggle(nodes, "Run Proxy Server")) or
            not checked(option_toggle(nodes, "Open App"))):
        raise ReadinessError("app_launch_options_not_confirmed")
    if not auto_listen_selected(nodes, target):
        raise ReadinessError("app_auto_listen_not_confirmed")
    if not press(nodes, "Start"):
        raise ReadinessError("app_start_unavailable")
    return {"state": "APP_PROXY_START_REQUESTED"}


def matching_lines(nodes):
    prefixes = ("Overall: ", "Confirmed at: ", *(label + ": " for label in STAGES))
    lines = set()
    for node in nodes:
        iface = node.get_text_iface()
        if not iface or not 1 <= iface.get_character_count() <= 160:
            continue
        line = " ".join(Atspi.Text.get_text(iface, 0, iface.get_character_count()).split())
        if line.startswith(prefixes):
            lines.add(line)
    return lines


def parse_report(lines):
    fields = {}
    for label, key in [("Overall", "overall"), *STAGES.items()]:
        prefix = label + ": "
        values = {line[len(prefix):] for line in lines if line.startswith(prefix)}
        if len(values) != 1:
            return None
        value = VALUE.fullmatch(values.pop())
        allowed = OVERALL if key == "overall" else STAGE_STATUSES
        if not value or value[1] not in allowed:
            return None
        fields[key] = {"status": value[1], "code": value[2]}
    if fields["overall"]["status"] == "ready":
        verified = [key for key in STAGES.values() if key not in ("session_grant", "capture")]
        if (any(fields[key]["status"] != "verified" for key in verified)
                or any(fields[key]["status"] != "ready" for key in ("session_grant", "capture"))):
            return None
    return fields


def initialize(pid):
    if not 1 < pid or not os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        raise ReadinessError("private_app_bus_required")
    Atspi.init()
    Atspi.set_timeout(800, 800)


def observe(pid):
    initialize(pid)
    nodes = document_nodes(pid)
    if not nodes:
        raise ReadinessError("app_accessibility_unavailable")
    before = matching_lines(nodes)
    if not press(nodes, "Read current readiness"):
        if not press(nodes, "TLSN readiness") and not press(nodes, "Advanced Settings"):
            raise ReadinessError("tlsn_readiness_view_unavailable")
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            nodes = document_nodes(pid)
            before = matching_lines(nodes)
            if press(nodes, "Read current readiness"):
                break
            time.sleep(0.1)
        else:
            raise ReadinessError("tlsn_readiness_view_unavailable")

    previous_stamp = {line for line in before if line.startswith("Confirmed at: ")}
    deadline = time.monotonic() + 5
    retry_at = time.monotonic() + 1.2
    while time.monotonic() < deadline:
        nodes = document_nodes(pid)
        lines = matching_lines(nodes)
        stamp = {line for line in lines if line.startswith("Confirmed at: ")}
        if len(stamp) == 1 and stamp != previous_stamp:
            report = parse_report(lines)
            if report:
                return {"state": "APP_READINESS_READBACK", "report": report}
        if {"Overall: unavailable (tlsn_capture_readiness_query_failed)"} & lines:
            raise ReadinessError("tlsn_capture_readiness_query_failed")
        if retry_at and time.monotonic() >= retry_at:
            press(nodes, "Read current readiness")
            retry_at = None
        time.sleep(0.1)
    raise ReadinessError("fresh_readiness_report_unavailable")


def main():
    try:
        if len(sys.argv) == 4 and sys.argv[2] == "--prepare":
            result = prepare_app(int(sys.argv[1]), sys.argv[3])
        else:
            result = observe(int(sys.argv[1]))
    except ReadinessError as error:
        result = {"state": "APP_READINESS_UNAVAILABLE", "code": str(error)}
    except (GLib.Error, IndexError, TypeError, ValueError):
        result = {"state": "APP_READINESS_UNAVAILABLE", "code": "accessibility_read_failed"}
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
