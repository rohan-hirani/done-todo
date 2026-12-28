# Done

A calm to-do list organised by topic, in the spirit of TeuxDeux. Installable PWA, works offline, stores tasks in Vercel Blob, and tasks can be added remotely with one HTTP call or one SQL statement.

- **Topic lists**: the main navigation. By default **Personal**, **Investor Relations**, **Social Media**, **Strategy.com** (in that order): columns on desktop, swipeable pages with a switcher on mobile (the header button on mobile switches between one list at a time and all lists stacked). Every task has a `list` id; tasks from before lists existed (and tasks of a deleted list) live in **Personal** (server-side backfill). Move a task with the `⋯` menu / swipe-left **Move** → *Move to*, by dragging it to another column, or with `Alt+←→`.
- **Customizing lists**: lists are stored server-side in the blob doc as `lists: [{id, name, color, order}]`, so every device shows the same names, colors and order (offline edits are queued like task edits). Ids are stable slugs (built-ins `personal`, `ir`, `social`, `website`; a new list gets a slug of its name), so renames never move or break anything.
  - **Rename / recolor**: tap a list's name (column header) or a row in **Settings → Lists**; pick a palette color or any custom hex.
  - **Edit lists (v11)**: **Settings → Edit lists**, also opened by the **Edit** pill at the right end of the list strip on phones and the *Edit lists* icon in the header on desktop. One row per list: drag the **≡** handle (touch or mouse, no long-press) or use the ▲ ▼ arrows to reorder, tap the color dot to recolor, tap the name to rename, the trash icon to delete (inline confirm; tasks move to Personal), and **+ Add list** at the bottom. Every change saves immediately (`PATCH`/`POST`/`DELETE`/`PUT /api/lists`) and the strip and columns update live.
  - **Reorder**: also by dragging a column header sideways on desktop, or long-pressing a list chip (one-list view) / list header (all-lists view) on phones. The mobile switcher follows the order.
  - **Add**: **Settings → + Add list** (name + color); it gets its own column, quick-add row and archive.
  - **Delete**: *Delete list* in the list editor (tap twice to confirm). Its tasks, open and archived, move to **Personal**; tasks are never deleted. **Personal** (the fallback) and the last remaining list can't be deleted.
- **Archive**: completing a task plays the usual animation and undo toast; the task then stays in its list, crossed out and sorted to the bottom, for the rest of the day it was completed (America/New_York). Unchecking it during that day simply restores it. Overnight (once the NY date of `done_at` is before today) it moves into that list's **Archive**. The archive is hidden by default; **View archive (N)** at the bottom of each list opens it (sorted by completion date, newest first). Each archived task shows both dates in NY time, e.g. **Created Nov 24 · Done Nov 28** (year included when not the current year; `unknown` if a timestamp was never stored). Tapping the check on an archived task restores it to the active list (with Undo). Nothing is ever auto-deleted. Tasks store `created_at` (set on create) and `done_at` (set when checked off, cleared when unchecked); there is no separate `archived_at` — archive membership is derived from `done_at`.
- **Due dates (optional)**: `date` is an optional due date that never moves by itself. Undated tasks show no label; otherwise the task shows **Overdue** (past, red), **Due Today** (only when it is actually today) or e.g. **Due Mon, Nov 3**. Set one with natural phrases when adding (`tomorrow`, `friday`, `next week`, `in 3 days`, ... at the start or end of the title, stripped from it) or with the `⋯` menu (*Due* → Today / Tomorrow / Pick a date / No due date). v9 ran a one-time migration that cleared the old "day" on open tasks created before v8 (when every task had a day that auto-rolled forward); the old value is kept in `pre_v9_date`.
- **Repeat (schedule-based)**: set *Repeat* in the `⋯` menu — Off / Daily / Weekdays / Weekly (pick a day with the `S M T W T F S` pills) / Monthly. Checking off a recurring task does **not** immediately spawn the next one; it stays done and the next occurrence pops up on the next scheduled calendar day in `APP_TZ` (e.g. check off a Friday task on Tuesday → it reappears that Friday; check it off on Friday → next Friday). Rules live in `data.recurrences` so they survive archive pruning; open tasks show a muted `↻ Fri` / `↻ Daily` badge. Editing title/list/priority/repeat updates the rule; Repeat → Off or deleting the task stops the series (Undo restores both).
- **Quick add**: every list starts with an inline **Add a task…** row (under the list header, above the tasks). `Enter` adds and keeps focus for rapid entry; a leading/trailing `!` marks it high priority and natural dates set a due date (both stripped from the title). On desktop, `/` focuses the first list’s add box; `↑`/`↓` while focused move to the previous/next list’s add box (typed text travels with you, and the active list gets a clear highlight); `Esc` leaves the row. Typing any letter (or `n`) anywhere jumps into the quick-add row of the list you were last in (or the first list). There is no floating + button or swipe-up gesture any more.
- **Voice**: tap the mic in a list's quick-add row: the voice sheet opens for that list and records in-app (MediaRecorder; `audio/mp4` on iOS, webm/ogg elsewhere) with a live waveform and timer, and stops when you tap again or after ~1.5 s of silence (max ~60 s). Audio is transcribed by **Groq Whisper** when the server has a key, otherwise by **Whisper-tiny on your device**. One utterance = one task; "and then" / "also" splits it into several with a confirm preview, and dates like "tomorrow" and a leading/trailing "!" are parsed. The sheet's chips can switch the list and due date.
- **Gestures**: swipe a task **right** to complete it (confetti, haptic, undo toast), **left** to reveal Priority / Move / Delete. Long-press (touch) or drag (mouse) to reorder or move between lists. Pull down to refresh.
- **High priority**: mark any number of tasks high priority with the one-tap Outlook-style **flag** between the checkbox and title, or swipe left → **Priority**, `⋯` → *Mark high priority*, the `!` key on a focused task, or a leading/trailing `!` when adding, e.g. `!Call the bank` or `Call the bank tomorrow!` (the `!` is stripped from the title). High-priority tasks get a solid red flag, a slightly bolder title, and sort above normal open tasks; newly flagged items land at the **bottom** of the existing priority stack (still drag-reorderable). The `⋯` menu overlays the title’s right edge on hover (desktop) so titles can use the full row width. This replaced the old *Top 3* star; previously starred tasks were migrated to high priority (server-side backfill; `pinned` is kept as a read-only mirror).
- **Dopamine**: animated checkbox, strike-through sweep, confetti burst, haptic tick, soft pop (Settings → Sound), daily streak, progress ring, bigger celebration when today is clear. Honors `prefers-reduced-motion`.
- **Install**: Add to Home Screen button (Chrome `beforeinstallprompt`, a friendly Share → Add to Home Screen sheet on iOS). Hidden once installed. A home-screen long-press shortcut **Add task** opens `/?capture=1`, which focuses Personal's quick-add row (also usable from an iOS Shortcut that opens that URL).
- **Light/dark** follows the system. Safe-area insets, 16px+ inputs (no iOS zoom), big tap targets.
- **Feels like an app on iPhone (v10)**: no pinch/double-tap zoom, no rubber-banding of the whole page, no tap flashes or text-selection callouts on buttons and chrome (inputs still select normally); 44px minimum tap targets with press feedback instead of sticky hover; `theme-color` per light/dark matches the header (default iOS status bar style, so the bar is tinted, not overlaid); iOS launch screens for current iPhones (`public/splash/`, light and dark, generated by `scripts/icons.py`). On phones each list is an edge-to-edge page (one-list view) or a full-width section (all-lists view). The quick-add row stays right above the iOS keyboard (the app resizes to the visual viewport while typing), `return` adds and keeps the keyboard up, `return` on an empty row puts it away. Sheets (Settings, Insights, list editor, shortcuts, install help) are bottom sheets on phones with a grabber and swipe-down to dismiss; a list's archive opens as its own bottom sheet on phones (inline on desktop). Check-off adds a soft green row wash. **Reorder lists by touch**: long-press a list chip in the switcher strip and slide it (one-list view), or long-press a list header and drag it up/down (all-lists view); a quick swipe still just scrolls.
- **Service worker** cache version: `done-v22` (bump `VERSION` in `public/sw.js` and the `?v=` query strings in `index.html` on each release so installed home-screen apps update).
- **Desktop shortcuts**: `/` focuses the first list’s add box (`↑`/`↓` jump between lists while focused), any letter / `n` add a task (current list), `?` help, arrows to move between tasks, `Space`/`x` complete, `!` toggle high priority, `Enter`/`e` edit, `Alt+↑↓` reorder, `Alt+←→` move to previous / next list, `Del` delete.

### Insights
- **No rollover (since v9):** due dates stay where you put them; past-due open tasks show *Overdue*. `original_date` / `rollovers` remain on older tasks for the stats but are no longer updated.
- **Analytics fields:** `planned_date` (first scheduled date; set on creation and when you explicitly move a task, never by rollover), `done_at`, `original_date`, `rollovers`. Existing tasks are backfilled with `planned_date = date` and `list = "personal"` when `list` is missing or unknown (additive, nothing is removed or moved between dates) (Someday tasks stay unplanned, so they never count as missed).
- **On time** = `done_at`'s New York date equals `planned_date`. "Last 7 / 30 days" cover the 7 / 30 days *before today* (today is still in progress and is shown separately). **Deleted tasks are excluded** from all stats. Each materialized recurrence instance is counted like any other task.
- **Insights** (bar-chart icon in the header): today's completion, on-time 7/30 days, overall completion, streak (current/best), average rollovers per task, a 14/30-day on-time bar chart and a per-weekday breakdown.
- **API:** `curl https://done-todo-rohan-hirani.vercel.app/api/stats` returns all of it as JSON (plus a one-line `summary`).

### Voice: how transcription works
Works in the iOS home-screen app too (it does not use Web Speech). The client probes `GET /api/transcribe` once (cached 6 h) and picks a backend:
1. **Groq (server)**: `POST /api/transcribe` forwards the clip to `whisper-large-v3-turbo` (English). Enable it by setting the env var **`GROQ_API_KEY`** on the Vercel project `done-todo` and redeploying. Without it the route answers `501` and the client silently uses the on-device model. Clips are limited to ~60 s / ~3 MB (Vercel's request limit is 4.5 MB). POST requires login like the rest of the API.
2. **On device**: Transformers.js runs `Xenova/whisper-tiny.en` (q8, WASM; WebGPU when available) in a Web Worker. The first use downloads ~40 MB with a progress bar; files are cached in Cache Storage and the library/wasm by the service worker, so it works offline afterwards.

Notes: iOS asks for microphone permission the first time (and may require a tap to start, so *Voice first* falls back to "tap the mic" when opened without a gesture). A web app **cannot launch Whisper Flow or switch keyboards**; if you prefer it, switch to its keyboard with the 🌐 key and dictate into the capture field. If the mic is blocked, the app shows how to re-enable it.

### Access
Done supports **multi-user accounts** on the same Vercel Blob store, plus the original shared passcode for Rohan's existing data.

- **Create account / Sign in**: the lock screen lets anyone Rohan shares the app with pick a username and password. Passwords are hashed with salted `crypto.scrypt` on the server; a signed `httpOnly` cookie (`done_auth`, keyed with `DONE_SECRET`) keeps the device signed in. Each account gets its own private blob (`done/users/<username>/tasks.json`) with starter lists (Personal, Work, Errands) that they can rename, recolor, reorder, add, or delete. Sign out is in **Settings** (or the account switcher).
- **Multiple accounts on one device**: after signing in, tap the account chip next to **Done** → **Add account** to sign in to another account (or create one) without signing out of the first. Switch with one tap; each account keeps its own lists, tasks, and offline queue. The list of signed-in accounts lives only in that browser’s `localStorage` — never on the shared account — so someone who only knows a shared-list password cannot see Rohan’s other accounts. Each browser tab pins one account (`sessionStorage` + in-memory) and never silently falls back to another.
- **Shared accounts / many devices**: the same username (e.g. a family checklist) can stay signed in on many phones at once. Signing out on one device only clears that device; others keep working. Open clients refresh about every 10s while visible. Task writes use `prev_updated_at` (the version you loaded) plus server timestamps, so clock skew doesn’t discard your own edit; a true revision conflict returns `409` with the server task, while transient blob conflicts ask the client to retry.
- **Legacy passcode (backwards compatible)**: signing in with only `APP_PASSCODE` (username left blank), or calling `/api/tasks` with `x-passcode` / `Authorization: Bearer` matching the passcode, still opens Rohan's **unchanged** store at `done/tasks.json`. Morning routines and other automations keep working exactly as before. `x-passcode` always targets the legacy store even if an `x-done-session` header is also present.

All `/api/*` routes (`tasks`, `stats`, POST `transcribe`) require a session cookie, an `x-done-session` token (from `POST /api/login`’s `token` field), **or** the legacy `x-passcode` / Bearer passcode. Without one they return `401`. `POST /api/login` accepts `{password}` (legacy), `{username,password}` (sign in), or `{username,password,create:true}` (new account) and returns `{ user, token }`; `GET /api/login` re-issues a token for the current cookie (upgrade path); `DELETE /api/login` clears **this browser’s** cookie only. Changing `APP_PASSCODE` or rotating `DONE_SECRET` on Vercel and redeploying invalidates cookies / tokens as before.

## Architecture

```
public/            static PWA (no build step): index.html, app.js, fx.js (confetti), sound.js, sw.js, manifest, icons
api/tasks.js       GET/POST/PATCH/DELETE  (password cookie or x-passcode header; stores everything in one JSON document in a private Vercel Blob)
api/_recurrence.js schedule-based repeat rules (`data.recurrences`); materialize on GET
api/lists.js       GET/PATCH list names & colors (stored in the same blob doc as data.lists)
api/stats.js       GET productivity stats (on-time rate, streaks, rollovers, daily + weekday breakdown)
api/transcribe.js  POST audio -> text via Groq Whisper (501 without GROQ_API_KEY)
api/login.js       POST password -> long-lived auth cookie
api/ping.js        health check (is server storage configured)
scripts/dev.js     local dev server with an in-memory store  (npm run dev)
scripts/icons.py   regenerates the PNG icons
```

The browser never holds a storage token; the API routes talk to Blob server-side. Access is gated by the password above. The UI is optimistic and local-first: every change is applied instantly, cached in `localStorage` and pushed through an offline-safe write queue. The app polls every 15 s and on focus/online, so tasks added remotely appear on their own.

### Storage

Tasks live in **private Vercel Blob** JSON documents (free tier):

| Path | Who |
| --- | --- |
| `done/tasks.json` | Legacy / Rohan (APP_PASSCODE and `x-passcode`) — never moved |
| `done/users/<username>/tasks.json` | Each created account |
| `done/accounts.json` | Username → scrypt salt/hash registry |

Writes are guarded by the blob ETag (optimistic concurrency, automatic retry), each task carries `updated_at` and the newest write wins, and deletions leave a tombstone so a stale offline device cannot resurrect a deleted task.

### Environment variables (Vercel)

| name | value |
| --- | --- |
| `BLOB_READ_WRITE_TOKEN` | added automatically when you connect a Blob store to the project |
| `DONE_SECRET` | HMAC secret for the auth cookie (required in production) |
| `APP_PASSCODE` | the app password (set this in production; there is only a weak built-in fallback for local dev) |
| `APP_TZ` | optional, default `America/New_York`: what "today" means for API calls that omit `date` |

Until a Blob store is connected the app still works fully on-device ("local only") and the API answers `503 storage_not_configured`.

## Add a task remotely

```bash
curl -X POST https://done-todo-rohan-hirani.vercel.app/api/tasks \
  -H "content-type: application/json" -H "x-passcode: $DONE_PASSCODE" \
  -d '{"title":"Call the dentist","date":"tomorrow"}'

curl -X POST https://done-todo-rohan-hirani.vercel.app/api/tasks \
  -H "content-type: application/json" -H "x-passcode: $DONE_PASSCODE" \
  -d '{"title":"Send Q4 investor update","list":"ir","date":null}'
```

`list` is optional: a list id (`personal` (default), `ir`, `social`, `website`, or a user-added list's slug) **or** the list's current display name, case-insensitive (e.g. `"Strategy.com"`, `"Investor Relations"`); ids win if a name ever equals an id. Anything else returns `400` (the error names the current lists). `GET /api/tasks` returns `{tasks, lists}`: `list` (the id) on every task, plus `lists: [{id, name, color, order}]` sorted by order.

Lists: `GET /api/lists` → `{lists}`; `POST /api/lists {"name", "color"?}` adds one (id = slug of the name); `PATCH /api/lists?id=<id or name>` with `{"name"?, "color"?: "#rrggbb"}` renames / recolors (names unique, 1-40 chars); `PUT /api/lists {"order": [ids…]}` reorders; `DELETE /api/lists?id=<id or name>` deletes a list and moves its tasks to Personal (Personal and the last list can't be deleted).

`date` is an optional **due date**: omit it (or send `null` / `"someday"`) for no due date, or send `"today"`, `"tomorrow"` (in `APP_TZ`) or `"YYYY-MM-DD"`. Optional: `source` (e.g. `"assistant"`). A missing/wrong passcode returns `401`. Returns `201 {"task": {...}}`.

`priority` is optional: `"high"` or `"normal"` (default), or a boolean (`"priority": true`, or `"high": true`). `GET` returns `priority` on every task.

`repeat` is optional on `POST` / `PATCH`: `null` / `"off"` to clear, or `"daily"` / `"weekdays"` / `"weekly"` / `"monthly"`, or `{ "freq": "weekly", "dow": 5 }` (0=Sun…6=Sat) / `{ "freq": "monthly", "dom": 1 }`. Schedule-based: completing a task advances `next_date` to the first occurrence strictly after `max(today, due)`; `GET /api/tasks` materializes due occurrences (no duplicate while one is still open). Deleting a recurring task (or setting repeat off) removes the rule.

Other routes: `GET /api/tasks`, `PATCH /api/tasks?id=<uuid>` (title, list, date, done, position, priority, repeat), `DELETE /api/tasks?id=<uuid>`. The app picks up remote changes within ~15 s, or immediately on focus.

## Develop

```bash
npm run dev      # http://localhost:3000, in-memory fake database
```

Deploy: import the repo into Vercel (framework "Other", output directory `public`), create a Blob store (private) and connect it to the project.

## Deployment notes

The Vercel GitHub app must have access to this repo (github.com/settings/installations → Vercel → add `done-todo`) for push-to-deploy. Without that, deploy from the Vercel dashboard/CLI (`vercel --prod`).

| Env var | Purpose |
|---|---|
| `GROQ_API_KEY` | optional: enables server-side voice transcription (Groq Whisper) |
