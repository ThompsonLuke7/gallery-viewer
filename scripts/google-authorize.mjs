// One-time setup for deleting: signs in to the Google account that OWNS the gallery files and
// saves an OAuth refresh token to .dev.vars as GOOGLE_OAUTH_REFRESH_TOKEN.
// Google only lets a file's owner move it to trash, so the service account can't do this itself.
//
//   npm run google:authorize
//
// Needs GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET (a "Desktop app" OAuth client)
// in .dev.vars. See "Enable deleting" in README.md.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const DEV_VARS = fileURLToPath(new URL('../.dev.vars', import.meta.url));
const SCOPE = 'https://www.googleapis.com/auth/drive';
const TIMEOUT_MS = 5 * 60 * 1000;

const fileText = existsSync(DEV_VARS) ? readFileSync(DEV_VARS, 'utf8') : '';
const vars = fileText ? parseEnv(fileText) : {};
const clientId = (process.env.GOOGLE_OAUTH_CLIENT_ID ?? vars.GOOGLE_OAUTH_CLIENT_ID ?? '').trim();
const clientSecret = (process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? vars.GOOGLE_OAUTH_CLIENT_SECRET ?? '').trim();
const folderId = (vars.GOOGLE_DRIVE_FOLDER_ID ?? '').trim();

if (!clientId || !clientSecret) {
  const missing = [!clientId && 'GOOGLE_OAUTH_CLIENT_ID', !clientSecret && 'GOOGLE_OAUTH_CLIENT_SECRET'].filter(Boolean);
  // Point out near-misses such as GOOGLE_OAUTH_CLIENT_KEY or GOOGLE_CLIENT_SECRET.
  const lookalikes = Object.keys(vars).filter(
    (k) => /OAUTH|CLIENT_(ID|SECRET)/.test(k) && !['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_REFRESH_TOKEN'].includes(k),
  );
  console.error(`Missing ${missing.join(' and ')} in .dev.vars.${
    lookalikes.length ? `\nFound ${lookalikes.join(', ')} instead: rename it to the name above.` : ''
  }

1. Google Cloud console (same project as the service account) → Google Auth Platform:
   - Branding: fill in an app name and your email.
   - Audience: User type "External", then click "Publish app" (In production).
     Testing-mode refresh tokens expire after 7 days.
   - Clients: Create client → Application type "Desktop app".
2. Add the client ID and secret to .dev.vars:
     GOOGLE_OAUTH_CLIENT_ID="....apps.googleusercontent.com"
     GOOGLE_OAUTH_CLIENT_SECRET="..."
3. Run this script again.`);
  process.exit(1);
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash('sha256').update(verifier).digest());
const state = b64url(randomBytes(16));

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
  } catch {
    // The URL is printed as well.
  }
}

function upsertVar(text, key, value) {
  const line = `${key}="${value}"`;
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((l) => new RegExp(`^\\s*(export\\s+)?${key}\\s*=`).test(l));
  if (index !== -1) lines[index] = line;
  else {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push(line, '');
  }
  return lines.join(text.includes('\r\n') ? '\r\n' : '\n');
}

async function finish(code, redirectUri) {
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  });
  const token = await tokenRes.json();
  if (!tokenRes.ok || !token.refresh_token) {
    throw new Error(`Token exchange failed: ${token.error ?? tokenRes.status} ${token.error_description ?? ''}`);
  }
  if (!String(token.scope ?? '').split(' ').includes(SCOPE)) {
    throw new Error('Google did not grant full Drive access. Run again and allow access to Google Drive.');
  }

  const auth = { Authorization: `Bearer ${token.access_token}` };
  const about = await (await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: auth })).json();
  const email = about.user?.emailAddress ?? 'unknown account';

  let ownership = '';
  if (folderId) {
    const folder = await (
      await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=ownedByMe&supportsAllDrives=true`, { headers: auth })
    ).json();
    ownership = folder.error
      ? `\n⚠  ${email} can't see GOOGLE_DRIVE_FOLDER_ID. Sign in with the account that owns the gallery folder.`
      : folder.ownedByMe
        ? `\n✓ ${email} owns the gallery folder.`
        : `\n⚠  ${email} does not own the gallery folder. Deleting only works for files this account owns.`;
  }

  let text = existsSync(DEV_VARS) ? readFileSync(DEV_VARS, 'utf8') : '';
  if (!vars.GOOGLE_OAUTH_CLIENT_ID) text = upsertVar(text, 'GOOGLE_OAUTH_CLIENT_ID', clientId);
  if (!vars.GOOGLE_OAUTH_CLIENT_SECRET) text = upsertVar(text, 'GOOGLE_OAUTH_CLIENT_SECRET', clientSecret);
  text = upsertVar(text, 'GOOGLE_OAUTH_REFRESH_TOKEN', token.refresh_token);
  writeFileSync(DEV_VARS, text);

  console.log(`\nSigned in as ${email}.${ownership}
✓ Saved GOOGLE_OAUTH_REFRESH_TOKEN to .dev.vars. Restart \`npm run dev\` to enable deleting.

For production, add the same three values as secrets (copy them from .dev.vars):
  npx wrangler pages secret put GOOGLE_OAUTH_CLIENT_ID
  npx wrangler pages secret put GOOGLE_OAUTH_CLIENT_SECRET
  npx wrangler pages secret put GOOGLE_OAUTH_REFRESH_TOKEN`);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname !== '/') {
    res.writeHead(404).end();
    return;
  }
  const page = (title, message) =>
    `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;background:#0e0e10;color:#ececef;display:grid;place-items:center;height:90vh"><div><h2>${title}</h2><p>${message}</p></div>`;
  try {
    if (url.searchParams.get('state') !== state) throw new Error('State mismatch; start the script again.');
    const error = url.searchParams.get('error');
    if (error) throw new Error(`Google returned "${error}".`);
    const code = url.searchParams.get('code');
    if (!code) throw new Error('No authorization code in the response.');
    await finish(code, redirectUri);
    // Exit only once the page has been sent, or the browser may show a connection error.
    res
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
      .end(page('Done', 'Deleting is authorized. You can close this tab.'), () => process.exit(0));
  } catch (err) {
    console.error(`\n✗ ${err.message}`);
    res
      .writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
      .end(page('Authorization failed', 'See the terminal for details.'), () => process.exit(1));
  }
});

let redirectUri = '';
server.listen(0, '127.0.0.1', () => {
  redirectUri = `http://127.0.0.1:${server.address().port}`;
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  }).toString();

  console.log(`Sign in with the Google account that OWNS the gallery folder.
Opening your browser… if it doesn't open, visit:\n\n${authUrl}\n
If Google warns "Google hasn't verified this app", choose Advanced → Go to <app name>. It's your own app.`);
  openBrowser(authUrl.toString());
});

setTimeout(() => {
  console.error('\n✗ Timed out waiting for the Google sign-in.');
  process.exit(1);
}, TIMEOUT_MS).unref();
