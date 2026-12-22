/**
 * Server-side bindings. Locally these come from `.dev.vars`; in production set them with
 * `wrangler pages secret put <NAME>` (or the Cloudflare dashboard). None of them are ever
 * sent to the browser.
 */
export interface Env {
  /** `client_email` from the service account JSON key. */
  GOOGLE_CLIENT_EMAIL?: string;
  /** `private_key` from the service account JSON key (PKCS#8 PEM; literal "\n" escapes are fine). */
  GOOGLE_PRIVATE_KEY?: string;
  /** ID of the Drive folder that contains the gallery. Shared with the service account as Viewer. */
  GOOGLE_DRIVE_FOLDER_ID?: string;

  /** Cloudflare Access team domain, e.g. https://your-team.cloudflareaccess.com */
  CF_ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application protecting the site. */
  CF_ACCESS_AUD?: string;
  /** Optional comma-separated allow-list, checked in addition to the Access policy. */
  ALLOWED_EMAILS?: string;

  /**
   * Deleting: Google only lets a file's owner trash it, so deletes run as the folder owner via an
   * OAuth refresh token created once with `npm run google:authorize`. Optional; without these the
   * gallery works but Delete is disabled.
   */
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  GOOGLE_OAUTH_REFRESH_TOKEN?: string;

  /** KV namespace holding synced gallery settings (excluded folders). */
  GALLERY_KV?: KVNamespace;

  /** Local development only: "true" skips the Access check for localhost / 127.0.0.1 requests. */
  DEV_BYPASS_ACCESS?: string;
}
