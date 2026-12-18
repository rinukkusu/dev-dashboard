// Live mode: polls all sources in the background and pushes every new state to open tabs over a WebSocket.
//   bun run serve   → http://localhost:3000
import { join, resolve, sep } from "node:path";
import { loadConfig, type Config } from "./config.ts";
import { makeKeyExtractor } from "./correlate.ts";
import { buildView, currentHints, loadState, statePath, update, type State } from "./engine.ts";
import { ownedIn, startAutopilot } from "./autopilot.ts";
import { HerdrError, pickAgent, spacesForItem, startHerdr, type Herdr } from "./herdr.ts";
import { windowAround } from "./diffview.ts";
import { message, type ApiStats } from "./http.ts";
import { jiraToHtml } from "./jira-wiki.ts";
import { timesheets } from "./timecockpit.ts";
import { SessionReader } from "./sessions.ts";
import { agentName, ISSUE_THREAD, loadPrompts, prepare, type Target } from "./launch.ts";
import type { Comment, Timesheet } from "./model.ts";
import { addTodo, addWatch, holdingResolves, loadPrefs, markSent, pruneFinishedRuns, removeTodo, removeWatch, resolveHints, savePrefs, setMuted, setNote, updateTodo } from "./prefs.ts";
import { agentChat } from "./transcript.ts";
import { pairUrls, startRemote, type Remote } from "./remote.ts";
import { loadDevices } from "./remote-auth.ts";
import type { ServerMessage } from "./view.ts";
import { createSources } from "./sources/index.ts";

/** Every open page gets the same message: the view as JSON, the page puts it into words. */
const TOPIC = "dashboard";

/**
 * Changing requests must be JSON. A plain HTML form on some other website can't send that
 * without a CORS preflight, which we never answer – so no other site can change your watches.
 */
const isJson = (req: Request) => req.headers.get("content-type")?.startsWith("application/json") ?? false;
const badRequest = (error: string, status = 400) => Response.json({ error }, { status });

/**
 * herdr endpoints type into terminals, so on top of the JSON rule: a browser sending Origin must be
 * on this very page (the Host it asked for). Tools without Origin (curl) are local anyway.
 */
const sameOrigin = (req: Request) => {
  const origin = req.headers.get("origin");
  return !origin || origin === new URL(req.url).origin;
};

/** Bookings change only when you book, so the recap page doesn't need to ask time cockpit on every visit. */
const RECAP_TTL_MS = 60_000;
const recapCache = new Map<string, { at: number; sheets: Timesheet[] }>();

/** The built web app (`bun run build` → dist/web). */
const WEB_DIR = resolve(import.meta.dir, "../dist/web");

/**
 * A file of the web app, or its index.html for anything else (the app routes by #hash, but deep links
 * should still load it). Built assets have hashed names and can be cached for good; index.html never.
 */
async function webApp(path: string): Promise<Response> {
  const file = resolve(WEB_DIR, `.${path}`);
  if (path.length > 1 && file.startsWith(WEB_DIR + sep) && (await Bun.file(file).exists())) {
    return new Response(Bun.file(file), { headers: { "Cache-Control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" } });
  }
  const index = Bun.file(join(WEB_DIR, "index.html"));
  if (!(await index.exists())) return new Response("The web app isn't built yet – run `bun run build`.", { status: 503 });
  return new Response(index, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

const herdrFailed = (e: unknown) => {
  if (e instanceof HerdrError && (e.code === "agent_blocked" || e.code === "agent_not_found")) return badRequest(e.code, 409);
  console.error(`herdr: ${message(e)}`);
  return badRequest("failed", 502);
};

export async function startServer(cfg: Config) {
  const sources = createSources(cfg);
  const prefs = await loadPrefs(cfg);
  // Show the last known state right away instead of an empty page until the first poll is done.
  let state: State | undefined = await loadState(statePath(cfg));
  // Jira keys in what I typed and Claude answered; without JIRA_PROJECT_KEYS only upper-case ones,
  // or "utf-8" in a conversation would count as a ticket
  const projectKeys = cfg.jira?.projectKeys ?? [];
  const sessionReader = new SessionReader(
    cfg.claudeProjects,
    projectKeys.length ? makeKeyExtractor(projectKeys) : (text) => [...new Set(text.match(/(?<![A-Za-z0-9])[A-Z][A-Z0-9]+-\d+(?!\d)/g) ?? [])],
  );
  // read the last weeks' transcripts in the background now, so the recap page doesn't wait for it
  void sessionReader.between(Date.now() - 14 * 86_400_000, Date.now() + 86_400_000).catch(() => {});
  // the phones paired with the remote control (started further down, once the page's server is up)
  const devices = cfg.remote ? await loadDevices(join(cfg.outDir, "remote-devices.json")) : undefined;
  let remote: Remote | undefined;
  // herdr changes every few seconds and lives outside the polled state; a change just re-renders.
  // (no await from here until Bun.serve below: herdr's first change would find publishViews' server not there yet)
  const herdr: Herdr | undefined =
    cfg.herdr &&
    startHerdr(cfg.herdr.socket, cfg.herdr.pollSeconds, makeKeyExtractor(cfg.jira?.projectKeys ?? []), () => {
      publishViews();
      remote?.publish();
      void autopilot?.tick(); // an agent became free (or finished a job)
    });
  const remoteUrls = () => (cfg.remote && remote ? pairUrls(cfg.remote, remote.port) : []);

  /**
   * What a start/send button points at: a ticket or PR by its id, or a comment by its change id
   * ("issue:<id>:c:<comment>" / "pr:<id>:c:<comment>"), with the ticket or PR it's on.
   */
  const findTarget = (kind: string | null, id: string): { target: Target; comment?: Comment } | undefined => {
    const s = state?.snapshot;
    if (!s) return undefined;
    // Jira tickets and issues of other sources (GitLab, GitHub) alike
    const ticket = (issueId: string) => s.issues.find((i) => i.id === issueId);
    if (kind === "ticket") {
      const issue = ticket(id);
      return issue && { target: { kind: "ticket", issue } };
    }
    if (kind === "pr") {
      const pr = s.prs.find((p) => p.id === id);
      return pr && { target: { kind: "pr", pr } };
    }
    if (kind !== "comment") return undefined;
    // same ids as diff.ts gives comment changes; comment ids contain ":" themselves, so compare whole ids
    for (const pr of s.prs) {
      const comment = pr.comments.find((c) => `pr:${pr.id}:c:${c.id}` === id);
      if (comment) return { target: { kind: "pr", pr }, comment };
    }
    for (const issue of s.issues) {
      const comment = issue.comments.find((c) => `issue:${issue.id}:c:${c.id}` === id);
      if (comment) return { target: { kind: "ticket", issue }, comment };
    }
    // no longer in the snapshot: what the change log still knows about it
    const change = state!.changes.find((c) => c.id === id);
    if (!change?.resource) return undefined;
    const comment: Comment = {
      id: id.slice(id.indexOf(`${change.resource}:c:`) + change.resource.length + 3),
      author: change.actor ?? "?",
      authorIsMe: false,
      text: change.text ?? "",
      at: change.at,
    };
    const pr = s.prs.find((p) => p.id === change.resource);
    if (pr) return { target: { kind: "pr", pr }, comment };
    const issue = s.issues.find((i) => i.id === change.resource);
    return issue && { target: { kind: "ticket", issue }, comment };
  };

  const view = (s: State) => {
    // a resolve that's over (its to-dos changed, went away or something new came in) is forgotten,
    // so the to-dos come back the next time they turn up
    const holding = holdingResolves(prefs.resolved, currentHints(cfg, s, prefs, herdr), s.changes);
    if (holding.length !== prefs.resolved.length) {
      prefs.resolved = holding;
      void savePrefs(cfg, prefs);
    }
    return buildView(cfg, s, prefs, sources, herdr);
  };
  const viewMessage = (s: State) => JSON.stringify({ type: "view", view: view(s) } satisfies ServerMessage);
  const publishViews = () => {
    // called from herdr events and timers: a rendering bug must not take the whole server down
    try {
      if (!state) return;
      if (server.subscriberCount(TOPIC)) server.publish(TOPIC, viewMessage(state));
    } catch (e) {
      console.error(`rendering the page failed: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
    }
  };

  // new comments go to agents on their own (HERDR_AUTO), see autopilot.ts
  const autopilot =
    herdr && cfg.herdr?.auto
      ? startAutopilot({
          herdr,
          prefs,
          save: () => savePrefs(cfg, prefs),
          publish: () => publishViews(),
          isMine: (resource) => ownedIn(state?.snapshot)(resource),
          findComment: (id) => findTarget("comment", id),
          loadPrompts: () => loadPrompts(cfg.herdr!.promptsFile),
          claudeProjects: cfg.herdr.claudeProjects,
          workdir: cfg.herdr.workdir,
          debounceSeconds: cfg.herdr.autoDebounceSeconds,
          language: cfg.lang === "de" ? "German" : "English",
        })
      : undefined;

  const server = Bun.serve({
    hostname: cfg.host,
    port: cfg.port,
    routes: {
      "/api/state": () => (state ? Response.json(state) : new Response(null, { status: 204 })),
      // the view for the web app; 204 until the first poll (or a stored state) is there
      "/api/view": () =>
        state ? new Response(JSON.stringify(view(state)), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }) : new Response(null, { status: 204 }),
      "/api/refresh": {
        POST: async () => {
          await poll();
          return Response.json({ ok: true });
        },
      },
      "/api/watches": {
        GET: () => {
          const all = state ? [...state.snapshot.prs, ...state.snapshot.issues, ...state.snapshot.runs] : [];
          const titles = new Map(all.map((x) => [x.id, `${x.ref} ${x.title}`]));
          return Response.json(prefs.watches.map((w) => ({ id: w.id, url: w.url, title: titles.get(w.id) })));
        },
        POST: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          const body = (await req.json().catch(() => ({}))) as { url?: unknown };
          const result = addWatch(prefs, sources, String(body.url ?? ""));
          if (!result.ok) return badRequest(result.error, result.error === "exists" ? 409 : 400);
          await savePrefs(cfg, prefs);
          void poll(); // fetch it right away; the page gets it with the next push
          return Response.json(result.watch, { status: 201 });
        },
        DELETE: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          const id = new URL(req.url).searchParams.get("id") ?? "";
          if (!removeWatch(prefs, id)) return badRequest("not-found", 404);
          await savePrefs(cfg, prefs);
          void poll();
          return Response.json({ ok: true });
        },
      },
      "/api/mute": {
        POST: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          const body = (await req.json().catch(() => ({}))) as { id?: unknown; muted?: unknown };
          if (typeof body.id !== "string" || !body.id) return badRequest("id-required");
          setMuted(prefs, body.id, body.muted !== false);
          await savePrefs(cfg, prefs);
          publishViews(); // no need to poll, it's only how things are shown
          return Response.json({ ok: true });
        },
      },
      // my own to-dos at the top of the inbox – also from Claude, see skills/dashboard-todo
      "/api/todos": {
        // ?open: only those not checked off
        GET: (req) => {
          const open = new URL(req.url).searchParams.has("open");
          return Response.json(open ? prefs.todos.filter((x) => !x.doneAt) : prefs.todos);
        },
        POST: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
          // session and pane also from the query: the skill puts its env vars there and keeps the text in a quoted heredoc
          const params = new URL(req.url).searchParams;
          const field = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : params.get(k) || undefined);
          const todo = typeof body.text === "string" ? addTodo(prefs, body.text, Date.now(), { by: field("by"), session: field("session"), pane: field("pane") }) : undefined;
          if (!todo) return badRequest("text-required");
          await savePrefs(cfg, prefs);
          publishViews();
          return Response.json(todo, { status: 201 });
        },
        PATCH: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          const body = (await req.json().catch(() => ({}))) as { id?: unknown; text?: unknown; done?: unknown };
          if (typeof body.id !== "string") return badRequest("id-required");
          const change = { text: typeof body.text === "string" ? body.text : undefined, done: typeof body.done === "boolean" ? body.done : undefined };
          if (!updateTodo(prefs, body.id, change)) return badRequest("not-found", 404);
          await savePrefs(cfg, prefs);
          publishViews();
          return Response.json({ ok: true });
        },
        DELETE: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          if (!removeTodo(prefs, new URL(req.url).searchParams.get("id") ?? "")) return badRequest("not-found", 404);
          await savePrefs(cfg, prefs);
          publishViews();
          return Response.json({ ok: true });
        },
      },
      // the recap page: my time cockpit bookings of a few days (?from=&to=, YYYY-MM-DD, the browser's local
      // days) and my Claude Code work in the same time (?since=&until=, epoch ms – the browser knows its time zone)
      "/api/recap": async (req) => {
        const params = new URL(req.url).searchParams;
        const from = params.get("from") ?? "";
        const to = params.get("to") ?? "";
        const since = Number(params.get("since"));
        const until = Number(params.get("until"));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return badRequest("from-and-to-required");
        if (!Number.isFinite(since) || !Number.isFinite(until) || since >= until) return badRequest("since-and-until-required");
        const sessions = await sessionReader.between(since, until).catch((e) => {
          console.error(`claude transcripts: ${message(e)}`);
          return undefined;
        });
        if (!cfg.timecockpit) return Response.json({ sessions });
        const key = `${from}|${to}`;
        const hit = recapCache.get(key);
        if (hit && !params.has("fresh") && Date.now() - hit.at < RECAP_TTL_MS) return Response.json({ sheets: hit.sheets, sessions });
        try {
          const sheets = await timesheets(cfg.timecockpit, from, to);
          recapCache.clear(); // one page, one range at a time – no need to keep old ones around
          recapCache.set(key, { at: Date.now(), sheets });
          return Response.json({ sheets, sessions });
        } catch (e) {
          console.error(`time cockpit: ${message(e)}`);
          return Response.json({ sheetsFailed: true, sessions });
        }
      },
      // my own note on a PR/ticket/run/space; an empty text removes it
      "/api/note": {
        POST: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          const body = (await req.json().catch(() => ({}))) as { id?: unknown; text?: unknown };
          if (typeof body.id !== "string" || !body.id) return badRequest("id-required");
          if (typeof body.text !== "string") return badRequest("text-required");
          setNote(prefs, body.id, body.text);
          await savePrefs(cfg, prefs);
          publishViews();
          return Response.json({ ok: true });
        },
      },
      // "done for now": the to-dos of a PR/ticket go away until something new happens about it
      "/api/resolve": {
        POST: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          const body = (await req.json().catch(() => ({}))) as { id?: unknown };
          if (typeof body.id !== "string" || !body.id) return badRequest("id-required");
          const hints = state ? currentHints(cfg, state, prefs, herdr).filter((h) => h.resource === body.id) : [];
          if (!hints.length) return badRequest("not-found", 404);
          resolveHints(prefs, body.id, hints);
          await savePrefs(cfg, prefs);
          publishViews();
          return Response.json({ ok: true });
        },
      },
      // what the dashboard currently gets from herdr – for checking the setup
      "/api/herdr": () => (herdr ? Response.json({ error: herdr.error(), spaces: herdr.spaces() }) : badRequest("not-configured", 404)),
      "/api/herdr/read": async (req) => {
        if (!herdr) return badRequest("not-configured", 404);
        const pane = new URL(req.url).searchParams.get("pane") ?? "";
        const agent = herdr.spaces().flatMap((s) => s.agents).find((a) => a.paneId === pane);
        if (!agent) return badRequest("agent_not_found", 404);
        try {
          return Response.json({ text: await herdr.read(pane), status: agent.status });
        } catch (e) {
          return herdrFailed(e);
        }
      },
      // Claude's transcript of the agent as chat messages; ?since=<size> answers "unchanged" cheaply
      "/api/herdr/chat": async (req) => {
        if (!herdr || !cfg.herdr) return badRequest("not-configured", 404);
        const params = new URL(req.url).searchParams;
        const agent = herdr.spaces().flatMap((s) => s.agents).find((a) => a.paneId === params.get("pane"));
        if (!agent) return badRequest("agent_not_found", 404);
        try {
          return Response.json({ ...(await agentChat(cfg.herdr.claudeProjects, agent, params.get("since"))), status: agent.status });
        } catch (e) {
          console.error(message(e));
          return badRequest("failed", 500);
        }
      },
      "/api/herdr/prompt": {
        POST: async (req) => {
          if (!herdr) return badRequest("not-configured", 404);
          if (!isJson(req)) return badRequest("json-required", 415);
          if (!sameOrigin(req)) return badRequest("foreign-origin", 403);
          const body = (await req.json().catch(() => ({}))) as { pane?: unknown; text?: unknown; comment?: unknown };
          if (typeof body.pane !== "string" || typeof body.text !== "string" || !body.text.trim()) return badRequest("pane-and-text-required");
          try {
            await herdr.prompt(body.pane, body.text);
            // sent from a comment's ➤: remember it, the change log shows a ✓
            if (typeof body.comment === "string") {
              markSent(prefs, body.comment);
              // sticky: the next comments on that PR/ticket go to the same agent
              const found = findTarget("comment", body.comment);
              if (found) prefs.routes[found.target.kind === "ticket" ? found.target.issue.id : found.target.pr.id] = body.pane;
              await savePrefs(cfg, prefs);
              publishViews();
            }
            return Response.json({ ok: true });
          } catch (e) {
            return herdrFailed(e);
          }
        },
      },
      // label and prompt for a new space (or for a comment, plus the agent that's already there)
      "/api/herdr/prepare": async (req) => {
        if (!herdr || !cfg.herdr) return badRequest("not-configured", 404);
        const params = new URL(req.url).searchParams;
        const found = findTarget(params.get("kind"), params.get("id") ?? "");
        if (!found) return badRequest("not-found", 404);
        try {
          const launch = prepare(await loadPrompts(cfg.herdr.promptsFile), found.target, found.comment);
          const resource = found.target.kind === "ticket" ? found.target.issue.id : found.target.pr.id;
          const spaces = spacesForItem(herdr.spaces(), found.target);
          const pick = pickAgent(spaces, prefs.routes[resource]);
          return Response.json({
            ...launch,
            agent: pick && { pane: pick.agent.paneId, label: pick.space.label },
            // every agent of its spaces (one per tab, say) to choose from, and the spaces for a new tab
            candidates: spaces.flatMap((s) =>
              s.agents.map((a) => ({
                pane: a.paneId,
                label: s.label,
                tab: s.tabs?.find((t) => t.id === a.tabId)?.label,
                title: a.title,
                status: a.status,
              })),
            ),
            spaces: cfg.herdr.workdir ? spaces.map((s) => ({ id: s.id, label: s.label })) : [],
            canStart: !!cfg.herdr.workdir,
          });
        } catch (e) {
          console.error(`prompts: ${message(e)}`);
          return badRequest("prompts-invalid", 500);
        }
      },
      "/api/herdr/start": {
        POST: async (req) => {
          if (!herdr || !cfg.herdr) return badRequest("not-configured", 404);
          if (!isJson(req)) return badRequest("json-required", 415);
          if (!sameOrigin(req)) return badRequest("foreign-origin", 403);
          if (!cfg.herdr.workdir) return badRequest("no-workdir", 400);
          const body = (await req.json().catch(() => ({}))) as { kind?: unknown; id?: unknown; label?: unknown; prompt?: unknown; space?: unknown };
          const found = findTarget(typeof body.kind === "string" ? body.kind : null, typeof body.id === "string" ? body.id : "");
          if (!found || typeof body.label !== "string" || !body.label.trim() || typeof body.prompt !== "string") return badRequest("bad-request");
          try {
            const prompts = await loadPrompts(cfg.herdr.promptsFile);
            const { args } = prepare(prompts, found.target, found.comment);
            const ref = found.target.kind === "ticket" ? found.target.issue.ref : found.target.pr.ref;
            const taken = new Set(herdr.spaces().flatMap((s) => s.agents.map((a) => a.name ?? "")));
            const started = await herdr.start({
              label: body.label.trim(),
              cwd: cfg.herdr.workdir,
              name: agentName(ref, taken),
              kind: prompts.agent,
              args,
              prompt: body.prompt,
              // a new tab in that space instead of a new space
              space: typeof body.space === "string" && herdr.spaces().some((s) => s.id === body.space) ? body.space : undefined,
            });
            // sticky: further comments on it go to the new agent
            prefs.routes[found.target.kind === "ticket" ? found.target.issue.id : found.target.pr.id] = started.pane;
            if (started.sent && found.comment && typeof body.id === "string") markSent(prefs, body.id);
            await savePrefs(cfg, prefs);
            publishViews();
            return Response.json(started);
          } catch (e) {
            return herdrFailed(e);
          }
        },
      },
      "/api/herdr/focus": {
        POST: async (req) => {
          if (!herdr) return badRequest("not-configured", 404);
          if (!isJson(req)) return badRequest("json-required", 415);
          if (!sameOrigin(req)) return badRequest("foreign-origin", 403);
          const body = (await req.json().catch(() => ({}))) as { pane?: unknown; space?: unknown };
          try {
            if (typeof body.pane === "string") await herdr.focus({ pane: body.pane });
            else if (typeof body.space === "string") await herdr.focus({ space: body.space });
            else return badRequest("pane-or-space-required");
            return Response.json({ ok: true });
          } catch (e) {
            return herdrFailed(e);
          }
        },
      },
      // the remote control: its addresses and paired devices (never a code – that only comes from POST)
      "/api/remote": () =>
        remote && devices
          ? Response.json({
              urls: remoteUrls(),
              devices: devices.list().map((d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeen: d.lastSeen })),
              pending: devices.pending()?.expiresAt,
              // REMOTE_TLS=auto: the CA for the phone, once
              ca: remote.ca,
            })
          : badRequest("not-configured", 404),
      // a one-time code for a new device, as the links the QR code shows
      "/api/remote/pair": {
        POST: (req) => {
          if (!remote || !devices) return badRequest("not-configured", 404);
          if (!isJson(req)) return badRequest("json-required", 415);
          if (!sameOrigin(req)) return badRequest("foreign-origin", 403);
          const { code, expiresAt } = devices.newCode();
          return Response.json({ links: remoteUrls().map((u) => `${u}/pair#${code}`), expiresAt });
        },
      },
      "/api/remote/devices": {
        DELETE: async (req) => {
          if (!remote || !devices) return badRequest("not-configured", 404);
          if (!isJson(req)) return badRequest("json-required", 415);
          if (!sameOrigin(req)) return badRequest("foreign-origin", 403);
          const id = new URL(req.url).searchParams.get("id") ?? "";
          if (!(await devices.revoke(id))) return badRequest("not-found", 404);
          remote.kick(id);
          return Response.json({ ok: true });
        },
      },
      // an autopilot answer was looked at: its 🤖 loses the dot (and its own to-do goes away)
      "/api/jobs/read": {
        POST: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          if (!sameOrigin(req)) return badRequest("foreign-origin", 403);
          const body = (await req.json().catch(() => ({}))) as { id?: unknown; seen?: unknown };
          const job = prefs.jobs.find((j) => j.id === body.id);
          if (!job) return badRequest("not-found", 404);
          const field = body.seen === true ? "seen" : "read";
          if (!job[field]) {
            job[field] = true;
            await savePrefs(cfg, prefs);
            publishViews();
          }
          return Response.json({ ok: true });
        },
      },
      // a PR's open threads in full, with what the agent proposes to answer
      // (?pr= takes an issue id too: a ticket's comments are one thread)
      "/api/threads": async (req) => {
        const params = new URL(req.url).searchParams;
        // ?wait=1: after a reply, answer once the poll that picks it up is through
        if (params.get("wait") && fresh) await fresh.catch(() => {});
        const id = params.get("pr");
        const pr = state?.snapshot.prs.find((p) => p.id === id);
        const issue = pr ? undefined : state?.snapshot.issues.find((i) => i.id === id);
        const item = pr ?? issue;
        if (!item) return badRequest("not-found", 404);
        // the latest job with proposals; one already posted counts as done
        const job = prefs.jobs.findLast((j) => j.resource === item.id && j.suggestions?.length);
        const source = sources.find((s) => s.id === item.source);
        const threads = pr
          ? (pr.threads ?? [])
          : issue!.comments.length
            ? [{
                id: ISSUE_THREAD,
                comments: issue!.comments.map((c) => ({
                  id: c.id, author: c.author, authorIsMe: c.authorIsMe, body: c.wiki ?? c.full ?? c.text, html: c.wiki ? jiraToHtml(c.wiki) : undefined, at: c.at,
                })),
              }]
            : [];
        return Response.json({
          pr: { id: item.id, ref: item.ref, title: item.title, url: item.url },
          kind: pr ? "pr" : "issue",
          canReply: pr ? !!source?.reply && !!pr.threads : !!source?.comment,
          canResolve: !!pr,
          threads,
          job: job && { id: job.id, suggestions: job.suggestions },
        });
      },
      // the lines of the PR's diff a thread comments on, with a little context
      "/api/threads/diff": async (req) => {
        const params = new URL(req.url).searchParams;
        const pr = state?.snapshot.prs.find((p) => p.id === params.get("pr"));
        const thread = pr?.threads?.find((t) => t.id === params.get("thread"));
        const source = pr && sources.find((s) => s.id === pr.source);
        if (!pr || !thread || !source?.fileDiff) return badRequest("not-found", 404);
        if (!thread.file || !thread.line) return Response.json({ lines: [] });
        try {
          const lines = await source.fileDiff(pr, thread);
          return Response.json({ lines: windowAround(lines, thread.line, thread.endLine, thread.side) });
        } catch (e) {
          console.error(`diff of ${pr.ref} ${thread.file}: ${message(e)}`);
          return badRequest("failed", 502);
        }
      },
      // posts a reply to a thread as me (and resolves it, if asked)
      "/api/threads/reply": {
        POST: async (req) => {
          if (!isJson(req)) return badRequest("json-required", 415);
          if (!sameOrigin(req)) return badRequest("foreign-origin", 403);
          const body = (await req.json().catch(() => ({}))) as { pr?: unknown; thread?: unknown; text?: unknown; resolve?: unknown; job?: unknown };
          if (typeof body.text !== "string" || !body.text.trim()) return badRequest("text-required");
          const pr = state?.snapshot.prs.find((p) => p.id === body.pr);
          const issue = pr ? undefined : state?.snapshot.issues.find((i) => i.id === body.pr);
          const source = sources.find((s) => s.id === (pr ?? issue)?.source);
          const ref = (pr ?? issue)?.ref;
          try {
            if (pr) {
              if (!source?.reply) return badRequest("not-found", 404);
              if (typeof body.thread !== "string" || !pr.threads?.some((t) => t.id === body.thread)) return badRequest("thread-not-found", 404);
              await source.reply(pr, body.thread, body.text.trim(), body.resolve === true);
            } else {
              if (!issue || !source?.comment) return badRequest("not-found", 404);
              await source.comment(issue, body.text.trim());
            }
          } catch (e) {
            console.error(`reply to ${ref} thread ${body.thread}: ${message(e)}`);
            // the source's message (e.g. 401/403: the token may not write) – never contains the token
            return Response.json({ error: "failed", detail: message(e) }, { status: 502 });
          }
          const suggestion = prefs.jobs.find((j) => j.id === body.job)?.suggestions?.find((s) => s.thread === body.thread);
          if (suggestion) {
            suggestion.sent = true;
            await savePrefs(cfg, prefs);
          }
          // the thread's new state (answered, resolved): a poll that starts after the post
          fresh = pollAfter();
          return Response.json({ ok: true });
        },
      },
      // API calls of the last polls (and what the page asked for in between), per host and endpoint
      "/api/stats": () => {
        const span = apiHistory.length > 1 ? (Date.parse(apiHistory.at(-1)!.at) - Date.parse(apiHistory[0]!.at)) / 60_000 : 0;
        const calls = apiHistory.slice(1).reduce((n, h) => n + h.total, 0);
        return Response.json({
          pollSeconds: cfg.pollSeconds,
          // over the polls kept (the first one's calls happened before its start)
          perMinute: span > 0 ? Math.round(calls / span) : undefined,
          polls: [...apiHistory].reverse(),
        });
      },
      "/healthz": () => new Response("ok"),
    },
    fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname === "/ws" && server.upgrade(req)) return;
      // the web app's address while it was being built
      if (url.pathname === "/next" || url.pathname.startsWith("/next/")) return Response.redirect(new URL("/", url), 301);
      if (url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
      return webApp(url.pathname);
    },
    websocket: {
      open(ws) {
        ws.subscribe(TOPIC);
        if (state) ws.send(viewMessage(state));
      },
      message() {}, // clients only listen
    },
  });

  /** API calls per poll, the last 30 – see /api/stats */
  const apiHistory: ({ at: string } & ApiStats)[] = [];

  // One poll at a time; a refresh click during a running poll just waits for it.
  let running: Promise<void> | undefined;
  /** A poll that starts only after the running one – that one may have missed what was just posted. */
  const pollAfter = () => (running ? running.then(() => poll()) : poll());
  /** the poll after the last posted reply, for the threads dialog to wait on */
  let fresh: Promise<void> | undefined;
  function poll(): Promise<void> {
    running ??= (async () => {
      server.publish(TOPIC, JSON.stringify({ type: "polling" } satisfies ServerMessage));
      try {
        // tickets named by herdr spaces may be off the sprint list (old sprint) – fetch them by key
        const result = await update(cfg, sources, prefs, herdr?.spaces().flatMap((s) => s.ticketKeys));
        state = result.state;
        apiHistory.push({ at: state.snapshot.takenAt, ...result.api });
        if (apiHistory.length > 30) apiHistory.shift();
        if (pruneFinishedRuns(prefs, state.snapshot, cfg.runsKeepHours)) await savePrefs(cfg, prefs);
        if (autopilot) void autopilot.onFresh(result.fresh);
      } catch (e) {
        console.error(`Poll failed: ${message(e)}`);
      }
      publishViews();
    })().finally(() => (running = undefined));
    return running;
  }

  // setTimeout chain instead of setInterval, so slow polls never overlap.
  let timer: Timer | undefined;
  const loop = async () => {
    await poll();
    timer = setTimeout(loop, cfg.pollSeconds * 1000);
  };
  void loop();

  // the remote control for the phone, on its own port (REMOTE_PORT), see remote.ts
  if (herdr && cfg.remote && devices) {
    remote = await startRemote({ remote: cfg.remote, herdr, devices, claudeProjects: cfg.claudeProjects, lang: cfg.lang, dataDir: cfg.outDir });
  }

  console.log(
    `Dashboard running at ${server.url} – sources: ${sources.map((s) => s.label).join(", ")}${herdr ? ` + herdr (${cfg.herdr!.socket})${autopilot ? ", autopilot on" : ""}` : ""}; polling every ${cfg.pollSeconds} s; language ${cfg.lang}`,
  );
  if (remote) {
    const urls = remoteUrls();
    console.log(
      `Remote control on ${cfg.remote!.host}:${remote.port}${cfg.remote!.tls ? " (TLS)" : ""} for ${cfg.remote!.allow.join(", ")}${urls.length ? ` – ${urls.join(", ")}` : ""}; pair a phone in the dashboard's settings`,
    );
    if (remote.ca) console.log(`Remote control CA (once on the phone, see the dashboard's settings): ${remote.ca.urls.join(", ")} – SHA-256 ${remote.ca.fingerprint}`);
    if (!cfg.remote!.tls && !cfg.remote!.url) console.log("Remote control without TLS: anyone on that network can read its traffic – see REMOTE_TLS in .env.example");
  }
  return {
    server,
    poll,
    stop() {
      clearTimeout(timer);
      autopilot?.stop();
      remote?.stop();
      herdr?.stop();
      server.stop(true);
    },
  };
}

if (import.meta.main) {
  let cfg: Config;
  try {
    cfg = loadConfig();
  } catch (e) {
    console.error(message(e));
    process.exit(1);
  }
  const app = await startServer(cfg);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      app.stop();
      process.exit(0);
    });
  }
}
