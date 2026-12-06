# Troubleshooting Entry

Use this guide when an action appears to do nothing, a form fails to save, or the server stops responding.

---

## 1. Quick Triage Checklist

1. **Check the browser Network tab first:** Press `Cmd + Option + I` (macOS) or `F12`, open **Network**, retry the action, and look for any red `4xx` or `5xx` request.
2. **Check the server error log:** Inspect the `launchd` error log (`~/Library/Logs/entry.err.log`) for the matching timestamp and stack trace.
3. **Check service health:** Verify the `com.entry.bookkeeping` background service is running and listening on port `3000`.

---

## 2. Finding Logs on macOS (`launchd`)

When `Entry` runs as a background LaunchAgent (`com.entry.bookkeeping`), `stdout` and `stderr` are written to `~/Library/Logs/`:

| Log File | Contents |
| :--- | :--- |
| `~/Library/Logs/entry.err.log` | Uncaught exceptions, SQLite errors, stack traces, and `5xx` structured error logs |
| `~/Library/Logs/entry.out.log` | Server startup messages, listening port, and standard request logs |

### Common Log Commands

```bash
# View the last 80 lines of errors
tail -n 80 ~/Library/Logs/entry.err.log

# Stream errors live while reproducing an issue in the browser
tail -n 20 -f ~/Library/Logs/entry.err.log

# Search for a specific request path or HTTP status
grep -n "500" ~/Library/Logs/entry.err.log
