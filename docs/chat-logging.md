# Chat and voice workout logging

Plain-text logging for Chalkbook. An assistant, a shortcut, or `curl` can turn “bench 3x8 at 135” into sets on today’s session. The sets are written to `fitness.workout_sessions`, the same JSON documents the app already reads, so they show up in the normal workout screen.

`POST /api/log` without a bearer token is unchanged. The installed app still syncs with its session cookie. A request is chat logging only when it sends `Authorization: Bearer <token>`.

No database migration is required. A retry key is stored in the existing `fitness.sync_operations` table. The log receipt and the undo tag live inside the session JSON, which the current validator already allows.

## Environment

Set these on the Railway service `personal-os-web`. Do not commit the token.

| Variable | Required | Purpose |
| --- | --- | --- |
| `CHALKBOOK_LOG_TOKEN` | Yes | Bearer token for `/api/log`, `/api/log/today`, `/api/log/:entryId`, and `/api/mcp`. If it is unset, those routes answer `503` and write nothing. |
| `CHALKBOOK_LOG_TIMEZONE` | No | Time zone used for “today” when the request omits `date`. Default `America/Chicago`. |
| `CHALKBOOK_LOG_OWNER` | No | Account username to write. Leave it unset when the database has one account. Set it when more than one account exists. |

Generate a long random token locally and paste it into Railway. The server compares a SHA-256 of the presented token with a SHA-256 of this value, so the check does not stop early on a mismatched length.

Changing a Railway variable restarts the service. Do that only when you want chat logging to go live.

## What the parser accepts

Weights are pounds unless the text says `kg`. These all log:

- `bench 3x8 at 135`
- `bench press 3 sets of 8 @ 135 lb`
- `50 straight push-ups`
- `pull-ups 4x10`
- `squat 225 x 5, 5, 5`
- Several exercises in one message, separated by commas, `and`, `then`, or new lines

`bench` matches Bench Press. `squat` matches Back Squat. `pushups` and `push-ups` match Push-Up. Names are matched against the program, past sessions, and the exercise list. A name with no reasonable match is created and the response says so. If several exercises fit, or the weight is missing on a lifted exercise, nothing is written and `needsClarification` asks a question.

`ran 3 miles` is not logged. Sessions store weight and reps, not distance or time.

Bodyweight sets are stored as `0` kg, which the set validator accepts.

## HTTP API

All of these require the bearer token. They do not use the app cookie and they do not need the app `Origin` header.

### Log

```bash
curl -sS https://os.kashyab.xyz/api/log \
  -H "Authorization: Bearer $CHALKBOOK_LOG_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"text":"bench 3x8 at 135"}'
```

Optional fields:

- `date`: `YYYY-MM-DD`, or an ISO timestamp converted to `CHALKBOOK_LOG_TIMEZONE`. A date-only value is used as that calendar day.
- `dryRun`: `true` returns the parse and does not write.
- `clientId`: 1–80 letters, numbers, `.`, `_`, `:`, or `-`. A retry with the same id does not add the sets again.

```bash
curl -sS https://os.kashyab.xyz/api/log \
  -H "Authorization: Bearer $CHALKBOOK_LOG_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"text":"bench 3x8 at 135 and squat 225 x 5, 5, 5","dryRun":true}'
```

A successful body looks like:

```json
{
  "date": "2026-12-01",
  "sessionId": "2026-12-01_push",
  "logged": [
    {
      "entryId": "…",
      "exercise": "Bench Press",
      "exerciseId": "bench-press",
      "sessionId": "2026-12-01_push",
      "newExercise": false,
      "sets": [
        { "reps": 8, "weight": 135, "unit": "lb", "weightKg": 61.235, "bodyweight": false }
      ]
    }
  ],
  "needsClarification": null,
  "message": "Logged Bench Press 3x8 at 135 lb. Weights without a unit are in pounds."
}
```

Speak or show `message`. It is also the question when `needsClarification` is set. In that case `logged` is empty and nothing is saved. `message` says when a new exercise was added.

Missing or wrong token: `401`. Token not configured: `503`.

Today’s session is created from the programmed day when none exists, and later logs append to it.

### Today

```bash
curl -sS https://os.kashyab.xyz/api/log/today \
  -H "Authorization: Bearer $CHALKBOOK_LOG_TOKEN"
```

Returns completed sets for the current day in `CHALKBOOK_LOG_TIMEZONE`. Chat entries include `entryId`. Sets logged in the app have `entryId: null`.

### Undo

```bash
curl -sS -X DELETE "https://os.kashyab.xyz/api/log/ENTRY_ID" \
  -H "Authorization: Bearer $CHALKBOOK_LOG_TOKEN"
```

`ENTRY_ID` is the `entryId` from the log response. This removes that chat entry and leaves the rest of the session. It does not delete sets that were logged from the app screen.

## MCP

The same token serves a streamable HTTP MCP endpoint at `https://os.kashyab.xyz/api/mcp`.

Tools:

- `log_workout(text, date?, dryRun?, clientId?)`
- `todays_workout()`
- `undo_entry(entryId)`

Cursor, or any client that can call a remote MCP server:

```json
{
  "mcpServers": {
    "chalkbook": {
      "url": "https://os.kashyab.xyz/api/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

Clients that only speak stdio can run the proxy in this repo. It forwards each JSON-RPC message to `/api/mcp` and does not print the token.

```json
{
  "mcpServers": {
    "chalkbook": {
      "command": "node",
      "args": ["/absolute/path/to/chalkbook/scripts/chat-log-mcp.mjs"],
      "env": {
        "CHALKBOOK_LOG_URL": "https://os.kashyab.xyz",
        "CHALKBOOK_LOG_TOKEN": "YOUR_TOKEN"
      }
    }
  }
}
```

`CHALKBOOK_LOG_URL` defaults to `https://os.kashyab.xyz`. The same shape works in Claude Desktop’s `claude_desktop_config.json`.

## Siri shortcut

This is the “Log workout” shortcut. Saying “Hey Siri, log workout” dictates a line and speaks the confirmation.

1. Open Shortcuts and tap the plus button. Name the shortcut `Log workout`. Siri uses that name.
2. Add **Dictate Text**. Leave the default stop-listening behavior. The output is Dictated Text.
3. Add **Get Contents of URL**.
   - URL: `https://os.kashyab.xyz/api/log`
   - Method: **POST**
   - Headers: add `Authorization` with the value `Bearer YOUR_TOKEN` (the word `Bearer`, a space, then the token).
   - Request Body: **JSON**
   - Add a text field named `text` and set it to the Dictated Text variable.
4. Add **Get Dictionary Value**. Get the value for key `message` in the contents of the URL.
5. Add **Speak Text** and pass that `message` value. Add **Show Result** as well if you want the text on screen.
6. Tap the shortcut’s settings (the info button) and turn on **Show in Share Sheet** only if you want it there. Leave it available to Siri.
7. The first run asks for microphone and network access. Allow both.

Run it once with a phrase you can check in the app, such as “bench 3x8 at 135”, then open Chalkbook and confirm the sets are on today’s session. To undo from the phone, a second shortcut can `DELETE https://os.kashyab.xyz/api/log/` plus the entry id. The spoken `message` from a normal log does not include that id; use **Show Result** on the full dictionary when you need `entryId`.

If the token is wrong, Siri speaks or shows `Unauthorized`. If the variable is not set on Railway, the message says chat logging is disabled.

A preview pass is the same shortcut with a second JSON field `dryRun` set to true. That returns `message` and does not write. Use it while you are checking phrases.
