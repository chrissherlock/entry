#!/usr/bin/env bash
# Compatibility entry point used by `npm start`.
# All runtime configuration and validation lives in start-entry.sh so npm,
# entry-ctl standalone mode and service-manager launches share one contract.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$SCRIPT_DIR/start-entry.sh" start "$@"
