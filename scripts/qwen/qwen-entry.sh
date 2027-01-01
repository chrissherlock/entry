#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SELF_SCRIPT="$SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")"
default_repo() {
  local base="${SCRIPT_DIR##*/}"
  local parent="${SCRIPT_DIR%/*}"
  if [[ "$base" == "qwen" && "${parent##*/}" == "scripts" ]]; then
    (cd "$SCRIPT_DIR/../.." && pwd)
  else
    printf '%s\n' "$HOME/repos/entry"
  fi
}

SESSION="${QWEN_ENTRY_SESSION:-qwen-entry}"
REPO="${QWEN_ENTRY_REPO:-$(default_repo)}"
EVENTS="${QWEN_ENTRY_EVENTS:-$HOME/.cache/qwen-entry/events.jsonl}"
INPUT="${QWEN_ENTRY_INPUT:-$HOME/.cache/qwen-entry/input.jsonl}"
TOOL_FILTER="${QWEN_ENTRY_TOOL_FILTER:-$SCRIPT_DIR/qwen-entry-tools.jq}"
TOOL_FOLLOWER="${QWEN_ENTRY_TOOL_FOLLOWER:-$SCRIPT_DIR/qwen-entry-follow.js}"
UI_SCRIPT="${QWEN_ENTRY_UI:-$SCRIPT_DIR/qwen-entry-ui.js}"
BANNER_SCRIPT="${QWEN_ENTRY_BANNER:-$SCRIPT_DIR/qwen-entry-banner.js}"
COMMAND_MENU="${QWEN_ENTRY_COMMAND_MENU:-$SCRIPT_DIR/qwen-entry-commands.js}"
THEMES_SCRIPT="${QWEN_ENTRY_THEMES:-$SCRIPT_DIR/qwen-entry-themes.js}"
TOOL_COLORS="${QWEN_ENTRY_TOOL_COLORS:-$SCRIPT_DIR/qwen-entry-tool-colors.js}"
BANNER_HEIGHT="${QWEN_ENTRY_BANNER_HEIGHT:-6}"
MIN_NODE_VERSION="22.16.0"
MIN_JQ_VERSION="1.6"
MIN_QWEN_VERSION="0.36.0"

version_ge() {
  awk -v have="$1" -v need="$2" 'BEGIN {
    n = split(have, h, ".")
    m = split(need, r, ".")
    max = n > m ? n : m
    for (i = 1; i <= max; i++) {
      hv = i <= n ? h[i] + 0 : 0
      rv = i <= m ? r[i] + 0 : 0
      if (hv > rv) exit 0
      if (hv < rv) exit 1
    }
    exit 0
  }'
}

extract_version() {
  printf '%s\n' "$1" | grep -oE '[0-9]+(\.[0-9]+)+' | head -n 1 || true
}

require_version() {
  local name="$1" min="$2" raw="$3" have
  have="$(extract_version "$raw")"
  if [[ -z "$have" ]]; then
    echo "qwen-entry: unable to determine $name version from: $raw" >&2
    exit 1
  fi
  if ! version_ge "$have" "$min"; then
    echo "qwen-entry: $name $have is too old; version $min or newer is required." >&2
    exit 1
  fi
}

if ! command -v tmux >/dev/null 2>&1; then
  echo "qwen-entry: tmux is required (for example: brew install tmux)." >&2
  exit 1
fi

if ! command -v qwen >/dev/null 2>&1; then
  echo "qwen-entry: qwen-code $MIN_QWEN_VERSION or newer was not found on PATH." >&2
  exit 1
fi
require_version "qwen-code" "$MIN_QWEN_VERSION" "$(qwen --version 2>/dev/null || true)"

if ! command -v node >/dev/null 2>&1; then
  echo "qwen-entry: node $MIN_NODE_VERSION or newer is required for the qwen-entry UI." >&2
  exit 1
fi
require_version "node" "$MIN_NODE_VERSION" "$(node --version 2>/dev/null || true)"

if ! command -v jq >/dev/null 2>&1; then
  echo "qwen-entry: jq $MIN_JQ_VERSION or newer is required for the tool-call panel." >&2
  exit 1
fi
require_version "jq" "$MIN_JQ_VERSION" "$(jq --version 2>/dev/null || true)"

if [[ ! -d "$REPO" ]]; then
  echo "qwen-entry: repository not found: $REPO" >&2
  exit 1
fi

if [[ ! -f "$TOOL_FILTER" ]]; then
  echo "qwen-entry: tool-call filter not found: $TOOL_FILTER" >&2
  exit 1
fi

if [[ ! -f "$UI_SCRIPT" ]]; then
  echo "qwen-entry: UI script not found: $UI_SCRIPT" >&2
  exit 1
fi

if [[ ! -f "$TOOL_FOLLOWER" ]]; then
  echo "qwen-entry: tool-call follower not found: $TOOL_FOLLOWER" >&2
  exit 1
fi

if [[ ! -f "$BANNER_SCRIPT" ]]; then
  echo "qwen-entry: banner script not found: $BANNER_SCRIPT" >&2
  exit 1
fi

if [[ ! -f "$COMMAND_MENU" ]]; then
  echo "qwen-entry: command menu script not found: $COMMAND_MENU" >&2
  exit 1
fi

if [[ ! -f "$THEMES_SCRIPT" ]]; then
  echo "qwen-entry: themes script not found: $THEMES_SCRIPT" >&2
  exit 1
fi

if [[ ! -f "$TOOL_COLORS" ]]; then
  echo "qwen-entry: tool color filter not found: $TOOL_COLORS" >&2
  exit 1
fi

mkdir -p "$(dirname "$EVENTS")" "$(dirname "$INPUT")"

QWEN_CMD="qwen --json-file \"$EVENTS\" --input-file \"$INPUT\" --exclude-tools ask_user_question; tmux kill-session -t \"=$SESSION\" 2>/dev/null || true"
TOOL_CMD="node \"$TOOL_FOLLOWER\" \"$EVENTS\" | jq --unbuffered -C -r -R -f \"$TOOL_FILTER\" | node \"$TOOL_COLORS\""
UI_CMD="node \"$UI_SCRIPT\" --events \"$EVENTS\" --input \"$INPUT\" --session \"$SESSION\""
BANNER_CMD="node \"$BANNER_SCRIPT\""

attach_session() {
  if [[ -n "${TMUX:-}" ]]; then
    tmux switch-client -t "$SESSION"
  else
    tmux attach-session -t "$SESSION"
  fi
}

window_index() {
  tmux list-windows -t "=$SESSION" -F $'#{window_index}\t#{window_name}' 2>/dev/null \
    | awk -F '\t' -v name="$1" '$2 == name { print $1; exit }'
}

# Matches Qwen Code's default dark theme palette.
apply_theme() {
  local surface="#242428" gray="#A0A0A6" accent="#8B7CF6" border="#3A3A3F" red="#CF6670" index
  local theme_shell
  if theme_shell="$(node "$THEMES_SCRIPT" --shell 2>/dev/null)"; then
    eval "$theme_shell"
  fi
  surface="${THEME_SURFACE:-$surface}"
  gray="${THEME_GRAY:-$gray}"
  accent="${THEME_ACCENT:-$accent}"
  border="${THEME_BORDER:-$border}"
  red="${THEME_RED:-$red}"
  local border_format="#{?#{==:#{pane_index},0},─#{R:─,#{e|-:#{pane_width},6}}#[range=control|6]#[fg=$red][x]#[default]#[norange], #{pane_title} #{?#{==:#{pane_index},1},#[range=control|3]#[fg=$accent][Commands ▼]#[default]#[norange] #[range=control|2]#[fg=$accent][Themes ▼]#[default]#[norange] #[range=control|4],#[range=control|5]}#[fg=$accent][clear]#[default]#[norange] }"
  node "$COMMAND_MENU" --install
  node "$THEMES_SCRIPT" --install --session "$SESSION" --launcher "$SELF_SCRIPT"
  tmux bind-key -T root WheelUpPane if-shell -F '#{==:#{pane_title},Qwen Code}' 'send-keys C-y' 'copy-mode -euH'
  tmux bind-key -T root WheelDownPane if-shell -F '#{==:#{pane_title},Qwen Code}' 'send-keys C-e' 'copy-mode -edH'
  tmux bind-key -T root MouseDown1Control4 send-keys -t '{mouse}' C-l
  tmux bind-key -T root MouseDown1Control5 run-shell -b 'tmux send-keys -t "#{pane_id}" -R && tmux clear-history -t "#{pane_id}"'
  tmux bind-key -T root MouseDown1Control6 run-shell -b 'tmux kill-session -t "#{session_name}"'
  tmux bind-key -T root MouseDrag1Border resize-pane -M
  tmux set-option -t "$SESSION" mouse on
  tmux set-option -t "$SESSION" status-left-length 24
  tmux set-option -t "$SESSION" status-style "bg=$surface,fg=$gray"
  tmux set-option -t "$SESSION" status-left-style "bg=$surface,fg=$accent,bold"
  tmux set-option -t "$SESSION" status-right-style "bg=$surface,fg=$gray"
  tmux set-option -t "$SESSION" window-status-style "fg=$gray"
  tmux set-option -t "$SESSION" window-status-current-style "fg=$accent,bold"
  for index in $(tmux list-windows -t "=$SESSION" -F '#{window_index}' 2>/dev/null); do
    tmux set-option -w -t "=$SESSION:$index" window-status-format ''
    tmux set-option -w -t "=$SESSION:$index" window-status-current-format ''
    tmux set-option -w -t "=$SESSION:$index" pane-border-format "$border_format"
    tmux set-option -w -t "=$SESSION:$index" pane-border-style "fg=$border"
    tmux set-option -w -t "=$SESSION:$index" pane-active-border-style "fg=$accent"
  done
}

fit_banner() {
  local index="$1" top_pane
  top_pane="$(tmux display-message -p -t "=$SESSION:$index.0" '#{pane_id}' 2>/dev/null)" || return 0
  tmux resize-pane -t "$top_pane" -y "$BANNER_HEIGHT" 2>/dev/null || true
  tmux set-hook -w -t "=$SESSION:$index" window-resized "resize-pane -t $top_pane -y $BANNER_HEIGHT"
}

create_ui_window() {
  local index="$1" height bottom
  tmux new-window -d -t "$SESSION:$index" -n "qwen-entry" -c "$REPO" "$BANNER_CMD"
  height="$(tmux display-message -p -t "=$SESSION:$index" '#{window_height}' 2>/dev/null || echo 24)"
  bottom=$(( height - BANNER_HEIGHT ))
  if [[ "$bottom" -lt 5 ]]; then
    bottom=5
  fi
  tmux split-window -v -l "$bottom" -t "$SESSION:$index.0" -c "$REPO" "$UI_CMD"
  tmux split-window -h -l 35% -t "$SESSION:$index.1" -c "$REPO" "$TOOL_CMD"
  tmux select-pane -t "$SESSION:$index.0" -T ""
  tmux select-pane -t "$SESSION:$index.1" -T "Qwen Code"
  tmux select-pane -t "$SESSION:$index.2" -T "Tool calls"
  tmux set-option -w -t "$SESSION:$index" pane-border-status top
  fit_banner "$index"
  tmux select-pane -t "$SESSION:$index.1"
}

if [[ "${1:-}" == "--apply-theme" ]]; then
  apply_theme
  APPLY_UI_WINDOW="$(window_index "qwen-entry")"
  if [[ -n "$APPLY_UI_WINDOW" ]]; then
    tmux respawn-pane -k -t "=$SESSION:$APPLY_UI_WINDOW.2" -c "$REPO" "$TOOL_CMD" 2>/dev/null || true
  fi
  exit 0
fi

if tmux has-session -t "=$SESSION" 2>/dev/null; then
  UI_WINDOW="$(window_index "qwen-entry")"
  QWEN_WINDOW="$(window_index "Qwen TUI")"

  if [[ -n "$UI_WINDOW" ]]; then
    UI_PANES="$(tmux list-panes -t "=$SESSION:$UI_WINDOW" -F '#{pane_id}' 2>/dev/null | wc -l | tr -d ' ')"
    if [[ "$UI_PANES" -lt 3 && -n "$QWEN_WINDOW" ]]; then
      tmux kill-window -t "=$SESSION:$UI_WINDOW"
      create_ui_window "$UI_WINDOW"
    else
      fit_banner "$UI_WINDOW"
    fi
    tmux select-window -t "=$SESSION:$UI_WINDOW"
    tmux select-pane -t "=$SESSION:$UI_WINDOW.1"
  elif [[ -n "$QWEN_WINDOW" ]]; then
    UI_WINDOW=0
    [[ "$QWEN_WINDOW" == "0" ]] && UI_WINDOW=1
    create_ui_window "$UI_WINDOW"
    tmux select-window -t "=$SESSION:$UI_WINDOW"
  fi

  apply_theme
  attach_session
  exit 0
fi

: > "$EVENTS"
: > "$INPUT"

tmux new-session -d -s "$SESSION" -n "Qwen TUI" -c "$REPO" "$QWEN_CMD"
create_ui_window 1
tmux swap-window -s "$SESSION":0 -t "$SESSION":1
tmux select-window -t "$SESSION":0
tmux select-pane -t "$SESSION":0.1
apply_theme
attach_session
