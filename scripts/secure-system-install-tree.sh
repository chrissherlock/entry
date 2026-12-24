#!/usr/bin/env bash
# Apply the permission contract only to a fresh system-wide clone.
set -euo pipefail

INSTALL_DIR="${1:?Usage: secure-system-install-tree.sh <install-dir> <service-group>}"
SVC_GROUP="${2:?Usage: secure-system-install-tree.sh <install-dir> <service-group>}"

if [[ -L "$INSTALL_DIR" || ! -d "$INSTALL_DIR" ]]; then
  echo "Error: new system-wide install path is not a real directory: $INSTALL_DIR" >&2
  exit 1
fi

# Root owns the release. The service group can read files and traverse
# directories, but neither it nor other users can write into the tree.
chown -R "root:$SVC_GROUP" "$INSTALL_DIR"
chmod -R u=rwX,g=rX,o= "$INSTALL_DIR"
find "$INSTALL_DIR" -type d -exec chmod g+s {} +
