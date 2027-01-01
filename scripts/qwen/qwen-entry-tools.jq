def esc($c): "\u001b[" + $c + "m";
def accent: "1;38;2;139;124;246";
def green: "38;2;95;168;112";
def red: "38;2;207;102;112";
def dim: "38;2;113;113;122";
def clip($lines; $max):
  (if type == "string" then . else tojson end)
  | split("\n") | .[0:$lines] | join("\n")
  | if length > $max then .[0:$max] + "…" else . end;
def difflines($prefix; $color; $text; $limit):
  ($text // "" | split("\n")) as $lines
  | ($lines[0:$limit] | .[] | esc($color) + $prefix + " " + .[0:160] + esc("0")),
    (if ($lines | length) > $limit
     then esc(dim) + "  … " + ((($lines | length) - $limit) | tostring) + " more lines" + esc("0")
     else empty end);

(try fromjson catch null) as $ev
| if ($ev | type) != "object" then empty else $ev end
| if .type == "assistant" then
    .message.content[]?
    | select(.type == "tool_use")
    | if .name == "edit" and (.input | type == "object") and (.input.old_string != null) then
        "\n" + esc(accent) + "▶ edit" + esc("0") + "  " + (.input.file_path // "") + "\n"
        + (
            [
              difflines("- "; red; .input.old_string; 10),
              difflines("+ "; green; .input.new_string; 10)
            ] | flatten | join("\n")
          )
      else
        "\n" + esc(accent) + "▶ " + .name + esc("0") + "  " + (
            .input
            | if type == "object" then
                to_entries
                | map(.key + "=" + (.value | if type == "string" then clip(3; 200) else tojson end))
                | join("  ")
              else tojson end
            | clip(6; 500)
          )
      end
  elif .type == "user" then
    .message.content[]?
    | select(.type == "tool_result")
    | "\n" + (if .is_error then esc("1;" + red) + "✖" else esc("1;" + green) + "✓" end) + esc("0") + "  " + (
        .content
        | if type == "array" then
            map(if type == "object" and .type == "text" then .text else tojson end) | join("\n")
          elif type == "string" then .
          else tojson end
        | clip(8; 600)
      )
  else empty end
