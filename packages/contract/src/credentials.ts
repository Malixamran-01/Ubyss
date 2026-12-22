/**
 * Saved credentials: a key, a username and password, a header or an OAuth app, kept once for the organisation and
 * used by any number of connections. A connection's secret field holds a reference instead of the value, so a
 * rotated key reaches every connection that uses it.
 */

export type CredentialKind = "key" | "basic" | "header" | "oauth-app";

export interface CredentialPart {
  key: string;
  label: string;
  secret: boolean;
}

/** The parts each kind is made of. Secret parts are encrypted and never shown again. */
export const CREDENTIAL_PARTS: Record<CredentialKind, CredentialPart[]> = {
  key: [{ key: "key", label: "Key or token", secret: true }],
  basic: [
    { key: "username", label: "Username", secret: false },
    { key: "password", label: "Password", secret: true },
  ],
  header: [
    { key: "name", label: "Header name", secret: false },
    { key: "value", label: "Header value", secret: true },
  ],
  "oauth-app": [
    { key: "clientId", label: "Client ID", secret: false },
    { key: "clientSecret", label: "Client secret", secret: true },
  ],
};

export const CREDENTIAL_KIND_NAMES: Record<CredentialKind, string> = {
  key: "API key or token",
  basic: "Username and password",
  header: "Header",
  "oauth-app": "OAuth app",
};

/** A service a credential is for: who issued it, where it may be sent, and how to recognise a pasted key. */
export interface CredentialService {
  id: string;
  name: string;
  kind: CredentialKind;
  /** The service's own hosts. The credential may be sent only there, unless the person widens it. */
  hosts: string[];
  /** Where to get the key or register the app. */
  docs?: string;
  /** A pasted value that matches is taken to be this service's. Most specific first. */
  detect?: RegExp;
}

export const CREDENTIAL_SERVICES: CredentialService[] = [
  { id: "anthropic", name: "Anthropic", kind: "key", hosts: ["anthropic.com"], docs: "https://console.anthropic.com/settings/keys", detect: /^sk-ant-[A-Za-z0-9_-]{20,}$/ },
  { id: "openrouter", name: "OpenRouter", kind: "key", hosts: ["openrouter.ai"], docs: "https://openrouter.ai/settings/keys", detect: /^sk-or-(v1-)?[A-Za-z0-9]{20,}$/ },
  { id: "openai", name: "OpenAI", kind: "key", hosts: ["openai.com"], docs: "https://platform.openai.com/api-keys", detect: /^sk-(proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}$/ },
  { id: "groq", name: "Groq", kind: "key", hosts: ["groq.com"], docs: "https://console.groq.com/keys", detect: /^gsk_[A-Za-z0-9]{20,}$/ },
  { id: "xai", name: "xAI (Grok)", kind: "key", hosts: ["x.ai"], docs: "https://console.x.ai", detect: /^xai-[A-Za-z0-9]{20,}$/ },
  { id: "gemini", name: "Google Gemini", kind: "key", hosts: ["googleapis.com"], docs: "https://aistudio.google.com/apikey", detect: /^AIza[A-Za-z0-9_-]{30,}$/ },
  { id: "mistral", name: "Mistral", kind: "key", hosts: ["mistral.ai"], docs: "https://console.mistral.ai/api-keys" },
  { id: "deepseek", name: "DeepSeek", kind: "key", hosts: ["deepseek.com"], docs: "https://platform.deepseek.com/api_keys" },
  { id: "elevenlabs", name: "ElevenLabs", kind: "key", hosts: ["elevenlabs.io"], docs: "https://elevenlabs.io/app/settings/api-keys", detect: /^sk_[a-f0-9]{40,}$/ },
  { id: "deepgram", name: "Deepgram", kind: "key", hosts: ["deepgram.com"], docs: "https://console.deepgram.com" },
  { id: "github", name: "GitHub", kind: "key", hosts: ["github.com"], docs: "https://github.com/settings/tokens", detect: /^(ghp_|github_pat_|gho_|ghs_)[A-Za-z0-9_]{20,}$/ },
  { id: "slack", name: "Slack bot", kind: "key", hosts: ["slack.com"], docs: "https://api.slack.com/apps", detect: /^xox[bp]-[A-Za-z0-9-]{20,}$/ },
  { id: "telegram", name: "Telegram bot", kind: "key", hosts: ["telegram.org"], docs: "https://t.me/BotFather", detect: /^\d{6,12}:[A-Za-z0-9_-]{30,}$/ },
  { id: "stripe", name: "Stripe", kind: "key", hosts: ["stripe.com"], docs: "https://dashboard.stripe.com/apikeys", detect: /^(sk|rk)_(live|test)_[A-Za-z0-9]{16,}$/ },
  { id: "sendgrid", name: "SendGrid", kind: "key", hosts: ["sendgrid.com"], docs: "https://app.sendgrid.com/settings/api_keys", detect: /^SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}$/ },
  { id: "resend", name: "Resend", kind: "key", hosts: ["resend.com"], docs: "https://resend.com/api-keys", detect: /^re_[A-Za-z0-9_]{16,}$/ },
  { id: "notion", name: "Notion", kind: "key", hosts: ["notion.com"], docs: "https://www.notion.so/profile/integrations", detect: /^(ntn_|secret_)[A-Za-z0-9]{30,}$/ },
  { id: "airtable", name: "Airtable", kind: "key", hosts: ["airtable.com"], docs: "https://airtable.com/create/tokens", detect: /^pat[A-Za-z0-9]{14}\.[a-f0-9]{40,}$/ },
  { id: "linear", name: "Linear", kind: "key", hosts: ["linear.app"], docs: "https://linear.app/settings/api", detect: /^lin_api_[A-Za-z0-9]{30,}$/ },
  { id: "hubspot", name: "HubSpot", kind: "key", hosts: ["hubapi.com", "hubspot.com"], docs: "https://developers.hubspot.com/docs/api/private-apps", detect: /^pat-(na|eu)\d-[a-f0-9-]{30,}$/ },
  { id: "huggingface", name: "Hugging Face", kind: "key", hosts: ["huggingface.co"], docs: "https://huggingface.co/settings/tokens", detect: /^hf_[A-Za-z0-9]{30,}$/ },
  { id: "twilio", name: "Twilio", kind: "basic", hosts: ["twilio.com"], docs: "https://console.twilio.com" },
  { id: "mailchimp", name: "Mailchimp", kind: "key", hosts: ["api.mailchimp.com"], docs: "https://mailchimp.com/help/about-api-keys/", detect: /^[a-f0-9]{32}-us\d{1,2}$/ },
  { id: "google-oauth", name: "Google OAuth app", kind: "oauth-app", hosts: ["google.com", "googleapis.com"], docs: "https://console.cloud.google.com/apis/credentials" },
  { id: "microsoft-oauth", name: "Microsoft OAuth app", kind: "oauth-app", hosts: ["microsoftonline.com", "microsoft.com"], docs: "https://entra.microsoft.com" },
  { id: "github-oauth", name: "GitHub OAuth app", kind: "oauth-app", hosts: ["github.com"], docs: "https://github.com/settings/developers" },
];

/** Which service a pasted value belongs to, if it can tell. */
export function detectCredential(value: string): CredentialService | null {
  const v = value.trim();
  if (v.length < 16 || /\s/.test(v)) return null;
  return CREDENTIAL_SERVICES.find((s) => s.detect?.test(v)) ?? null;
}

/** A secret field's value that points at a saved credential: `{{credential:<id>.<part>}}`. */
export const CREDENTIAL_REF = /^\{\{credential:([0-9a-f-]{36})\.([A-Za-z]+)\}\}$/;
export const credentialRef = (id: string, part: string) => `{{credential:${id}.${part}}}`;

/** Whether a host may receive a credential limited to these hosts ("*" any; "x.com" also covers its subdomains). */
export function hostAllowed(host: string, allowed: string[] | null): boolean {
  if (!allowed) return true;
  const h = host.toLowerCase().replace(/^\*\./, "");
  return allowed.some((a) => {
    const p = a.toLowerCase().trim().replace(/^\*\./, "");
    return p === "*" || h === p || h.endsWith(`.${p}`);
  });
}

export interface CredentialDto {
  id: string;
  name: string;
  kind: CredentialKind;
  /** A known service (CREDENTIAL_SERVICES), or null for one of your own. */
  service: string | null;
  /** Non-secret parts, as entered (a username, a client ID, a header name). */
  config: Record<string, string>;
  /** Which secret parts are set. Their values are never returned. */
  secretParts: string[];
  /** Hosts it may be sent to; null for any. */
  allowedHosts: string[] | null;
  usedBy: { id: string; name: string }[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
