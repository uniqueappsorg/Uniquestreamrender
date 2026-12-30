# UniqueStream admin and Talk server

Node 22, Express, SQLite (better-sqlite3), Neon Postgres, WebSocket, and LiveKit token service.

```
npm install
node server.js
```
## Admin access

Open /admin over HTTPS. Public pages live at https://uniquestreamlive.web.app/.
Use /health for Render health checks. The root path returns 404.
Admin API calls require the console session cookie and X-US-Admin header.
Password bearer authentication is retired. Sessions expire 15 minutes after sign-in
or on server restart. Run a single instance unless a shared session store is added.
The repository includes compiled admin assets. To rebuild after changing admin/app.jsx,
run `cd admin-build && npm ci && npm run build` on Node 22 and include both output files
from admin/ in the deployment. No browser-side CDN build is needed.

Before rolling out the Android build, set `GOOGLE_ANDROID_CLIENT_IDS` to a comma-separated
list of the allowed Android OAuth client IDs, including the Play App Signing client.
Keep the web client in `GOOGLE_CLIENT_ID`. Verify the registered signing fingerprints,
authorized domain, exact HTTPS callback and consent screen in Google Cloud. Test profile
sign-in first, then connect YouTube. Talk Rooms require a verified Google session. A legacy guest
with a linked YouTube channel must disconnect it before changing to a Google profile.
Expired sessions require a new sign-in.

`GET /api/account` returns the current identity. `DELETE /api/session` signs out the
current session. `DELETE /api/account` requires a signed-in session, matching accountId
and explicit confirmation. Exercise deletion on a staging database before production.
The web page offers email-based requests. Support staff must verify ownership and
complete those requests. Never ask for a user password or a stream key.

Updated clients try liveChatMessages.streamList. Set `YOUTUBE_STREAM_LIST=false`
and restart the service for polling only. Test a private broadcast and compare usage
in Cloud Console. The shared reservation budget defaults to 4,000 and supports up to
10,000,000 units per Pacific day. With chat enabled, video and subscriber polling stop at 80%.
Changing this number does not grant Google quota. Keep the budget below the approved
allocation to cover setup, retries and other API traffic.

## Deploy to Render

Create a **Web Service** from this folder (or extract the supplied server ZIP and connect its Git
repository). Use Node runtime, build command `npm ci`, start command `npm start`, and health check
path `/health`. Set Node version to `22.x`. Add the following values in Render's Environment page;
never upload `.env` or put secrets in Git:

- Required: `NEON_DATABASE_URL`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`.
- For Google/YouTube account linking: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`,
  `GOOGLE_APP_REDIRECT_URI`, `YOUTUBE_TOKEN_ENCRYPTION_KEY`.
- Optional: `MAX_VOICE_FRAME` (default `1200`), `MAX_ROOM_MEMBERS` (default `12`). Render supplies `PORT`.

The app's Talk server default is `https://uniquestreamrender.onrender.com`; if the Render service has
a different hostname, update `TalkClient.DEFAULT_SERVER_URL` in the app and rebuild, including the platform fallback URL. Profile sign-in and public links use the official host. The app derives `wss://.../ws` from
that HTTPS URL for the real-time room connection.

Set the variables in `.env.example` in the hosting environment (do not commit a `.env`). The supplied
Google Web OAuth JSON may be mounted as a protected server-side file via `GOOGLE_OAUTH_CLIENT_FILE`
(or provide its client ID/secret as environment variables); never package it in the Android app.
Configure
`GOOGLE_REDIRECT_URI` as an exact HTTPS callback in Google Cloud Console. The Web OAuth client
secret and `YOUTUBE_TOKEN_ENCRYPTION_KEY` must stay on the server. The OAuth callback stores only an
AES-256-GCM encrypted refresh token; `/api/youtube/oauth/access-token` returns short-lived access
tokens to an authenticated app session. LiveKit signing credentials also stay server-side.

REST: `POST /api/auth/google`, `POST /api/youtube/oauth/start`,
`GET /api/youtube/oauth/callback`, `GET /api/youtube/oauth/status`,
`POST /api/youtube/oauth/access-token`, `POST /api/livekit/token`, `GET/POST /api/rooms`,
`GET /api/rooms/:code`, `GET /api/rooms/:code/messages`, `DELETE /api/rooms/:code`, `GET /health`.
WebSocket: `/ws` with the Authorization Bearer header - JSON text frames (`join`, `leave`, `chat`, `mute_self`, `raise_hand`, `react`, `host`)
and binary voice frames (client sends ADPCM payload; server forwards `[uid:uint32 BE][payload]`).
Neon is primary when `NEON_DATABASE_URL` is set; otherwise SQLite is used locally. See `.env.example`
and `Dockerfile`. The in-memory room presence and OAuth state require a single server instance (or
sticky routing); persistent room/chat records and encrypted YouTube credentials are in Neon.

## Admin and Android rollout

Deploy this server directory first using Node 22 and npm ci. Keep the existing database,
OAuth settings, encryption keys and LiveKit configuration. Set ADMIN_PASSWORD in the host's
secret settings and use HTTPS. Open /admin/ and sign in. Verify /health/ready and /api/config
before installing the paired Android build. Run node --test admin.test.js for a local SQLite
smoke test using a temporary database.

- YouTube controls have independent schedules for chat (5–300 seconds, also respects the
  YouTube minimum), watching/views/likes together (10–300 seconds), and subscribers
  (10–300 seconds). Defaults are 30/60/60 seconds. Save & Push Live updates connected
  room sockets. Active linked broadcasts also refresh configuration without a room.
- Deploy the server first. In YouTube → New subscriber names, choose 1–60 minutes
  (server default 5) or 0 to pause public name checks independently of channel counts.
  Each subscriber_names reservation costs one unit and shares the statistics cutoff.
  Older apps using subscriber_poll for names require an app upgrade for this control.
  Without a valid name interval, updated apps skip this request.
- Advanced YouTube timing controls streaming chat fallback, retry delays, error
  backoff caps and four quiet chat stages. The highest applicable minimum wins.
  Saving affects future scheduling decisions. Existing requests and sleeps can finish.
- Polls, chat lookups and chat sends need a successful server reservation. Deploying only
  the APK against an older backend can stop subscriber updates or chat discovery.
  HTTP failures preserve previous counts. Server controls affect updated clients.
- The dashboard shows a shared reservation budget. It counts planned requests, including
  multiple chat chunks. It cannot measure the full Google Cloud project. Updated clients also reserve setup and health checks. Older clients,
  interrupted calls, network failures and retries can create differences.
  Keep headroom and compare with Google Cloud. A new database day begins at midnight
  America/Los_Angeles, including daylight saving changes. Prior days remain in storage.
- Open rooms include empty and private rooms. Close atomically deletes the room and its messages, then notifies and
  disconnects current sockets, then requests LiveKit room deletion when configured.
  Existing issued LiveKit access tokens cannot be revoked by this operation on all hosts.
  A warning indicates unconfirmed voice disconnection. Use one server instance for
  in-memory room state.

## Device checks

1. With YouTube enabled and one custom destination enabled, use two independent ingest
   keys and sufficient upload capacity. Verify moving video and audio at both providers.
2. Try a rejected test key on the secondary. Confirm the linked broadcast stays live.
   A valid-looking key cannot be authenticated locally. Never share a stream key in logs.
3. Disable the YouTube channel and confirm only the enabled custom destination receives
   the next stream. Disable both and verify the app prompts for a destination.
4. Change subscriber and video intervals separately in admin. Disable chat and verify
   stats continue. Confirm rounded channel counts and the three icon badges on a small screen.

## YouTube usage reports

Deploy the server before installing the new Android release. Existing admin credentials
remain unchanged. The first authenticated report request creates yt_usage and
yt_official using the existing database. Use Neon for persistent storage on Render.
No Google Cloud credentials are required. In /admin select YouTube and choose a
Pacific date range. Enter the Google Cloud daily total for the last selected date.
Recording a new observation replaces that day's previous value. Align the timestamps
before comparing. Export CSV or use Print / PDF to keep evidence.

Reported usage is client telemetry, not a billing ledger. Login, setup and history
requests outside a live broadcast appear in setup rows. App sessions use random IDs
and are linked internally to the authenticated account. One account using two
channels counts as one creator. A process restart can start a new session. An
interrupted session becomes stale after 150 seconds. The last report before a crash
can miss activity. Retention is 30 Pacific days for session reports. Monthly exports
should be made before expiry. Technical metrics are separate from chat contents.

Budget controls use reservations. At 90% updated clients increase the chat floor to
30 seconds. At 95% new broadcast/stream inserts, thumbnails and video edits stop.
At 98% only broadcast/stream status and transitions remain. These are local limits,
not a guarantee of Google availability. During server outages non-chat API operations
can proceed unreserved. Live chat reads and sends require reservations. Historical reports retain previous costs.

For a private test, use two authorized accounts on a private test broadcast. Verify
incoming, sender echo, one reply and an idle interval. Compare against the method
table. Verify that long-pressing a YouTube message opens no action menu. Check revoke,
reconnect and end-of-stream behaviour. Review the export against the Google quota
window. Never include OAuth credentials or stream keys in an audit.

## Android release sync

Set UPDATE_GITHUB_TOKEN in the host environment. Use a fine-grained GitHub token
limited to uniqueappsorg/UniqueStream with Contents read access. Do not use a
personal CLI token or commit credentials. Redeploy, then sign in at /admin#updates.
The server checks the latest stable GitHub release on startup and five minutes
after each lookup while awake. No dashboard session is needed. Render Free
resumes these checks on wake. Sync now requests an immediate check.
Pausing dashboard refresh only affects the browser.
A failed sync disables downloads until a valid release is available.
On network failures and GitHub 5xx responses, verified release metadata remains available for up to 15 minutes from the last success. Requests can retry after 30 seconds. Invalid releases, access failures and withdrawals clear the cache.

Publish a stable tag such as v1.1.0 with one signed UniqueStream-direct-16.apk
where 16 is the increasing Android versionCode and 1.1.0 is the exact versionName.
Only use plain public-facing release notes. The public /api/updates metadata includes
the first 4000 characters, APK digest and size. A valid app session is required
for /api/updates/16/apk. Access includes app guest sessions. Do not include secrets,
source or tester-only notes. App requests also refresh expired metadata.
Downloads stream through the service and consume hosting bandwidth. Revoke the
token to stop future reads, and remove a release to withdraw it, then force sync.

Google Play distribution is separate. Submit the Play bundle in Play Console.
Use the same version code across channels when the notes apply to both.

## Build 37 deployment

Deploy the server before the client. Use a single instance. Startup migrates session
activity, creates the chat history index, purges previously closed rooms with their
messages and removes expired sessions. Valid legacy sessions receive a 30-day grace
period. Activity writes are coalesced hourly. The expiry sweep runs every six hours.
History and avatar reads require the same authenticated session as the connected
member. Build 37 opts into compact avatar versions. Older Google clients receive
the full avatar in membership events.

Open /admin#resources. Storage counts are cached for 60 seconds. Set NEON_STORAGE_BYTES
to the capacity of your plan (default 1000000000). The database footprint is not a
provider invoice. Cleanup counters restart with the process.

Use LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET and optionally
LIVEKIT_MONTHLY_MINUTES (default 5000). Configure the LiveKit webhook for
https://uniquestreamrender.onrender.com/api/livekit/events using the same API key.
Signed participant_joined and participant_left events give the best coverage.
The server also checks the project room roster during voice activity. Use a dedicated
project. Resources shows estimated UTC calendar month minutes, rounded up per connection.
Missed events, short sessions, downtime and sessions before rollout can affect totals.
It does not enforce a quota or change routing. Voice interval rows retain only participant
SIDs and timestamps and are pruned daily after 62 days.

## Support Us verification

Before deploying this server, create a Managed Cloudflare Turnstile widget restricted to
`uniquestreamlive.web.app`. Set TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY in Render.
Keep the secret on Render only. Do not use Cloudflare demo keys in production.
The form retrieves the public key when opened. No Firebase rebuild is needed for key rotation.
Missing keys pause new submissions. Existing ledger, withdrawals and admin review still work.

After deployment check /api/funding for claimProtection=true and test the security widget on
/support-us/. This flag checks configuration only. Actual verification checks Siteverify
success, hostname and action for each new submission. No bank verification is automated.
The client can retry an acknowledged request with the original receipt secret.

Limits use fixed UTC windows (3 per IP per hour, 5 per browser ID per day), plus a
12-attempt/10-minute burst limit. Browser storage is resettable. Shared IPs may hit a limit.
A full pending queue (500) pauses intake. Review pending entries within 30 days.
A sweep runs on funding access and hourly while active. It removes expired counters,
unreviewed claims after 30 days and rejected claims 7 days after rejection.
Approved records including withdrawal flags are preserved. Use one Render instance.
