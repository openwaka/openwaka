// Runs the real container commands on this machine, one directory per container. WAKA_SCRIPT_DOCKER=1 uses real containers.
export const FAKE_DOCKER = `#!/bin/bash
echo "$@" >> "$WAKA_FAKE_DOCKER/log"
action=$1; shift
case $action in
run) mktemp -d "$WAKA_FAKE_DOCKER/box.XXXXXX" ;;
rm) pkill -f "$2/" ; rm -rf "$2" ;;
exec)
  vars=()
  while true; do case $1 in -i) shift ;; --env) vars+=("$2"); shift 2 ;; *) break ;; esac; done
  box=$1; shift
  if [[ -n "$WAKA_TEST_COMMAND_OUTPUT" && "$1" == "/bin/bash" ]]; then
    cat "$WAKA_TEST_COMMAND_OUTPUT"
    printf '中' >&2
    exit 0
  fi
  args=()
  for arg in "$@"; do args+=("\${arg//\\/tmp\\/event-script/$box/event-script}"); done
  exec env -i "PATH=$PATH" "\${vars[@]//\\/tmp\\/event-script/$box/event-script}" "\${args[@]}" ;;
esac
`;
