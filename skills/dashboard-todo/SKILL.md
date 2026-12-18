---
name: dashboard-todo
description: Put a to-do or reminder for the user into their dev-dashboard ("Meine Todos" at the top of the inbox), list the open ones, or check one off. Use when the user asks to be reminded of something or to note something down ("erinner mich", "notier dir", "nicht vergessen", "schreib das auf", "add a to-do", "remind me"), and at the end of a task for a concrete follow-up only the user can do (re-pair the phone, a setting in the router, answer someone) that would otherwise be lost in the chat.
---

# To-dos in the dev-dashboard

The dashboard runs on this machine: `${DEV_DASHBOARD_URL:-http://localhost:3000}`. Its to-dos are the user's own
list at the top of the inbox; what you add shows there at once, marked with who wrote it – a click on that
tag opens this conversation's herdr chat, as long as it is open.

## Add one

1. Look at the open ones first, so nothing goes in twice:

   ```bash
   curl -s "${DEV_DASHBOARD_URL:-http://localhost:3000}/api/todos?open"
   ```

   If one already says the same, leave it (or tell the user it's there).

2. Add it – the JSON through a quoted heredoc, so quotes and umlauts arrive as they are; your session and
   herdr pane go in the URL, from the environment, so the to-do links back to this chat:

   ```bash
   curl -s -X POST "${DEV_DASHBOARD_URL:-http://localhost:3000}/api/todos?session=${CLAUDE_CODE_SESSION_ID}&pane=${HERDR_PANE_ID}" -H "Content-Type: application/json" --data-binary @- <<'EOF'
   {"text": "Router: feste IP für den Rechner reservieren (DHCP)", "by": "Claude · dev-dashboard"}
   EOF
   ```

   The answer (201) is the to-do with its `id`. Outside herdr the variables are empty – that's fine, the
   to-do just has no link then.

- `text`: one short line in the user's language, something to *do*, written so it makes sense days later
  without this chat. A Jira key (CT-2172) or PR ref (!44, repo#12) in it becomes a link in the dashboard.
  Up to 2000 characters; a second line only if it really needs one.
- `by`: `Claude · <the project folder's name>` (at most 60 characters), so the user knows where it came from.

Then say in your reply what you put on the list – never add one silently.

## Proactively

Only for a concrete follow-up the user has to do themselves and that came up in this task – at most one or two,
not a summary of the work and not things you can still do yourself. When unsure, offer it in one line instead.

## Check off, change, delete – only when the user asks

```bash
# check off (done: false opens it again); "text" changes it
curl -s -X PATCH "${DEV_DASHBOARD_URL:-http://localhost:3000}/api/todos" -H "Content-Type: application/json" --data-binary @- <<'EOF'
{"id": "<id>", "done": true}
EOF
# delete
curl -s -X DELETE "${DEV_DASHBOARD_URL:-http://localhost:3000}/api/todos?id=<id>" -H "Content-Type: application/json"
```

`GET /api/todos` without `?open` lists the checked-off ones too (`doneAt`).

## When it doesn't answer

Connection refused or a timeout: the dashboard isn't running (or not on this port). Tell the user and give
them the to-do's text in your reply instead, so it isn't lost. A 415 means the `Content-Type` header is missing.
