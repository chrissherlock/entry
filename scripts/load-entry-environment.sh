#!/usr/bin/env bash
# Shared environment-file and local runtime-mode loader for Entry launch paths.
#
# Precedence:
#   1. System-wide deployment config is re-applied by start-entry.sh after this
#      loader and always owns DATA_DIR, HOST, PORT and NODE_ENV.
#   2. Explicit inherited/service-manager environment overrides the env file.
#   3. For non-system-wide installs, .entry-runtime-mode overrides NODE_ENV and
#      the local development/reset flags unless NODE_ENV was explicitly supplied
#      by the service manager.
#   4. ENTRY_ENV_FILE (or <repo>/.env) supplies remaining settings.
#   5. Launcher defaults apply last.
#
# The env file is evaluated in a child Bash process so its assignments can be
# merged without overwriting variables already supplied by the service manager.

entry_load_environment() {
  local repo_dir="$1"
  local env_file="${2:-${ENTRY_ENV_FILE:-$repo_dir/.env}}"
  local inherited_node_env=false
  local mode_file="$repo_dir/.entry-runtime-mode"
  local mode="production"
  local marker="__ENTRY_ENV_LOAD_OK_$$_${RANDOM}__"
  local loaded_marker=false
  local assignment key

  [[ -n "${NODE_ENV:-}" ]] && inherited_node_env=true

  if [[ "$env_file" != /* ]]; then
    env_file="$repo_dir/$env_file"
  fi

  if [[ -L "$env_file" ]]; then
    echo "Error: refusing to load a symbolic-link runtime environment file: $env_file" >&2
    return 1
  fi
  if [[ -e "$env_file" && ! -f "$env_file" ]]; then
    echo "Error: runtime environment path is not a regular file: $env_file" >&2
    return 1
  fi
  if [[ -n "${ENTRY_ENV_FILE:-}" && ! -f "$env_file" ]]; then
    echo "Error: configured runtime environment file does not exist: $env_file" >&2
    return 1
  fi
  if [[ "${ENTRY_SYSTEM_WIDE:-}" == "1" && ( -z "${ENTRY_ENV_FILE:-}" || ! -f "$env_file" ) ]]; then
    echo "Error: configured system-wide runtime environment file is missing or unsafe: $env_file" >&2
    return 1
  fi

  if [[ -f "$env_file" && "${ENTRY_SYSTEM_WIDE:-}" != "1" ]]; then
    local file_owner file_mode directory_owner directory_mode
    local env_directory
    env_directory="$(dirname "$env_file")"
    if [[ "$(uname -s)" == "Darwin" ]]; then
      read -r file_owner file_mode < <(stat -f '%u %Lp' "$env_file")
      read -r directory_owner directory_mode < <(stat -f '%u %Lp' "$env_directory")
    else
      read -r file_owner file_mode < <(stat -c '%u %a' "$env_file")
      read -r directory_owner directory_mode < <(stat -c '%u %a' "$env_directory")
    fi
    if [[ "$file_owner" != "$(id -u)" ]] || (( (8#$file_mode & 077) != 0 )); then
      echo "Error: user runtime environment file must be owned by the service user and private (mode 0600 or stricter): $env_file" >&2
      return 1
    fi
    if [[ "$directory_owner" != "$(id -u)" ]] || (( (8#$directory_mode & 022) != 0 )); then
      echo "Error: parent directory of the user runtime environment file must be service-user-owned and not group/other-writable: $env_directory" >&2
      return 1
    fi
  fi

  if [[ -f "$env_file" ]]; then
    # Read the environment produced by the shell-compatible file as NUL-delimited
    # assignments. Existing parent values are left untouched (service-manager
    # precedence); output from sourced commands is redirected to stderr.
    while IFS= read -r -d '' assignment; do
      if [[ "$assignment" == "$marker" ]]; then
        loaded_marker=true
        continue
      fi
      key="${assignment%%=*}"
      [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
      case "$key" in
        ENTRY_ENV_FILE|ENTRY_SYSTEM_WIDE|ENTRY_CONFIG_*|ENTRY_LOG_*|ENTRY_ERR_LOG|ENTRY_OUT_LOG|ENTRY_ALLOW_DESTRUCTIVE_RESET)
          continue
          ;;
      esac
      if ! printenv "$key" >/dev/null 2>&1; then
        export "$assignment"
      fi
    done < <(
      bash -c 'set -a; source "$1" >&2 || exit $?; while IFS= read -r name; do printf "%s=%s\0" "$name" "${!name}"; done < <(compgen -e); printf "%s\0" "$2"' _ "$env_file" "$marker"
    )
    if [[ "$loaded_marker" != "true" ]]; then
      echo "Error: failed to load runtime environment file: $env_file" >&2
      return 1
    fi
  fi

  # The local mode file is an explicit developer switch. An explicitly
  # supplied service-manager NODE_ENV wins; otherwise the mode file overrides
  # NODE_ENV from .env. System-wide mode is controlled only by deployment JSON.
  if [[ "${ENTRY_SYSTEM_WIDE:-}" != "1" ]]; then
    if [[ -f "$mode_file" ]]; then
      mode="$(tr -d '[:space:]' < "$mode_file")"
      case "$mode" in
        development)
          if [[ "$inherited_node_env" != "true" ]]; then
            export NODE_ENV=development
            export ENTRY_RELEASE_CHANNEL=alpha
            export ENTRY_ALLOW_DESTRUCTIVE_RESET=1
          fi
          ;;
        production)
          if [[ "$inherited_node_env" != "true" ]]; then
            export NODE_ENV=production
            export ENTRY_ALLOW_DESTRUCTIVE_RESET=0
          fi
          ;;
        *)
          echo "Error: invalid .entry-runtime-mode value: $mode (expected development or production)." >&2
          return 1
          ;;
      esac
    elif [[ "$inherited_node_env" != "true" && -z "${NODE_ENV:-}" ]]; then
      export NODE_ENV=production
    fi

    if [[ "${NODE_ENV:-production}" == "production" ]]; then
      export ENTRY_ALLOW_DESTRUCTIVE_RESET=0
    elif [[ -z "${ENTRY_ALLOW_DESTRUCTIVE_RESET+x}" ]]; then
      export ENTRY_ALLOW_DESTRUCTIVE_RESET=0
    fi
    export ENTRY_RELEASE_CHANNEL="${ENTRY_RELEASE_CHANNEL:-alpha}"
  fi

  export NODE_ENV="${NODE_ENV:-production}"
  export HOST="${HOST:-127.0.0.1}"
  export PORT="${PORT:-3000}"
  return 0
}
