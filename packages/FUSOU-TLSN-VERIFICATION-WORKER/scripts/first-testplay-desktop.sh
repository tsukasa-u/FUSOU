#!/usr/bin/env bash
set -euo pipefail

check_host_isolation() {
  local failure
  if failure="$(LC_ALL=C /usr/bin/unshare --map-root-user --mount --net -- /usr/bin/true 2>&1)"; then
    return 0
  fi
  if [[ $failure == *uid_map* || $failure == *gid_map* || $failure == *'Operation not permitted'* ]]; then
    printf '%s\n' \
      'tlsn:testplay:desktop: this terminal cannot create the required Linux namespaces.' \
      'Use a desktop terminal whose existing security profile permits user namespaces.' \
      'On Ubuntu with the standard VS Code AppArmor profile, try its integrated terminal.' >&2
  else
    printf 'tlsn:testplay:desktop: Linux namespace check failed: %s\n' "$failure" >&2
  fi
  return 1
}

if [[ $# -eq 1 && $1 == --check-host ]]; then
  check_host_isolation
  printf 'TESTPLAY_HOST_ISOLATION_AVAILABLE\n'
  exit 0
fi
if [[ $# -gt 1 || ${1-} == -* ]]; then
  printf 'Usage: pnpm tlsn:testplay:desktop [LAUNCH_CONFIG_JSON | --check-host]\n' >&2
  exit 2
fi
if [[ ! -t 0 || ! -t 1 || -z ${DISPLAY:-} ]]; then
  printf 'tlsn:testplay:desktop requires an interactive Linux desktop terminal with DISPLAY.\n' >&2
  exit 1
fi
check_host_isolation
for dependency in Xephyr xauth mcookie xdpyinfo /usr/bin/dbus-run-session dotenvx; do
  if ! command -v "$dependency" >/dev/null; then
    printf 'tlsn:testplay:desktop is missing %s.\n' "$dependency" >&2
    exit 1
  fi
done

launch_config="$(node --experimental-strip-types --input-type=module -e '
  import { resolveTestplayLaunchConfig } from "./packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-launch.mjs";
  console.log(resolveTestplayLaunchConfig(process.argv[1], process.env.FUSOU_TESTPLAY_LAUNCH_CONFIG));
' -- "${1-}")"
env_file="$(dirname -- "$launch_config")/.env"
if [[ ! -f $launch_config || ! -r $launch_config || ! -f $env_file || ! -r $env_file ]]; then
  printf 'tlsn:testplay:desktop requires a readable launch configuration and its adjacent .env.\n' >&2
  exit 1
fi

umask 077
gui_directory="$(mktemp -d /tmp/fusou-testplay-gui.XXXXXX)"
xephyr_pid=
cleanup() {
  if [[ -n $xephyr_pid ]]; then
    kill "$xephyr_pid" 2>/dev/null || true
    wait "$xephyr_pid" 2>/dev/null || true
  fi
  rm -rf -- "$gui_directory"
}
trap cleanup EXIT

display=
for number in {101..119}; do
  if [[ ! -e /tmp/.X${number}-lock && ! -e /tmp/.X11-unix/X${number} ]]; then
    display=":$number"
    break
  fi
done
if [[ -z $display ]]; then
  printf 'tlsn:testplay:desktop could not find a free X display for Xephyr.\n' >&2
  exit 1
fi

authority="$gui_directory/Xauthority"
mkdir "$gui_directory/runtime"
touch "$authority"
cookie="$(mcookie)"
printf 'add %s . %s\n' "$display" "$cookie" | xauth -q -f "$authority"
unset cookie
Xephyr "$display" -screen 1200x800 -nolisten tcp -noreset -auth "$authority" \
  >"$gui_directory/xephyr.log" 2>&1 &
xephyr_pid=$!

for ((attempt = 0; attempt < 80; attempt++)); do
  if ! kill -0 "$xephyr_pid" 2>/dev/null; then
    break
  fi
  if DISPLAY="$display" XAUTHORITY="$authority" xdpyinfo >/dev/null 2>&1; then
    env -u WAYLAND_DISPLAY -u DBUS_SESSION_BUS_ADDRESS -u SESSION_MANAGER \
      DISPLAY="$display" XAUTHORITY="$authority" XDG_RUNTIME_DIR="$gui_directory/runtime" \
      XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=GNOME GDK_BACKEND=x11 \
      /usr/bin/dbus-run-session -- dotenvx run --strict -f "$env_file" -- \
      corepack pnpm tlsn:testplay "$launch_config"
    exit
  fi
  sleep 0.1
done

printf 'tlsn:testplay:desktop could not start the private Xephyr display.\n' >&2
exit 1
