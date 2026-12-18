# Dev Dashboard

A small self-hosted dashboard for **Jira Data Center**, **Azure DevOps**, **GitHub.com**,
**GitHub Enterprise** and **GitLab**. A Bun server polls your PRs, tickets, issues and CI runs, compares them with
the last known state and pushes every change straight to open tabs over a WebSocket – with a
notification sound. Runs locally or in Docker, UI in English or German. The server has no runtime
dependencies (just Bun); the page is a React app (Tailwind, shadcn/ui) that's built once.

![The inbox: my to-dos, everything that needs me, and the changes other people made on the right](docs/screenshots/inbox.png)

<sub>All screenshots show the built-in mock (`bun run dev:remote`), not real data.</sub>

**What you see**

- **Inbox** (the start page): everything that wants something from you, one line per PR, ticket or
  run with all its reasons – review requested, reviewer waiting/rejected, open comment threads,
  merge conflicts, failing checks, failed runs, unanswered feedback (on your tickets, or wherever
  you took part in the discussion), "PR merged but ticket not moved on", "ready to merge". Grouped
  into *Needs you*, *Ready to go* and *In progress*; hover a reason for the whole sentence. Below
  them, *Waiting on others* (your open PRs where it's someone else's move) and *Agents at work*.
  - **My to-dos** at the top: type a to-do or note and press Enter; check it off, click it to edit.
  - **Done for now** (✓ when hovering an entry, or `r`): the entry goes away until something new happens about it.
  - **Notes** (`n`): a private note on any PR, ticket, run or space – "waiting for Pat's answer".
- **Changes** (the column on the right, a panel on narrow screens): what *other people* did since
  the last poll – votes, comments, status changes, merges, new review requests, finished CI runs.
  Your own actions don't show up (your votes, comments, merges, ticket moves). Kept for 48 h. "Mark
  all seen" clears everything, clicking an entry's blue dot marks just that one, and opening an
  entry's link marks everything new about that PR/issue/run. Seen state is remembered by the
  browser, and the number of unseen entries shows up in the tab title – handy as a pinned tab. When
  a new change comes in, a short chime plays (on/off in the settings menu ⚙; browsers only allow
  sound after you clicked the page once, until then it says "Click to enable"). One entry per PR,
  ticket or pipeline (runs with their history); *New* shows only what you haven't seen, *Runs*
  hides or shows CI runs.

**Search and keyboard.** `Ctrl K` (or `/`) searches PRs, tickets, runs, spaces and pages. On the
inbox `j`/`k` walk the entries, `Enter`/`o` opens one (an agent: its chat), `e` marks its changes
seen, `r` sets it aside, `n` writes a note, `m` mutes, `t` opens its comment threads; `1`–`7` switch
pages, `?` lists all of it.

**Desktop notifications** (⚙ → *Desktop notifications*): while the tab is in the background, an
agent asking something, a review for you, a reviewer waiting, a rejected PR or a failed run shows
up as a notification – once per thing.

The other pages are in the header (they're just `#hash` links, so you can bookmark one):

- **Board**: your sprint tickets as a **kanban board** (only with Jira). The columns are the
  ones of your Jira Software board, in the same order (agile API, found via the tickets'
  projects or set with `JIRA_BOARD_IDS`). Without Jira Software, columns are sorted by status
  category, or by `JIRA_STATUS_ORDER` if you set it. Empty columns shrink to a narrow strip. Cards
  show their story points and each column the sum (field named "Story Points", or
  `JIRA_STORY_POINTS_FIELD`).

  ![Kanban board with story points, booked hours against the estimate, linked PRs and comments](docs/screenshots/board.png)
- **Pull requests**: reviews for you, your open PRs, PRs you're involved in or watch, recently merged ones.
- **Issues**: issues and tickets you're involved in or watch, outside your sprint.
- **Runs**: your CI/CD runs and watched ones.

Every list can be collapsed by clicking its heading; the browser remembers it ("Recently merged"
and "Muted" start collapsed). Menu badges only count what wants something from you (the inbox,
pending reviews, running runs, a red dot for a failed one). The dot next to the time is green while
everything is fine – hover it for a source that failed. PRs are linked to Jira via the ticket key in
the PR title or branch name. Comments only show on cards when they're from someone else and less
than a week old. Hover a Jira comment (💬 on a card, the quote in a list, the feedback reason, a
comment in *Changes*) and it opens in a popover, formatted like in Jira – lists, code, tables,
links, mentions.

## Sources

A source is on as soon as its token is in `.env`.

| | PRs | Issues | CI runs | "Involved" means |
|---|---|---|---|---|
| **Jira DC** | – | sprint list (`JIRA_JQL`) + `JIRA_INVOLVED_JQL` | – | you watch it – Jira makes you a watcher when you comment |
| **Azure DevOps** | yours, review requests, ones you commented on – in every project of `ADO_PROJECT` (comma-separated) | – | builds you queued | commented: found by looking through the projects' active PRs every `ADO_DISCOVER_MINUTES` (ADO can't search for that), then followed |
| **GitLab** (gitlab.com or self-managed) | merge requests: yours, review requests, ones you commented on or approved | – | pipelines you started (pushes, merges, manual runs – in projects you were active in lately) | your activity feed – comments and approvals in the last `GITLAB_LOOKBACK_DAYS` |
| **GitHub.com / Enterprise** | yours, review requests, reviewed or commented by you | involved or assigned | workflow runs you triggered (in repos you were active in lately) | GitHub's `involves:` search – author, assignee, mentioned, commented |

**time cockpit** (optional, `TIMECOCKPIT_PAT`) isn't a source of its own: it adds the hours booked
on each sprint ticket (task code = Jira key) to its kanban card, as a bar against story points ×
`TIMECOCKPIT_HOURS_PER_POINT` (default 4). Orange from 100 %, red from 150 %. Tickets without points
just show the hours. A normal user's PAT only sees your own bookings, so that's what you get.

The **Recap** page (`#recap`) shows the last five working days (more on request), one card per day:
- a **timeline**: bookings above, work with Claude Code below – Claude work no booking covers is orange;
- the day's **bookings** with the total per project, and the gaps between them ("15 min not booked",
  with how much of it you worked with Claude);
- your **Claude Code sessions** from their transcripts (`CLAUDE_PROJECTS_DIR`, as for the agent chat):
  active stretches (a pause over 10 min ends one), prompts, the Jira keys they were about, and how
  many minutes of them no booking covers;
- what the dashboard saw you do, **grouped by ticket**: PRs opened and merged (one line each), your
  comments, to-dos checked off. Something no booking of that day mentions (ticket key, PR number or
  a range like "28672-28676"; reviews of other people's PRs also count on a "…Review" task) gets an
  orange dot.

A past working day without any bookings says "Not booked". Bookings are cached for a minute (↻
reloads), transcripts are read once and then only what was appended. Without time cockpit the page
still shows the sessions and the activity.

![Recap: bookings next to what was done per ticket, unbooked gaps and unbooked work marked](docs/screenshots/recap.png)

Something not covered? Paste its link into **Watch** (👁 in the header) – a PR, issue or run of any configured
source. Watched runs are dropped by themselves a day after they finished.

**Mute** (🔔 on hover, always visible on phones): the item stays in the lists, dimmed, but its
changes don't ring or count as new, and its hints disappear. Muted things are listed at the bottom
to unmute them. Watches and mutes are stored on the server (`prefs.json` next to the state), so
they apply to every browser.

**To-dos from Claude.** Your to-dos at the top of the inbox can also be written by Claude Code: the
skill in [skills/dashboard-todo](skills/dashboard-todo/SKILL.md) tells it how ("erinner mich …", "notier
dir …", or a follow-up only you can do at the end of a task). Copy the folder into `~/.claude/skills/` to
have it in every session. It uses the API on the dashboard's port, which any program on this machine
can use too:

- `GET /api/todos` – all of them, `?open` only those not checked off;
- `POST /api/todos` `{"text": "…", "by": "Claude · repo", "session"?, "pane"?}` – a new one; `by` shows as a 🤖 tag
  on it. `session` (Claude Code's `CLAUDE_CODE_SESSION_ID`) and `pane` (herdr's `HERDR_PANE_ID`), in the body or
  the query: while that agent is open in herdr, the tag opens its chat (found by session, else by pane);
- `PATCH /api/todos` `{"id", "text"?, "done"?}` and `DELETE /api/todos?id=…`.

Changes need `Content-Type: application/json` (a web page elsewhere can't send that without asking).
`DEV_DASHBOARD_URL` tells the skill where the dashboard is if not on `http://localhost:3000`.

## herdr (coding agents)

If you run your agents (Claude Code, Codex, …) in [herdr](https://herdr.dev), the live server can
show them too. Name a herdr workspace after its ticket – `ABC-20 - Shipping form` – and the ticket's
card on the kanban, its PRs and the issue list get a 🤖 chip with the agent's state (working, waiting
for you, done). Click it for a chat with the agent: Claude Code's conversation from its transcript,
updated every two seconds while it works, and a box to write to it – the text goes into the agent's
terminal as if you typed it in herdr. The *Terminal* tab shows the raw screen instead (the only view
for other agents, and where you see what a waiting agent asks). "Show in herdr" jumps there. The **Spaces** page lists every workspace with its agents, the ones without a ticket key
below. An agent waiting for an answer or done with its work shows up in the inbox and rings.

![The agent chat next to the Spaces page: Claude's conversation, its tool steps, and a box to write to it](docs/screenshots/agent-chat.png)

**Starting spaces.** With `HERDR_WORKDIR` set (the folder your repos are in, as herdr's machine sees
it, e.g. `C:\work`), tickets and open PRs without a space get a **🤖 +** button: it creates a herdr
space named `ABC-2089 - <title>` or `!25233 ABC-2089 - <title>` in that folder, starts Claude in it and
sends a first prompt – plan the ticket, review the PR. Spaces are found by the ticket key or the PR's
ref (`!25233`, `app#12`, `app!7`) in their name. Comments in *Changes* and in the comment popover get a **➤**:
it puts a prompt about the comment into the chat of the ticket's/PR's agent to look over and send,
or starts a space for it if there's none yet. Sent comments get a ✓.

Prompts, names and the agent's arguments come from `prompts.json` (`PROMPTS_FILE`), see
[prompts.example.json](prompts.example.json) – copy it and change what you like; anything missing
uses the built-in default, and edits apply without a restart. Placeholders: `{ref}`, `{title}`,
`{url}`, plus `{type}`/`{status}`/`{tracker}` ("Jira issue", "GitLab issue", …) for tickets, `{repo}`/`{branch}`/`{target}`/`{author}`/`{keys}`
for PRs and `{author}`/`{commentId}`/`{text}`/`{quote}` for comments. For example
`"args": ["--permission-mode", "plan"]` makes Claude only plan a ticket. You always see the prompt
before anything starts – except with the autopilot.

**Which agent.** A space can have several tabs with an agent each. Comments go to the agent they went
to last for that ticket/PR (sticky), otherwise to the one in the tab last shown in the space,
otherwise to the one that did something most recently – Claudes first. With several to choose from, the ➤ dialog shows a picker (space › tab — session title · status) with the chosen one preselected, plus "+ new tab in <space>": sending then starts a new tab with an agent there instead of a new space.

The dashboard subscribes to herdr's events (vents.subscribe) and reloads right after each one – tab switches and agent states show up at once. It still polls as a safety net: every HERDR_POLL_SECONDS while the subscription is down, every 30 s while it works.

**Autopilot** (`HERDR_AUTO=1`). New comments of other people go to the agent on their own – what
you'd otherwise type as "read the new comments on !25233 and work through them". Only on what's
yours: your own PRs and the tickets of your list (`JIRA_JQL`) – not a ticket that only came in
through one of your PRs (someone else's story), one you follow or commented on, nor a PR you
review; those stay in the inbox for you. Comments on one PR/ticket are collected until none came for `HERDR_AUTO_DEBOUNCE_SECONDS` (120), then sent as one
prompt (`auto` in prompts.json, placeholders as for PRs/tickets plus `{comments}`, `{marker}`,
`{onBranch}`, `{language}`, `{replies}`) once the agent is idle/done and has no other job open (the 🤖 says why a job waits). Without a space one is started (needs `HERDR_WORKDIR`). The default prompt lets
the agent change code but not commit, push or post, and asks for an HTML artifact presenting the
comments, its approach, diffs and screenshots. When the agent has settled again, its answer is read
from the Claude transcript – found by the `[dashboard <id>]` marker in the prompt – and shows as
**🤖** on the to-do of that PR/ticket (or as a to-do of its own): hover for the summary, the artifact
link and the whole answer, "✓ Read" to clear it. Muting a PR/ticket stops it. Jobs live in
`prefs.json`, so a restart neither loses nor repeats them. Your own comments only count with
`@agent` in them – a note to your agent, or a way to try the autopilot out. Anyone who can comment on your PRs can
now put text in front of your agent – mind the permissions your agents run with.

**Threads and proposed replies** (Azure DevOps, GitLab). The 💬 on an "open threads" to-do shows the
PR's open threads in full, each with a box to reply – posted as you, optionally resolving the thread.
On a PR the autopilot hands the agent the new comments within their threads and asks it to end its
answer with proposed replies (`{replies}`: a ```` ```replies ```` block of `[{"thread", "reply",
"resolve"}]`). Those don't show in the answer; "💬 Review proposed replies" in the 🤖 popover opens the
threads with the proposals filled in – edit, send, done. Nothing is posted without your click.
Posting needs a token that may write: the ADO PAT with "Code (Read & Write)", the GitLab token with
the `api` scope. GitHub and Jira only show their threads/comments as before.

Turn it on with `HERDR_SOCKET` – whatever `herdr status server` prints as `socket:`.

| herdr runs … | dashboard runs … | `HERDR_SOCKET` |
|---|---|---|
| on Linux/macOS/WSL | with Bun, same machine | `/home/you/.config/herdr/herdr.sock` |
| on Linux/WSL | in Docker, same machine | `/herdr/herdr.sock` + mount, see `compose.yaml` |
| natively on Windows | with Bun on Windows | the printed path, e.g. `C:\Users\you\AppData\Roaming\herdr\herdr.sock` |
| natively on Windows | in Docker | `tcp://host.docker.internal:7377` + `bun run herdr-bridge` on Windows |

On Windows herdr really listens on a named pipe, `\\.\pipe\` + that path – the dashboard and the
bridge add the prefix themselves. A Linux container can't open a Windows named pipe, hence the
bridge: it forwards `127.0.0.1:7377` to herdr's pipe (found via `herdr status server`, or set
`HERDR_BRIDGE_SOCKET`). `GET /api/herdr` shows what the dashboard currently gets from herdr.

The chat reads `~/.claude/projects` (`CLAUDE_PROJECTS_DIR`; in Docker mount it, see `compose.yaml`).
With herdr's integration (`herdr integration install claude`) herdr reports the agent's session id,
so the right transcript is certain and states are more reliable; without it, the dashboard takes the
newest session of the agent's working directory. Sending refuses while an agent waits at a question or approval – answer that in
herdr. Mind that this makes the page a remote control for your agents: keep it on `127.0.0.1`.

### Remote control on the phone

For the phone there's a separate, small app on its own port (`REMOTE_PORT`), while the dashboard
stays on localhost. It lists your spaces with their tabs and agents, shows an agent as a chat (or
its terminal), lets you write to it and answer its questions: when an agent waits at an approval, it
shows the question with keys to press (1, 2, 3, Enter, Esc, ↑, ↓ – herdr's `agent.send_keys`). It
knows nothing but herdr – no tokens, tickets or PRs are reachable from there. Add it to the home
screen and it opens like an app.

| Chats | An agent's chat | A question to answer |
|---|---|---|
| ![Chats tab: every agent, newest message first, with its state](docs/screenshots/remote-chats.png) | ![An agent's chat on the phone with the message field and paperclip](docs/screenshots/remote-chat.png) | ![A waiting agent's question with keys 1–5, Enter, Esc and arrows to answer it](docs/screenshots/remote-question.png) |

*Chats* lists every agent, the latest message first; *Spaces* groups them by herdr space.

**Push notifications** (⋮ → *Notifications*): when an agent starts waiting for you or is done, the
phone gets a notification – with the app closed too (Web Push; the keys that sign them are made once
and kept in `OUT_DIR/remote-vapid.json`). Browsers only allow this over HTTPS (see below), and on
iOS only for the app added to the home screen.

Anyone who gets in can type into your agents' terminals, so:

- **Only paired devices.** In the dashboard: ⚙ → *Remote control (phone)* → *Pair a device* shows a
  QR code. The phone's camera opens it, and the phone keeps a cookie for a year (`HttpOnly`,
  `SameSite=Lax` – changes need JSON from the remote's own page). The code works once and for 10 minutes. The same dialog lists the paired
  devices; removing one cuts it off at once. Only hashes of the tokens are stored
  (`OUT_DIR/remote-devices.json`).
- **Only from your networks.** `REMOTE_ALLOW` lists the IPv4 ranges it answers, e.g. your Wi-Fi's
  `192.168.0.0/24`; everything else gets a 403, even on `REMOTE_HOST=0.0.0.0`. So the laptop in
  another Wi-Fi isn't open to that one.
- **HTTPS: `REMOTE_TLS=auto`.** Without it, anyone on the same Wi-Fi can read the traffic, the
  cookie too. With it, the dashboard makes a CA of its own once (`OUT_DIR/remote-ca.json` – its key
  never leaves the machine) and at every start a certificate from it for this machine's current
  addresses. The phone installs the CA once: *Certificate for the phone* in the same dialog shows
  a QR code for it (plain HTTP on `REMOTE_HTTP_PORT`, default `REMOTE_PORT` + 1 – compare the
  fingerprint shown there) and how to trust it on iOS (*Settings → General → About → Certificate
  Trust Settings*) and Android. A new address later needs nothing on the phone. Your own certificate
  works too: `REMOTE_TLS_CERT` and `REMOTE_TLS_KEY`, e.g. from [mkcert](https://github.com/FiloSottile/mkcert).
- **Or behind `tailscale serve`.** That gives HTTPS and reaches the phone outside your Wi-Fi too,
  only for devices in your tailnet: `tailscale serve --bg 9999`, `REMOTE_HOST=127.0.0.1`,
  `REMOTE_URL=https://<machine>.<tailnet>.ts.net` (requests from this machine are always allowed).
  On a work machine, check whether you may first.

**Files.** The paperclip next to the message field sends files from the phone (photos, screenshots,
documents – up to 50 MB each): they're kept in `REMOTE_UPLOADS` (one folder per day) and the agent
gets their paths with the message. The other way round, a picture or document an agent names by its
path in its answer – a screenshot, a PDF it made – shows in the chat as a picture or a file to open.
Only files the chat names and only from `REMOTE_FILES`' folders can be opened, and they're served
sandboxed (an HTML file's scripts don't run). In Docker, mount those folders and tell the dashboard
where: e.g. Claude Code's scratchpads read-only, `${USERPROFILE}/AppData/Local/Temp/claude:/host/claude-tmp:ro`
with `REMOTE_FILES=C:\Users\me\AppData\Local\Temp\claude=/host/claude-tmp`, and an uploads folder
`${USERPROFILE}/dev-dashboard-uploads:/uploads` with `REMOTE_UPLOADS=C:\Users\me\dev-dashboard-uploads=/uploads`.

The pairing link needs an address the phone can reach: with `REMOTE_HOST=0.0.0.0` it's this machine's
address in `REMOTE_ALLOW`. In Docker that's the container's – set `REMOTE_URL` and publish the port
(Docker Desktop may also hide the phone's address behind its own, which `REMOTE_ALLOW` then has to cover).

```sh
bun run dev:remote   # mock + a pretend herdr (mock/herdr.ts), the remote on http://127.0.0.1:9999
bun run web:remote   # the remote with hot reload: http://localhost:5173/remote.html
```

## Setup

```sh
cp .env.example .env # fill in
```

**Tokens**

- Jira DC: Profile → *Personal Access Tokens* (Jira 8.14+). Sent as `Bearer`.
- Azure DevOps: *User settings → Personal access tokens*, scopes **Code (Read)** and **Build (Read)**
  (without the latter, PRs still work and the page shows a hint).
- GitHub: classic token with `repo`, or fine-grained with read access to Pull requests, Issues,
  Actions and Metadata. Same for Enterprise (`GHE_URL` + `GHE_TOKEN`).
- GitLab: *Preferences → Access tokens*, scope **read_api**. Self-managed: set `GITLAB_URL`.

### Docker (recommended)

```sh
docker compose pull && docker compose up -d   # prebuilt image from ghcr.io → http://localhost:3000
docker compose up -d --build                  # or build from source
docker compose logs -f
```

You don't need to clone the repo, two files are enough:

```sh
mkdir dev-dashboard && cd dev-dashboard
curl -fsSLO https://raw.githubusercontent.com/rinukkusu/dev-dashboard/main/compose.yaml
curl -fsSL https://raw.githubusercontent.com/rinukkusu/dev-dashboard/main/.env.example -o .env
# fill in .env, then:
docker compose pull && docker compose up -d
```

- The port is only bound to `127.0.0.1` – the page shows internal data and has no login. Port 3000
  taken? Change `PORT` in `.env`.
- State (the change log) lives in the `data` volume and survives restarts.
- Jira/ADO behind a company CA? Mount the certificate and set `NODE_EXTRA_CA_CERTS` (see `compose.yaml`).
- VPN-only hosts: Docker Desktop has to get through the VPN (usually works out of the box).

Images (amd64 + arm64) are built by GitHub Actions: `main` → `ghcr.io/rinukkusu/dev-dashboard:latest`,
tag `v1.2.3` → `:1.2.3`, `:1.2`, `:1` plus a GitHub release.

### Without Docker

```sh
bun install && bun run build   # once (and after updates): the page → dist/web
bun run serve                  # live server → http://localhost:3000
```

Endpoints: `/` dashboard, `/ws` WebSocket (the view as JSON on every change), `/api/state` current state as JSON, `/api/view` the view as JSON (hints and changes as data, not text),
`POST /api/refresh` poll now (the "Refresh now" button), `GET/POST/DELETE /api/watches`,
`POST /api/mute`, `GET /api/herdr`, `GET /api/herdr/read?pane=…`, `GET /api/herdr/prepare`, `POST /api/herdr/start`, `GET /api/herdr/chat?pane=…`, `POST /api/herdr/prompt`, `POST /api/herdr/focus`,
`POST /api/jobs/read`, `GET /api/threads?pr=…`, `POST /api/threads/reply`, `/healthz`. Changing requests must be JSON, so other websites can't change your settings through
your browser; the herdr ones also reject requests from other origins.

### Try it without tokens

`bun run dev` starts the live server against a mock of all four systems (GitHub as Enterprise),
polled every 15 seconds, which keeps producing new comments – good for seeing live updates and the
sound. To try **Watch**, paste the run link it prints at startup: a deploy that finishes two polls
later. The ADO, GitLab and Jira mock data is in German. It serves the built page (`bun run build`);
to work on the page, run the web app with hot reload next to it:

```sh
bun run dev          # mock + dashboard server on :3000 …
bun run web          # … and the page with hot reload on :5173 (DASHBOARD_URL to use another server)
```

`bun test` runs the tests: change detection, watch links, muting, the autopilot, a whole poll
against the mock, and the page's parts in a simulated browser (happy-dom). `bun run typecheck`
checks the server and the page.

## Language

`DASHBOARD_LANG=en|de` sets the default (English if unset). Every browser can switch in the
settings menu ⚙; the choice is stored in a cookie. The server sends data, not sentences – to-dos
and the change log are put into words by the page – so switching also translates what's already
there, right away. Texts live in `src/i18n.ts` – adding a language means adding one dictionary there.

## Structure

```
src/
  server.ts     live server: poll loop, WebSocket push, API, serves the page (dist/web)
  engine.ts     one poll: run all sources → diff → save; the view for the page
  view.ts       what the page gets (JSON)
  config.ts     .env → typed config (a source is on when its token is set)
  sources/
    types.ts    the Source interface
    ado.ts      Azure DevOps: PRs, votes, threads, builds, "PRs I commented on"
    github.ts   GitHub.com + Enterprise: GraphQL for PRs/issues, REST for workflow runs
    gitlab.ts   GitLab: merge requests, approvals, discussions, pipelines, activity feed for "involved"
    jira.ts     Jira DC REST v2: JQL searches, comments, who changed what
    index.ts    which sources are on
  timecockpit.ts  time cockpit OData: hours booked per Jira key, a range of bookings for the recap
  sessions.ts     active stretches of Claude Code sessions (transcripts), for the recap
  prefs.ts      watches + mutes (prefs.json)
  correlate.ts  ticket keys from PR text, PR ↔ ticket links
  diff.ts       snapshot comparison → change log, filters out your own actions
  rules.ts      hints for the inbox – add your own rules here
  board.ts      sprint tickets → kanban columns
  herdr.ts      herdr socket client: read/prompt/focus/start, events
  question.ts   what a waiting agent asks, read off its screen
  spaces.ts     which spaces and agents belong to a ticket/PR, which agent gets comments
  autopilot.ts  new comments → agent on its own, its answer back from the transcript
  transcript.ts Claude Code transcripts → chat messages
  jira-wiki.ts  Jira wiki markup → HTML for the comment popover
  markdown.ts   Markdown → HTML for agent answers and comments
  launch.ts     starting spaces: prompts.json, placeholders, agent names
  herdr-bridge.ts  TCP → herdr socket, for Docker with herdr on Windows
  remote.ts     the remote control for the phone: its own port, herdr only (web/remote.html)
  remote-auth.ts  paired devices, pairing codes, allowed networks
  remote-tls.ts   REMOTE_TLS=auto: its own CA and certificates from it
  remote-files.ts files to and from the phone: folder maps, uploads, how a file goes out
  remote-push.ts  push notifications to paired phones (Web Push, VAPID keys)
  diffview.ts   the piece of a PR's diff a thread is about
  store.ts      reading and atomically writing the JSON files in OUT_DIR
  http.ts       fetch helpers and HTTP errors for the sources
  files.ts      the file paths a chat message names (server and page)
  i18n.ts       UI texts (en, de)
  model.ts      shared types
web/            the page: React + Tailwind (shadcn/ui), built with Vite into dist/web
  src/
    App.tsx       layout, WebSocket, chime
    pages/        inbox, board, lists (PRs, issues, runs), spaces, recap
    components/   header, activity feed, the shared chips and badges (bits.tsx), ui/ = shadcn parts
    dialogs/      threads, watches, new space, agent chat, search (Ctrl K), shortcuts, remote pairing
    lib/          store (view + WebSocket), derive (lists, inbox), seen state, sound, shortcuts, notifications
    remote/       the phone app (web/remote.html): chats, spaces, push
web/public/     the phone app's icons, manifest and service worker (sw.js)
docs/screenshots/  the pictures in this README (taken against the mock)
mock/           fake APIs and the live demo
test/           tests (*.test.tsx: page parts in happy-dom)
```

The page imports what it shares with the server – types, texts, PR ↔ ticket links, kanban columns,
Markdown/Jira rendering – from `src/` as `@shared/*`. Those files must not use Node or Bun APIs.

A rule is just a function `(snapshot, ctx) => Hint[]`. Write one, add it to the `rules` array, done.
Its text is data – `msg: ["myHint", arg1, arg2]` – with `myHint: (a, b) => "…"` added to `hint` in
`src/i18n.ts`, so it works in both languages.

A new source implements `Source` from `src/sources/types.ts`: `fetch()` returns PRs, issues and runs
in the shared model (ids prefixed with the source id), `parseWatchUrl()` recognizes its links. Then
create it in `sources/index.ts` when its token is set. Diffing, rules, muting and the UI work for it
without changes.

## Notes

- If a source fails (VPN gone, token expired), the page shows an error bar and the last known
  state. The next successful poll then doesn't report everything as new.
- The first poll is only the baseline, changes show up from the second one on.
- An invalid ADO PAT returns HTTP 203 with a login page instead of 401; that gets reported as
  "PAT invalid or expired?".
- Adjust `JIRA_POST_MERGE_STATUSES` to your board columns, otherwise "move it on?" shows up too
  often or too rarely.
- On-prem Azure DevOps Server: set `ADO_ORG_URL` to the collection and lower `ADO_API_VERSION` if
  needed (e.g. `7.0`). If `_apis/connectionData` doesn't work, set `ADO_USER_ID`.
- Jira Cloud instead of DC: only `sources/jira.ts` needs changes (Basic auth with email + API token,
  `/rest/api/3/search/jql` with `nextPageToken`, comments in ADF format).
