/**
 * Ready-made credential types for the REST API module (MVP item 36): a service's address, how requests are signed,
 * and its OAuth sign-in, so connecting it is a choice and a sign-in, not a page of settings. Values a connection
 * sets itself always win over the preset.
 */
export interface HttpPreset {
  id: string;
  name: string;
  baseUrl: string;
  authType: "bearer" | "header" | "basic" | "query" | "oauth2" | "path";
  authName?: string;
  authPrefix?: string;
  headers?: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  scopes?: string;
  /** How the token endpoint wants the client's secret. */
  tokenAuth?: "post" | "basic";
  /** Where to register the app, or find the key. */
  docs: string;
}

const G = { authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token" };
const MS = { authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token" };

export const HTTP_PRESETS: HttpPreset[] = [
  // Sign in with OAuth
  { id: "github", name: "GitHub", baseUrl: "https://api.github.com", authType: "oauth2", headers: "Accept: application/vnd.github+json", authorizeUrl: "https://github.com/login/oauth/authorize", tokenUrl: "https://github.com/login/oauth/access_token", scopes: "repo read:user", docs: "https://github.com/settings/developers" },
  { id: "notion", name: "Notion", baseUrl: "https://api.notion.com/v1", authType: "oauth2", headers: "Notion-Version: 2022-06-28", authorizeUrl: "https://api.notion.com/v1/oauth/authorize?owner=user", tokenUrl: "https://api.notion.com/v1/oauth/token", tokenAuth: "basic", docs: "https://www.notion.so/profile/integrations" },
  { id: "hubspot", name: "HubSpot", baseUrl: "https://api.hubapi.com", authType: "oauth2", authorizeUrl: "https://app.hubspot.com/oauth/authorize", tokenUrl: "https://api.hubapi.com/oauth/v1/token", scopes: "oauth crm.objects.contacts.read crm.objects.contacts.write crm.objects.deals.read", docs: "https://developers.hubspot.com/docs/api/oauth-quickstart-guide" },
  { id: "airtable", name: "Airtable", baseUrl: "https://api.airtable.com/v0", authType: "oauth2", authorizeUrl: "https://airtable.com/oauth2/v1/authorize", tokenUrl: "https://airtable.com/oauth2/v1/token", scopes: "data.records:read data.records:write schema.bases:read", tokenAuth: "basic", docs: "https://airtable.com/create/oauth" },
  { id: "linear", name: "Linear", baseUrl: "https://api.linear.app", authType: "oauth2", authorizeUrl: "https://linear.app/oauth/authorize", tokenUrl: "https://api.linear.app/oauth/token", scopes: "read write", docs: "https://linear.app/settings/api/applications/new" },
  { id: "asana", name: "Asana", baseUrl: "https://app.asana.com/api/1.0", authType: "oauth2", authorizeUrl: "https://app.asana.com/-/oauth_authorize", tokenUrl: "https://app.asana.com/-/oauth_token", scopes: "default", docs: "https://app.asana.com/0/my-apps" },
  { id: "microsoft-graph", name: "Microsoft 365 (Graph)", baseUrl: "https://graph.microsoft.com/v1.0", authType: "oauth2", ...MS, scopes: "offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite Files.ReadWrite", docs: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" },
  { id: "google-calendar", name: "Google Calendar", baseUrl: "https://www.googleapis.com/calendar/v3", authType: "oauth2", ...G, scopes: "https://www.googleapis.com/auth/calendar.events", docs: "https://console.cloud.google.com/apis/credentials" },
  { id: "google-sheets-write", name: "Google Sheets (read and write)", baseUrl: "https://sheets.googleapis.com/v4", authType: "oauth2", ...G, scopes: "https://www.googleapis.com/auth/spreadsheets", docs: "https://console.cloud.google.com/apis/credentials" },
  { id: "google-docs", name: "Google Docs", baseUrl: "https://docs.googleapis.com/v1", authType: "oauth2", ...G, scopes: "https://www.googleapis.com/auth/documents", docs: "https://console.cloud.google.com/apis/credentials" },
  { id: "youtube", name: "YouTube", baseUrl: "https://www.googleapis.com/youtube/v3", authType: "oauth2", ...G, scopes: "https://www.googleapis.com/auth/youtube", docs: "https://console.cloud.google.com/apis/credentials" },
  { id: "zoom", name: "Zoom", baseUrl: "https://api.zoom.us/v2", authType: "oauth2", authorizeUrl: "https://zoom.us/oauth/authorize", tokenUrl: "https://zoom.us/oauth/token", tokenAuth: "basic", docs: "https://marketplace.zoom.us/develop/create" },
  { id: "discord", name: "Discord", baseUrl: "https://discord.com/api/v10", authType: "oauth2", authorizeUrl: "https://discord.com/oauth2/authorize", tokenUrl: "https://discord.com/api/oauth2/token", scopes: "identify guilds", docs: "https://discord.com/developers/applications" },
  { id: "spotify", name: "Spotify", baseUrl: "https://api.spotify.com/v1", authType: "oauth2", authorizeUrl: "https://accounts.spotify.com/authorize", tokenUrl: "https://accounts.spotify.com/api/token", scopes: "playlist-read-private playlist-modify-private", tokenAuth: "basic", docs: "https://developer.spotify.com/dashboard" },
  { id: "salesforce", name: "Salesforce", baseUrl: "https://login.salesforce.com/services/data/v61.0", authType: "oauth2", authorizeUrl: "https://login.salesforce.com/services/oauth2/authorize", tokenUrl: "https://login.salesforce.com/services/oauth2/token", scopes: "api refresh_token", docs: "https://help.salesforce.com/s/articleView?id=sf.connected_app_create.htm" },
  // An API key
  { id: "stripe", name: "Stripe", baseUrl: "https://api.stripe.com/v1", authType: "bearer", docs: "https://dashboard.stripe.com/apikeys" },
  { id: "openai", name: "OpenAI API", baseUrl: "https://api.openai.com/v1", authType: "bearer", docs: "https://platform.openai.com/api-keys" },
  { id: "sendgrid", name: "SendGrid", baseUrl: "https://api.sendgrid.com/v3", authType: "bearer", docs: "https://app.sendgrid.com/settings/api_keys" },
  { id: "resend", name: "Resend", baseUrl: "https://api.resend.com", authType: "bearer", docs: "https://resend.com/api-keys" },
  { id: "twilio", name: "Twilio", baseUrl: "https://api.twilio.com/2010-04-01", authType: "basic", docs: "https://console.twilio.com" },
  { id: "airtable-token", name: "Airtable (personal token)", baseUrl: "https://api.airtable.com/v0", authType: "bearer", docs: "https://airtable.com/create/tokens" },
  { id: "notion-token", name: "Notion (internal integration)", baseUrl: "https://api.notion.com/v1", authType: "bearer", headers: "Notion-Version: 2022-06-28", docs: "https://www.notion.so/profile/integrations" },
  { id: "clickup", name: "ClickUp", baseUrl: "https://api.clickup.com/api/v2", authType: "header", authName: "Authorization", docs: "https://app.clickup.com/settings/apps" },
  { id: "mailchimp", name: "Mailchimp", baseUrl: "https://us1.api.mailchimp.com/3.0", authType: "basic", docs: "https://mailchimp.com/help/about-api-keys/" },
  { id: "shopify", name: "Shopify (admin token)", baseUrl: "https://your-shop.myshopify.com/admin/api/2025-01", authType: "header", authName: "X-Shopify-Access-Token", docs: "https://help.shopify.com/en/manual/apps/app-types/custom-apps" },
  { id: "telegram-bot-api", name: "Telegram Bot API", baseUrl: "https://api.telegram.org/bot{token}", authType: "path", docs: "https://t.me/BotFather" },
];

/** A connection's settings with its preset's values under them: what it sets itself wins. */
export function withHttpPreset(config: Record<string, unknown>): Record<string, unknown> {
  const preset = HTTP_PRESETS.find((p) => p.id === config.preset);
  if (!preset) return config;
  const filled: Record<string, unknown> = { ...config };
  for (const key of ["baseUrl", "authType", "authName", "authPrefix", "headers", "authorizeUrl", "tokenUrl", "scopes"] as const) {
    const own = config[key];
    if ((own === undefined || own === null || own === "" || (key === "authType" && own === "auto")) && preset[key] !== undefined) filled[key] = preset[key];
  }
  return filled;
}
