#!/usr/bin/env bash
# Switch the local checkout between explicit development and non-development modes.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
MODE_FILE="$REPO_DIR/.entry-runtime-mode"
MODE="${1:-}"
case "$MODE" in
  development|dev) MODE=development ;;
  production|prod|non-development) MODE=production ;;
  status)
    CURRENT=production
    [[ -f "$MODE_FILE" ]] && CURRENT="$(tr -d '[:space:]' < "$MODE_FILE")"
    case "$CURRENT" in
      development|production) ;;
      *) echo "Invalid runtime mode in $MODE_FILE: $CURRENT" >&2; exit 1 ;;
    esac
    echo "Entry runtime mode: $CURRENT"
    if [[ "$CURRENT" == development ]]; then
      echo "NODE_ENV=development"
      echo "ENTRY_RELEASE_CHANNEL=alpha"
      echo "ENTRY_ALLOW_DESTRUCTIVE_RESET=1"
    else
      echo "NODE_ENV=production"
      echo "ENTRY_ALLOW_DESTRUCTIVE_RESET=0"
    fi
    exit 0
    ;;
  *)
    echo "Usage: npm run mode:dev | npm run mode:production | npm run mode:status" >&2
    exit 2
    ;;
esac

# Stop the managed service before changing its execution environment.
bash "$SCRIPT_DIR/entry-ctl.sh" stop
printf '%s\n' "$MODE" > "$MODE_FILE"
chmod 600 "$MODE_FILE"

if [[ "$(uname -s)" == Darwin ]] && command -v launchctl >/dev/null 2>&1; then
  if [[ "$MODE" == development ]]; then
    launchctl setenv NODE_ENV development
    launchctl setenv ENTRY_RELEASE_CHANNEL alpha
    launchctl setenv ENTRY_ALLOW_DESTRUCTIVE_RESET 1
  else
    launchctl setenv NODE_ENV production
    launchctl setenv ENTRY_ALLOW_DESTRUCTIVE_RESET 0
    launchctl setenv ENTRY_RELEASE_CHANNEL "${ENTRY_RELEASE_CHANNEL:-alpha}"
  fi
fi

echo "Entry runtime mode set to: $MODE"
if [[ "$MODE" == development ]]; then
  echo "Alpha development mode is enabled. Destructive reset is permitted only with the separate reset command and --include-prod."
else
  echo "Non-development mode is enabled. Destructive reset is disabled."
fi
echo "Start Entry with: npm run app:start"
