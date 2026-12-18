# MC Console code review

## Summary

**Fix the API guard before relying on this deployment.** Fastify can route a request to an administrative handler while the guard skips authentication and CSRF checks. Keep this review private until that is addressed. Next, isolate failed protocol connections, prevent saved credentials from following endpoint changes, and exclude local secrets from Docker builds.

Reviewed revision `7eb7dd1` for a private-network deployment. `npm run typecheck` passed and `npm test` passed all seven tests on Node 26.13.1. Additional in-memory checks used synthetic messages and a stub socket. The remaining findings come from source inspection, including the installed router. No live Minecraft connections, browser runs or Docker builds were used. Actual network exposure depends on the host firewall and proxy.

## Status

All findings are fixed, each with regression tests, and both open questions are answered.

| Finding | State |
| --- | --- |
| C1 | Fixed in `e2ec797` |
| H1 | Fixed in `4eeff6b` |
| H2 | Fixed in `cec93c2` |
| H3 | Fixed in `f7b6049` |
| H4 | Fixed in `0bb67d6` |
| H5 | Fixed in `6a6bba5` |
| H6 | Fixed in `2a67c56` |
| M1, M2 | Fixed in `df2a1ad` |
| M3 | Fixed in `362b6fe` |
| M4 | Fixed in `a4c05e4` |
| M5, M6 | Fixed in `05f19bd` |
| M7, M8 | Fixed in `35e6ee7` |
| M9 | Fixed in `a4c05e4`, `df2a1ad` and `35e6ee7` |
| M10 | Fixed in `d27266e` |
| M11 | Fixed in `c2fd0a8` |
| M12 | Fixed in `df2a1ad`; console history stays shared (see the open questions) |
| M13–M17 | Fixed in `e3d44ab` |
| M18 | Fixed in `a4c05e4`, `362b6fe`, `df2a1ad`, `35e6ee7` and `f2af11b` |
| L1 | Fixed in `a114dd9` |
| L2 | Fixed in `585a5dd` |
| L3 | Fixed in `b4e3abf` |
| L4 | Fixed in `9e89a42` |

Each fix comes with tests that fail without it. The line references below are for the reviewed revision `7eb7dd1`.

## Critical

### C1. The raw URL guard can skip authentication and CSRF checks

`server/src/routes.ts:109–120,178–200,263–266,283–287` · `package-lock.json:1832–1833,1908–1909`

The hook returns early unless the raw request URL starts with a literal `/api/`. Fastify 5.12.10 exposes the original target through `request.url`, while find-my-way 9.10.2 matches a normalized path. A request can therefore match a protected handler without passing either check. Someone who can reach the console could read the server inventory or issue administrative actions without a session. This follows from `fastify/lib/request.js:167–170` and `find-my-way/index.js:877–900` in the installed dependencies and the [Fastify request security note](https://fastify.dev/docs/latest/Reference/Request/).

**Fix** — Register protected routes inside a Fastify plugin that always checks the session and enforces the header on mutations. Keep login and health outside that scope. If exemptions need route metadata, use the matched method and `request.routeOptions.url`. Test equivalent route spellings for both reads and writes, including rejection before any manager call.

**Status** — Fixed in `e2ec797`.

## High

### H1. A malformed status notification can crash the backend

`server/src/msmp.ts:72,120–134` · `server/src/manager.ts:98,187–204,236–238`

The JSON parser catches syntax errors only. A status notification with a non-iterable `players` object or a null player reaches `applyStatus` synchronously. Iteration or property access throws outside the poll's `try` block. An incompatible peer can take down the console for every server, and some summary fields have already changed by then.

**Fix** — Validate the entire status, including player fields, before changing state. Contain exceptions at the notification boundary, record a sanitized protocol error for that server and keep processing other connections.

**Status** — Fixed in `4eeff6b`.

### H2. Concurrent RCON reconnects can orphan live clients

`server/src/manager.ts:74–83,298–344`

Startup, the retry timer and each command can all start a connection. Each attempt replaces `this.rcon` before awaiting authentication. If a command arrives during startup, the first client can succeed while the second is still connecting. The first is then unreachable from `stop()`, and its later close can mark the working client offline and schedule a third connection. A command can also get a spurious 503.

**Fix** — Share one in-flight connection promise across callers. Close superseded clients, cancel retries on success and check client identity and `stopped` after awaits and in callbacks. Queue commands on the resulting authenticated client.

**Status** — Fixed in `cec93c2`.

### H3. RCON timeouts leak sockets and leave health green

`server/src/rcon.ts:120–138,165–175,186–198` · `server/src/manager.ts:316–324,334–348,361`

The timeout removes the waiter but leaves the socket open. If a peer accepts TCP and never answers authentication, each retry can leave another socket behind. After authentication, a missing command terminator rejects the command while `connected` stays true. The next command uses the same stalled connection. A stub socket confirmed the latter behavior.

**Fix** — Destroy the socket on failed authentication and request timeout. Clear authentication state, report the failure once and schedule one retry. Tell the caller that command execution is uncertain. Never automatically replay a command that might have run.

**Status** — Fixed in `f7b6049`.

### H4. Saved credentials follow changes to the destination

`server/src/store.ts:45–74` · `server/src/routes.ts:190–194,203–235` · `server/src/msmp.ts:59–62` · `server/src/rcon.ts:127–131`

Editing or testing an existing entry merges blank secrets with the stored values even when the host, port or transport changes. An administrator testing a mistyped host can send both credentials to another machine without saving. A holder of a console session can likewise redirect credentials that the configuration view intentionally hides. Disabling RCON retains its password for later reuse.

**Fix** — Bind each stored credential to its original endpoint and security settings. Require fresh credentials for a changed destination or weaker TLS policy on both test and save. Invalidate retained credentials when their binding changes, even while RCON is disabled.

**Status** — Fixed in `0bb67d6`.

### H5. Forwarded addresses defeat login throttling

`server/src/index.ts:21–25` · `server/src/routes.ts:133–138` · `server/src/auth.ts:10–12,22,35–55`

Fastify [trusts all proxies](https://fastify.dev/docs/latest/Reference/Server/#trustproxy), yet Compose exposes the listener directly. The limiter keys solely on `req.ip`, so a direct client can vary the reported address and evade the ten-failure limit. Each allowed attempt runs two synchronous scrypt operations on the event loop, delaying unrelated polls and requests. Expired entries for abandoned addresses stay in the map.

**Fix** — Default to direct peer addresses. Trust only explicitly configured proxies that sanitize forwarding headers. Bound and expire limiter entries, reserve capacity before asynchronous credential checks, and limit concurrent hashing work.

**Status** — Fixed in `6a6bba5`.

### H6. Docker builds can copy local credentials into cached layers

`.dockerignore:1–7` · `Dockerfile:8–12,25–28` · `server/src/config.ts:6–15,29,44–50` · `.github/workflows/ci.yml:37–44`

The ignore patterns cover root `data` and `.env`. The backend also supports workspace-local configuration and defaults to a relative data directory. Building after running from source can include `server/data` and `server/.env` in `COPY server server`. File mode 0600 does not exclude them from the builder or its cache. The runtime stage copies compiled output only. There is no evidence that a clean CI checkout contained local secrets.

**Fix** — Use recursive [Docker ignore patterns](https://docs.docker.com/build/concepts/context/#dockerignore-files) such as `**/data` and `**/.env` and restrict build copies to required sources and manifests. Verify the exclusions with dummy files before exporting caches.

**Status** — Fixed in `2a67c56`.

## Medium

### M1. MSMP polling can report stale health indefinitely

`server/src/manager.ts:128–165,353–364` · `web/src/pages/Overview.tsx:27–32`

A failed status RPC other than a timeout is silently discarded. After a successful poll, repeated RPC errors can leave the old players, ping and healthy state visible. A first-poll timeout can show “Starting” because that check precedes the missing ping check. A socket that stays open but never replies is polled forever. A later success does not clear the timeout error.

**Fix** — Track status freshness separately from WebSocket state. Surface every failed poll, give stale data precedence over “Starting”, clear errors on valid responses and reconnect with backoff after repeated transport timeouts. Keep permanent RPC errors visible without a tight reconnect loop.

**Status** — Fixed in `df2a1ad`. Every failed poll shows as degraded with its reason, ahead of “Starting”, and a valid status clears it. Three status timeouts in a row reopen the connection; RPC errors keep the normal poll interval.

### M2. A stopped connection can republish a deleted server

`server/src/manager.ts:79–84,152–184,367–372,394–405` · `web/src/live.tsx:78–83`

During a basics refresh, `stop()` rejects pending calls. `Promise.allSettled` still completes, so the old poll or `refreshInfo()` can call `update()` after `remove()` broadcasts removal. The browser unconditionally inserts the old summary again. It can remain until a fresh snapshot. Replacement has the same race with the new summary.

**Fix** — Check ownership after awaits and before publishing. Have the manager drop summaries and events unless the current map entry is the originating connection. Test removal and replacement during a delayed settings read.

**Status** — Fixed in `df2a1ad`. Connections check that their client is still current after each await, and the manager publishes summaries and events only from the connection it holds.

### M3. An incomplete JSON-RPC reply can signal success

`server/src/msmp.ts:127–147` · `server/src/routes.ts:213–225,257–265`

Any matching numeric ID consumes the pending call. The client never checks the version, excludes a request with a method, or requires exactly one result or error. An in-memory reply containing only the version and matching ID resolved to `undefined`. The save handler would return success, and the connection test can accept a missing status.

**Fix** — Classify requests and notifications separately, then validate the [JSON-RPC response](https://www.jsonrpc.org/specification#response_object) before settling a call. Reject malformed replies with a protocol error. Distinguish an explicit null result from an absent field and validate method-specific data.

**Status** — Fixed in `362b6fe`. Replies are validated before a call settles: malformed replies reject with a protocol error, unknown, duplicate and late IDs are dropped, and requests from the server are ignored.

### M4. RCON accepts corrupt frames and incomplete command output

`server/src/rcon.ts:47–61,107–115,160–176`

The decoder discards the last two bytes without checking for NULs. The command matcher checks IDs alone. In memory, a frame with two invalid trailing bytes decoded successfully, and a terminator with no command response resolved to an empty string. Lost output can therefore look like a successful quiet command.

**Fix** — Validate both terminators and expected response types. Distinguish an empty response frame from a missing response, verify the end marker against supported peers and close on framing errors. Preserve buffering of partial frames.

**Status** — Fixed in `a4c05e4`. Frames need a sane length and both end bytes; a corrupt frame closes the connection. A command needs a response frame of the response type before the end marker. Test fixtures build RCON bytes independently of the client codec.

### M5. Failed saves leave the store and manager inconsistent

`server/src/store.ts:102–124` · `server/src/routes.ts:180–200`

All three mutations change `this.servers` before the temporary write and rename, while the manager changes only after success. If a delete fails on a full disk, the manager still operates the server but the store returns 404 on retry. A later successful save can silently persist the failed deletion.

**Fix** — Build a candidate array, write and rename it, then publish it in memory. On failure retain the previous array and safely clean up the temporary file. Test write and rename failures independently.

**Status** — Fixed in `05f19bd`. The store writes and renames a new array before it replaces the one in memory, removes the temporary file on failure and reports the failure as a 500.

### M6. Invalid request types can change connection security

`server/src/store.ts:36–74` · `server/src/routes.ts:55–68,180–181,274–279,383–386` · `server/src/msmp.ts:62`

Type assertions do not validate JSON. A string `"false"` for `msmpTlsInsecure` is truthy and disables certificate verification. The same value enables RCON through `Boolean`. Non-string secrets or non-array player lists can cause a 500. The IP regular expression also accepts out-of-range octets and bare hexadecimal text as addresses.

**Fix** — Add strict route schemas with coercion disabled for these bodies. Validate booleans, strings, arrays and per-setting ranges before use. Use `net.isIP` for bans and validate hostnames separately. Return 400 before persistence or network calls.

**Status** — Fixed in `05f19bd`. Request bodies are checked for type and range without coercion and rejected with 400 before anything is saved or sent. Bans use `net.isIP`; host names are validated separately.

### M7. Live streams outlast session expiry and logout

`server/src/auth.ts:58–72` · `server/src/routes.ts:109–115,150–174` · `web/src/live.tsx:39–46`

The session is checked only when opening the stream. A dashboard left open past expiry continues to receive player activity and command output. Logging out in another tab only clears the browser cookie. The original response stays open and the frontend checks the session only after a stream failure or another API request.

**Fix** — End streams at the verified token deadline and release subscriptions. Associate streams with a session identifier so logout can end related streams. If logout must also invalidate copied tokens, track revocation until expiry.

**Status** — Fixed in `35e6ee7`. A stream ends at its session's expiry and when that session logs out; logout also revokes the token until it would have expired.

### M8. An open event stream can block graceful shutdown

`server/src/index.ts:48–54` · `server/src/routes.ts:158–174` · `server/src/manager.ts:407–409`

Shutdown stops Minecraft connections and awaits `app.close()`. A hijacked SSE response remains active with its heartbeat, and there is no server-side end path. With a dashboard open, [HTTP server shutdown](https://nodejs.org/api/http.html#serverclosecallback) can wait for the viewer to disconnect until the process supervisor forcibly stops it.

**Fix** — Track active responses. Before awaiting close, stop admitting streams, clear timers, unsubscribe and end each response. Share idempotent cleanup with the response close handler and bound the drain time.

**Status** — Fixed in `35e6ee7`. Shutdown stops accepting streams and ends the open ones before the server closes, and the process exits after at most 5 seconds.

### M9. Large replies and slow stream readers can exhaust memory

`server/src/rcon.ts:53,162–176` · `server/src/manager.ts:426–450` · `server/src/routes.ts:167–170`

The packet limit does not bound total command output. A verbose peer can send many matching frames before the deadline. The manager retains up to 500 events by count and snapshots serialize up to 300. A slow viewer also keeps accumulating writes because the code ignores [response backpressure](https://nodejs.org/api/http.html#responsewritechunk-encoding-callback).

**Fix** — Bound bytes per command, retained history and snapshot. Signal truncation explicitly. Pause or disconnect clients exceeding a small write budget and let them resynchronize from a bounded snapshot.

**Status** — Fixed in `a4c05e4` (RCON output is capped at 256 KB and says so), `df2a1ad` (event text, details, history and snapshots have byte limits) and `35e6ee7` (a stream reader more than 4 MB behind is dropped and resynchronizes from a snapshot).

### M10. Compose listens beyond the tailnet by default

`docker-compose.yml:16–31` · `server/src/config.ts:26–34` · `Dockerfile:33` · `README.md:280–288`

With [host networking](https://docs.docker.com/engine/network/drivers/host/), the default `0.0.0.0` HTTP listener also binds LAN and other host IPv4 interfaces. Compose does not pass `HOST` through. Enabling HTTPS through Serve and setting the cookie flag leaves the direct HTTP listener in place. On a host without matching firewall rules, clients outside the tailnet can reach the login page.

**Fix** — Expose a bind-address option in Compose. Document loopback for Serve and an explicit tailnet address or firewall restriction for direct access. Adapt the loopback health check if binding exclusively to another address.

**Status** — Fixed in `d27266e`. Compose takes a `HOST` bind address, the README explains loopback behind `tailscale serve` and the tailnet IP for direct access, and the health check follows `HOST`.

### M11. Enabling TLS defaults to unchecked certificates

`web/src/components/ServerDialog.tsx:29–36,162–176` · `server/src/msmp.ts:59–63`

The add dialog starts with `msmpTlsInsecure` enabled. Turning on TLS leaves that option checked. The “Accept self-signed certificate” label understates the effect of [disabling peer verification](https://nodejs.org/api/tls.html#tlsconnectoptions-callback). On a network without independent peer authentication, the client can send the bearer token to a server presenting an unrelated certificate.

**Fix** — Default to verification, explain the full effect of opting out, and support a trusted private CA or pinned certificate for self-signed deployments.

**Status** — Fixed in `c2fd0a8`. New servers verify certificates. A self-signed certificate can be pinned by its SHA-256 fingerprint, which the connection test shows with a “Trust this certificate” button. The client checks the certificate before it sends the request with the secret. Skipping the check remains possible, labelled with its effect.

### M12. Raw diagnostics and commands can disclose secrets to other viewers

`server/src/msmp.ts:76–83,141–144` · `server/src/manager.ts:99–108,286–293,342–344,426–439` · `server/src/routes.ts:167–169,224–225,247–249`

Peer-controlled close reasons and RPC error details flow into summaries or HTTP errors. If a peer echoes a credential in an error, the browser receives it despite the redacted configuration view. Separately, a plugin command containing a private token and its output enter shared event history and future snapshots. Clearing the console only filters one view. No actual credential echo was observed.

**Fix** — Map protocol errors to safe messages, strip configured secrets before display or logging, and keep sensitive command arguments and output out of shared history. Return private output only to the caller and publish minimal activity metadata.

**Status** — Fixed in `df2a1ad`. Configured secrets are removed from events, errors and command output, and peer-supplied error text is cleaned and shortened. Command arguments and output stay in the shared history: MC Console has a single admin account, so every signed-in browser belongs to the same person (see the open questions). A token typed into a command is visible in that history, like in the server console.

### M13. The login screen can falsely imply logout succeeded

`web/src/App.tsx:27–30` · `server/src/routes.ts:150–153`

The client suppresses every logout error and switches to the login form. If the network fails before the request reaches the server, the HttpOnly cookie remains valid. Someone refreshing the page on a shared machine can regain the previous session.

**Fix** — Treat confirmed logout and an already expired session as success. On network or server failure, hide sensitive content, warn that logout is incomplete and provide a retry.

**Status** — Fixed in `e3d44ab`. Only a confirmed logout or a 401 shows the login screen. Otherwise the console is hidden, the page says the logout didn't finish, and offers to try again.

### M14. Live updates pull focus out of the server editor

`web/src/components/ServerDialog.tsx:46–53,104–105` · `web/src/pages/Overview.tsx:18–22,165–171` · `web/src/pages/ServerDetail.tsx:29–31,154–162`

The focus effect depends on `onClose`, which both parents recreate on each render. A live update while typing a password moves focus back to Display name. Subsequent characters can become visible there and be saved in the public-facing summary for logged-in viewers. The modal also allows keyboard focus to escape to background controls.

**Fix** — Focus once on mount, handle Escape separately and restore focus on close. Use a native modal dialog or implement [modal keyboard behavior](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/). Test typing through several live updates.

**Status** — Fixed in `e3d44ab`. The dialog focuses its first field once, keeps Tab and Shift+Tab inside, brings outside focus back and restores the focus on close. A test re-renders the page with a new `onClose` while typing.

### M15. A connection test can validate the wrong form values

`web/src/components/ServerDialog.tsx:55–72,127–150,215–216,255–259`

The form remains editable during a test. Editing clears the displayed result, but the pending request later writes its result unconditionally. Test host A, correct the host to B while waiting, and A's green result appears next to B. Save then sends the untested configuration.

**Fix** — Tie the result to a form revision and ignore stale completions, including errors. Alternatively disable the tested fields while the request is pending.

**Status** — Fixed in `e3d44ab`. Each edit bumps a form revision; a result or error for an older revision is dropped.

### M16. Game rule edits can silently apply zero or display a rejected value

`web/src/tabs/GameRulesTab.tsx:11–23,47–50,61–78`

Clearing an integer field and tabbing away converts the empty string to zero and sends a live update. On rejection, reloading the same server value preserves the input's React key and its local draft, so a failed change can still look applied. The single pending key also lets overlapping edits re-enable each other's controls.

**Fix** — Reject blank drafts before conversion, restore the confirmed value on failure and track pending changes per rule. Test blank input, failed saves and overlapping edits with reversed completion order.

**Status** — Fixed in `e3d44ab`. Blank and invalid entries go back to the current value, a refused change shows the confirmed value again, pending saves are tracked per rule, and Enter followed by blur saves once.

### M17. Browser storage failures can break the console tab

`web/src/tabs/ConsoleTab.tsx:11–17,28,43–45,169–179` · `web/src/main.tsx:8–16`

Loading saved commands catches storage errors, but the mount effect immediately writes them back without a guard. A browser denying storage or a full quota can throw during the effect. Valid JSON of the wrong shape can also fail at `saved.map`. There is no enclosing React error boundary in the app shell.

**Fix** — Validate an array of strings and guard writes as well as reads. Keep an in-memory list when persistence fails and show a non-blocking warning.

**Status** — Fixed in `e3d44ab`. Stored commands are used only as an array of strings, writes are guarded, the list works in memory with a short notice when storage fails, and an error boundary replaces a blank page with a reload button.

### M18. Protocol tests miss failure recovery and independent wire fixtures

`server/src/protocol.test.ts:8–23,25–78,80–122` · `server/tsconfig.json:17–18` · `.github/workflows/ci.yml:21–24,53–67`

The fake RCON peer shares the client codec and always terminates commands. The MSMP success test awaits calls sequentially. A shared framing mistake, a leaked socket after timeout or a reply delivered to the wrong pending call could all leave CI green. The production typecheck excludes tests. The Compose smoke test checks login status but never uses a cookie on a protected operation.

**Fix** — Add the following deterministic regression cases using local fakes and short deadlines.

- Decode independently constructed RCON bytes with split headers, coalesced packets, corrupt lengths and missing terminators. Assert teardown on silent authentication, mid-command close and timeout with queued commands.
- Return concurrent MSMP results in reverse order and in batches with notifications. Cover unknown, duplicate, malformed and late IDs, close with several calls pending, and a successful call after timeout. Assert each promise settles once.
- Exercise manager retries, stopped connections and recovery with controlled timers. Close fake peers in test cleanup even when assertions fail. Add a test typecheck and separate Fastify tests for session, CSRF and stream lifetime.

**Status** — Fixed across `a4c05e4` (independent RCON fixtures and failure cases, test typecheck), `362b6fe` (MSMP reply order, batches, malformed, late and duplicate replies, close with pending calls, a call after a timeout), `df2a1ad` (manager retries, stopped and replaced connections), `35e6ee7` (session and stream lifetime) and `f2af11b` (the Compose smoke test uses the cookie on protected routes, including an encoded spelling, and checks the CSRF header and logout). `e3d44ab` adds component tests for the web app.

## Low

### L1. The development mock logs credentials and listens beyond loopback

`server/scripts/mock-minecraft.ts:8–11,169–172,224–226`

Both listeners omit the host although the startup text advertises loopback. A developer supplying custom mock credentials also gets them printed verbatim in terminal or captured task logs. This affects the development mock.

**Fix** — Bind both listeners explicitly to loopback by default and print only addresses and authentication status. Keep mock credentials distinct from real ones.

**Status** — Fixed in `a114dd9`. Both listeners bind to `MOCK_HOST`, `127.0.0.1` by default. The startup lines show the documented default credentials and only “set by MOCK_SECRET” for custom ones; the README asks not to reuse a real server's credentials for the mock. A test starts the mock on free ports and connects with the real clients.

### L2. Broadcast errors and delayed replies erase drafts

`web/src/tabs/ConsoleTab.tsx:47–60,77–92,151–161,203–209`

The action helper catches errors, so the broadcast continuation clears the text even after a failed send. A successful command also clears whatever is in the input when the reply arrives. Typing a second command during the wait, or running a saved command with an existing draft, loses that draft.

**Fix** — Return an explicit success result. Clear only the submitted draft if it is still current, and leave the input alone when running a saved command.

**Status** — Fixed in `585a5dd`. The action helper returns whether it succeeded. A failed broadcast keeps its message, a successful command or broadcast clears the input only if it still holds what was sent, and saved commands leave the draft alone.

### L3. Missing access data labels operators as ordinary players

`web/src/tabs/PlayersTab.tsx:14–16,101` · `server/src/routes.ts:338–345` · `shared/index.d.ts:6–10`

An access-list failure becomes an empty operator set. If one of the four access RPCs fails, every online operator appears as “Player”. Even on success the set retains only the ID when both fields exist, so a name-only online record cannot match that operator.

**Fix** — Display an unknown role while loading or on failure, offer retry and fetch operators independently where possible. Match UUIDs first and fall back to a normalized name when one ID is absent.

**Status** — Fixed in `b4e3abf`. The players tab loads only the operator list, from a new `/api/servers/:id/operators` route. Roles read “Unknown” while it loads or after it failed, with a Retry button. Matching compares UUIDs when both sides have one, names otherwise.

### L4. Repeated action buttons and tabs lack keyboard context

`web/src/tabs/ConsoleTab.tsx:219–222,233–243` · `web/src/pages/ServerDetail.tsx:136–152`

Several quick actions have the identical accessible name “Run”, including a world save and a mass kick. A screen-reader button list cannot distinguish them. The tablist also lacks arrow-key navigation and a programmatic link between the selected tab and panel.

**Fix** — Include the action title in each button's accessible name. Implement roving focus and arrow keys, connect tabs and panels with IDs and ARIA attributes, or use ordinary navigation links.

**Status** — Fixed in `9e89a42`. Quick actions are named after their action (“Run: Save world”, “Stop server”), and the player list's Kick and Ban buttons name the player. The section tabs follow the WAI-ARIA tabs pattern: roving focus, arrow keys, Home and End, and `aria-controls`/`aria-labelledby` between tabs and panel.

## What works well

- The configuration view explicitly selects safe fields. New configuration and session-key files request mode 0600, and a same-directory rename protects the previous file during a normal write.
- Cookie signatures use a password-dependent key, a signed expiry and timing-safe comparison. The cookie is HttpOnly and SameSite Strict.
- MSMP keeps a timer per request. In-memory checks confirmed reverse-order matching and cleanup after a timeout and late reply. RCON buffers partial frames and serializes commands on an established client.
- The runtime image drops privileges. CI uses read-only repository permissions, checks missing login configuration and exercises the built container with Compose.

## Open questions

- Which supported server versions and implementations have confirmed the RCON end marker and the expected response to a command with no visible output? The bundled fakes share the same assumption. **Checked** on Spigot 26.1.2 (raw frames, 2026-12-18): authentication answers with one type-2 frame; `list` answers with one type-0 frame and its text; `say`, which prints nothing, answers with one empty type-0 frame; the type-0 end marker gets `Unknown request 0`. The client relies on exactly this.
- Should full console history be visible to every signed-in browser, or should command output belong only to the session that issued it? **Decided:** it stays shared. MC Console has one admin account, so every session is the same person, and a console shared between their browsers is the expected behaviour.
