# Cynolycus Gallery

A private, dark-mode gallery for AI-generated images and videos stored in Google Drive. The frontend is React + TypeScript (Vite). The backend is Cloudflare Pages Functions, which read Drive through a service account. Both deploy together to Cloudflare Pages behind Cloudflare Access at **gallery.cynolycus.net**.

Your Colab notebooks don't need any changes. Anything they save into the Drive folder shows up in the gallery within 30 seconds.

## Features

- Responsive masonry grid with large thumbnails and a size slider. Drive's reported dimensions are used, so tiles don't jump around as images load.
- Collapsible folder tree. Folders are discovered recursively, and an "include subfolders" toggle controls whether a folder shows its subfolders' files.
- Filename search (every word must match, case-insensitive), sort by newest, oldest or filename, and an All / Images / Videos filter.
- Lazy loading and infinite scroll.
- Silent auto-refresh every 30 s while the tab is visible. It picks up new, changed and deleted files without losing your scroll position.
- Full-screen viewer:
  - Keys: ← / → to navigate, Esc to close, I for details, D to download, F for full screen, S to star, Delete to move to trash. Touch: swipe to navigate.
  - Shows the thumbnail first, then swaps in the original once it loads.
  - Original download.
- Details panel with dimensions, size, dates, folder and MD5. It also reads PNG text chunks, so prompts and parameters embedded by Automatic1111, ComfyUI and similar tools are shown and can be copied.
- Video playback with seeking (HTTP Range passthrough). Video tiles start playing, muted, when you hover over them with a mouse. This is off on touch screens and when the OS asks for reduced motion.
- **Stars:** click the star on a tile (or press S in the viewer). **Starred** in the sidebar shows every starred item, and the star button in the top bar limits any folder to starred items.
- **Selecting:** hover over a tile and click its circle, or long-press on a touch screen. While anything is selected, clicking a tile toggles it, Shift-click selects a range, and Ctrl/Cmd-click works any time. Keys: Ctrl/Cmd+A selects everything loaded, Esc clears, S stars, Delete moves to trash.
- **Deleting** moves files to your Google Drive trash, with Undo. They can also be restored from Drive's trash for 30 days. It is off until you [enable it](#enable-deleting).
- **Hiding folders:** the eye button on a folder hides it and its subfolders from All media, Starred and parent folders. You can still open it from the sidebar. The setting is stored server-side, so it applies on every device.

## Architecture

```
Browser ──► Cloudflare Access ──► Cloudflare Pages
                                   ├── dist/            static React app
                                   └── functions/api/*  Pages Functions ──► Google Drive API
                                                         (service account JWT, drive.readonly)
```

- **Auth to Google:** the Functions sign a JWT with the service account key (using `jose`), exchange it for an access token with the `drive.readonly` scope, and cache it per Worker isolate until 5 minutes before it expires. If Drive returns 401, the token is refreshed once and the request retried.
- **Credentials never reach the browser.** `GOOGLE_*` values exist only as server-side bindings. Drive URLs (including thumbnail links) are never sent to the client; everything is proxied through `/api`.
- **Root confinement:** every file request checks that the file is an untrashed image or video whose parent is inside the configured root folder tree. Anything else returns 404.
- **Access enforcement:** `functions/api/_middleware.ts` verifies the Cloudflare Access JWT (`Cf-Access-Jwt-Assertion` header or `CF_Authorization` cookie) against your team's signing keys and Application Audience tag on every API request. If Access isn't configured, every request is refused. The only bypass is the `DEV_BYPASS_ACCESS` flag, which works only for `localhost` / `127.0.0.1` requests.
- **Writes:** the only things the gallery changes are stars, trash/restore and its own settings. They are `POST` routes that require a same-origin JSON request (Origin and Sec-Fetch-Site checks), which blocks cross-site request forgery.
  - Stars use the service account's own Drive star, so they need no extra permission. They are private to the gallery and don't appear in your own Drive's Starred list.
  - Trashing uses an optional OAuth refresh token for the account that owns the files (Google allows only the owner to trash a file in My Drive).
  - Settings live in a Workers KV namespace.
- **Caching:** API JSON is `Cache-Control: no-store`. Media is `Cache-Control: private` (browser-only, never shared or CDN caches) with ETags. Media responses carry a sandboxing CSP and `nosniff`, so active content such as SVG scripts can't run from the gallery's origin.

## Project structure

```
src/                         React frontend
  App.tsx                    layout, state, auto-refresh
  components/
    Gallery.tsx              masonry grid, selection, stars, hover video preview, infinite scroll
    ImageViewer.tsx          full-screen viewer
    MetadataPanel.tsx        details + embedded PNG metadata
    SelectionBar.tsx         actions for selected items
    ConfirmDialog.tsx, Toaster.tsx
    Sidebar.tsx, TopBar.tsx, Icons.tsx
  hooks/                     useMediaList (pagination/refresh/optimistic edits), useSettings, useFolders, ...
  lib/                       API client, formatting, PNG text-chunk parser
functions/                   Cloudflare Pages Functions (each file under api/ is a route)
  api/
    _middleware.ts           Cloudflare Access check + error handling for all /api routes
    folders.ts               GET /api/folders
    images/index.ts          GET /api/images
    images/[id].ts           GET /api/images/:id
    thumbnails/[id].ts       GET /api/thumbnails/:id
    videos/[id].ts           GET /api/videos/:id
    files/star.ts            POST /api/files/star
    files/trash.ts           POST /api/files/trash
    files/restore.ts         POST /api/files/restore
    settings/index.ts        GET /api/settings
    settings/excluded-folders.ts  POST /api/settings/excluded-folders
    [[path]].ts              JSON 404 for unknown /api routes
  lib/
    google-drive.ts          token cache, Drive client, folder tree, listing, streaming, star/trash
    access.ts                Cloudflare Access JWT verification
    settings.ts              synced settings in Workers KV
    batch.ts, http.ts, env.ts
scripts/
  google-authorize.mjs       one-time owner sign-in for deleting (npm run google:authorize)
shared/types.ts              API types shared by frontend and backend
public/_headers              security headers for static assets
wrangler.jsonc               Pages config (no secrets)
.dev.vars.example            placeholder secrets template (copy to .dev.vars)
```

## Prerequisites

- Node.js 20 or newer
- A Cloudflare account, with the `cynolycus.net` zone on Cloudflare
- A Google Cloud project

## 1. Google Drive setup

1. In Google Cloud Console, **enable the Google Drive API** for your project.
2. Under **IAM & Admin → Service Accounts**, create a service account. It needs no project roles.
3. On the service account's **Keys** tab, add a key of type **JSON** and download it. Store it somewhere **outside this repository**.
4. In Google Drive, **share the gallery folder** with the service account's email (`…@….iam.gserviceaccount.com`) as **Viewer**.
5. Copy the folder ID from the folder's URL: `https://drive.google.com/drive/folders/<FOLDER_ID>`.

## 2. Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # skip if .dev.vars already exists
```

Fill in `.dev.vars` from the JSON key:

| Variable | Value |
| --- | --- |
| `GOOGLE_CLIENT_EMAIL` | `client_email` |
| `GOOGLE_PRIVATE_KEY` | `private_key`, exactly as it appears in the JSON (keep the `\n` sequences) |
| `GOOGLE_DRIVE_FOLDER_ID` | the folder ID from step 1 |
| `DEV_BYPASS_ACCESS` | `"true"` (skips Cloudflare Access for localhost only) |

Then run:

```bash
npm run dev
```

This starts two processes:

- `wrangler pages dev` on http://127.0.0.1:8788, running the Functions with the secrets from `.dev.vars`.
- Vite on **http://localhost:5173** (open this one). It has hot reload and proxies `/api` to Wrangler.

Other scripts:

| Script | What it does |
| --- | --- |
| `npm run preview` | Production build served by Wrangler on :8788, the same way Pages serves it |
| `npm run typecheck` | `tsc -b` across the frontend, functions and config |
| `npm run lint` | oxlint |
| `npm run check` | typecheck + lint + a Pages Functions bundle build |
| `npm run build` | type check and build the frontend into `dist/` |
| `npm run deploy` | build and deploy to Cloudflare Pages |
| `npm run google:authorize` | one-time owner sign-in that enables deleting (see [Enable deleting](#enable-deleting)) |

Locally, hidden-folder settings are kept in Wrangler's simulated KV under `.wrangler/`. Deleting stays disabled until you [enable it](#enable-deleting).

## 3. Deploy to Cloudflare Pages

### Create the project, settings storage and secrets

```bash
npx wrangler login
npx wrangler pages project create cynolycus-gallery --production-branch main
npx wrangler kv namespace create GALLERY_KV
```

Paste the `id` that the last command prints into `wrangler.jsonc`, replacing `REPLACE_WITH_KV_NAMESPACE_ID`. Deploys fail until you do. The namespace stores the hidden-folder list and nothing else.

Add the secrets to the production environment. Either enter them one at a time:

```bash
npx wrangler pages secret put GOOGLE_CLIENT_EMAIL
npx wrangler pages secret put GOOGLE_PRIVATE_KEY      # paste the private_key value, \n sequences included
npx wrangler pages secret put GOOGLE_DRIVE_FOLDER_ID
```

Or keep them in a gitignored `.dev.vars.production` file (same format as `.dev.vars`, but **without** `DEV_BYPASS_ACCESS`) and run `npx wrangler pages secret bulk .dev.vars.production`.

### Deploy

```bash
npm run deploy
```

To deploy on every push instead, connect the GitHub repository under **Workers & Pages → cynolycus-gallery → Settings → Builds**. Use build command `npm run build` and output directory `dist`.

### Custom domain

In **Workers & Pages → cynolycus-gallery → Custom domains**, add `gallery.cynolycus.net`. Cloudflare creates the DNS record automatically.

### Protect it with Cloudflare Access (required)

The API refuses every request until this is set up.

1. In **Zero Trust → Access → Applications**, add a **Self-hosted** application:
   - Public hostnames: `gallery.cynolycus.net`, plus `cynolycus-gallery.pages.dev` and `*.cynolycus-gallery.pages.dev` so the pages.dev and preview URLs are covered too.
   - Policy: **Allow**, with your email address(es) under *Include → Emails*.
2. Open the application's **Basic information / Overview** and copy the **Application Audience (AUD) Tag**.
3. Find your **team domain** under **Zero Trust → Settings → Team name and domain** (`https://<team>.cloudflareaccess.com`).
4. Add them as secrets, then redeploy (`npm run deploy`). Secrets take effect on the next deployment.

   ```bash
   npx wrangler pages secret put CF_ACCESS_TEAM_DOMAIN   # https://<team>.cloudflareaccess.com
   npx wrangler pages secret put CF_ACCESS_AUD           # the AUD tag
   npx wrangler pages secret put ALLOWED_EMAILS          # optional: comma-separated extra allow-list
   ```

5. Visit https://gallery.cynolycus.net. You should get the Access login first, then the gallery.

> Never set `DEV_BYPASS_ACCESS` in Cloudflare. It is ignored for any hostname other than localhost, but it doesn't belong in production.

Preview deployments (non-production branches) use the **Preview** environment. If you want previews to work, add the same secrets there in the dashboard (**Settings → Variables and Secrets**).

## Enable deleting

Google only lets a file's **owner** move it to trash. That holds even for an Editor, and in My Drive the service account is neither. So deleting uses a refresh token for your own Google account (the one that owns the gallery folder). It's optional: without it the Delete buttons stay disabled and everything else works.

1. In Google Cloud console, in the same project as the service account, open **Google Auth Platform**:
   - **Branding:** enter an app name and your email.
   - **Audience:** user type **External**, then **Publish app** so its status is *In production*. Refresh tokens for apps left in *Testing* stop working after 7 days. Google won't review an app only you use; you'll just see an "unverified app" warning when you sign in.
   - **Clients → Create client:** application type **Desktop app**.
2. Add the client's ID and secret to `.dev.vars`:

   ```bash
   GOOGLE_OAUTH_CLIENT_ID="....apps.googleusercontent.com"
   GOOGLE_OAUTH_CLIENT_SECRET="..."
   ```

3. Run `npm run google:authorize`. It opens a Google sign-in; sign in with the account that **owns** the gallery folder and allow Drive access (choose *Advanced → Go to …* on the unverified-app warning). The script checks that the account owns the folder and saves `GOOGLE_OAUTH_REFRESH_TOKEN` to `.dev.vars` without printing it. Restart `npm run dev`.
4. For production, copy the three values from `.dev.vars` into secrets, then redeploy:

   ```bash
   npx wrangler pages secret put GOOGLE_OAUTH_CLIENT_ID
   npx wrangler pages secret put GOOGLE_OAUTH_CLIENT_SECRET
   npx wrangler pages secret put GOOGLE_OAUTH_REFRESH_TOKEN
   ```

> The refresh token has full access to your Google Drive (Google has no trash-only scope). It is only ever used server-side, only for files inside the gallery folder (every request is checked against the root folder tree first), and only to set `trashed`. Still, treat it like a password. To revoke it, remove the app at https://myaccount.google.com/permissions, then run the script again if you want deleting back.

## API

All routes require a Cloudflare Access session. Errors are JSON: `{ "error": { "code", "message" } }`. `POST` routes take a JSON body and must come from the gallery's own origin.

| Route | Description |
| --- | --- |
| `/api/folders` | Every folder under the root, root first, depth-first with paths. Cached for 30 s per isolate. |
| `/api/images` | Images and videos with metadata. Query: `folder`, `recursive` (default `1`), `sort` = `newest`\|`oldest`\|`name`, `type` = `all`\|`image`\|`video`, `q` (filename search), `pageSize` (1–500, default 60), `cursor` (from `nextCursor`). |
| `/api/images/:id` | Original image, streamed. `?download=1` makes the browser download it. Supports Range and ETag. |
| `/api/thumbnails/:id` | Drive thumbnail proxy. `?size=` sets the longest edge (64–2048, default 512). Falls back to the original image while Drive is still generating the thumbnail. |
| `/api/videos/:id` | Video stream with HTTP Range passthrough for seeking. `?download=1` makes the browser download it. |
| `GET /api/settings` | `{ excludedFolderIds, settingsAvailable, canDelete }`: hidden folders, plus whether KV and deleting are configured. |
| `POST /api/settings/excluded-folders` | `{ folderId, excluded }`: hides or shows a folder (with its subfolders). The root can't be hidden. |
| `POST /api/files/star` | `{ ids, starred }`: stars or unstars up to 20 files. Returns per-file `results`. |
| `POST /api/files/trash` | `{ ids }`: moves up to 20 files to Google Drive trash. Needs [deleting enabled](#enable-deleting). |
| `POST /api/files/restore` | `{ ids }`: restores up to 20 files from the trash (used by Undo). |

`/api/images` also takes `starred=1` (only starred items). Hidden folders are left out of every listing except when that folder itself is the one being listed.

Notes:

- Drive's own `name contains` operator only matches word prefixes, so the server does filename search itself. It scans pages of results and resumes exactly where the previous page stopped.
- Drive's `starred = true` search only works when the query names exactly one parent folder. So starred views use the same server-side scan as search and filter on each file's `starred` flag, which Drive reports correctly.
- If the root has more than 40 folders, listing switches from a `'<id>' in parents` query to scanning everything the service account can see and filtering it to the root's folder tree. Keep the service account shared on only this folder for best performance.

## Troubleshooting

| Error code | Fix |
| --- | --- |
| `server_misconfigured` | A `GOOGLE_*` value is missing or malformed. For the private key, paste the full `private_key` string including the `BEGIN`/`END` lines. |
| `google_auth_failed` | Google rejected the credentials. Check that the email and key come from the same JSON file, that the key wasn't deleted, and that the Drive API is enabled. |
| `root_folder_unavailable` | Wrong folder ID, or the folder isn't shared with the service account's email. |
| `access_not_configured` | Set `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`, then redeploy. Locally, set `DEV_BYPASS_ACCESS="true"` and use `localhost`. |
| `unauthenticated` / `forbidden` | The request didn't come through Access, the session expired, or the AUD tag doesn't match the application. Reloading the page signs you in again. |
| "The API returned an unexpected response" | Only Vite is running. Use `npm run dev`, which starts Wrangler too. |
| New images show the full original as their thumbnail | Drive hasn't generated the thumbnail yet. The real one replaces it within a minute or two. |
| `delete_not_configured` | Deleting isn't enabled. Follow [Enable deleting](#enable-deleting). |
| `owner_auth_failed` | The owner refresh token was revoked or expired. This happens after 7 days if the OAuth app is still in *Testing*. Publish the app, then run `npm run google:authorize` again and update the production secret. |
| `insufficient_permissions` | Google refused to trash the file. The signed-in account doesn't own it (for example, a file someone else uploaded to the folder). |
| `settings_unavailable` | No KV namespace is bound as `GALLERY_KV`. Create one and put its id in `wrangler.jsonc` (see [Deploy](#3-deploy-to-cloudflare-pages)). |
| `cross_origin` | A `POST` came from another site, or a tool didn't send the gallery's `Origin`. Only the gallery's own pages can make changes. |
