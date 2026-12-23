/**
 * Administration (Phase 8): outside secret stores, Git environments, sharing per connection, the security check
 * and the brand an instance shows.
 */

/** Where an outside secret store lives (MVP item 47). */
export type SecretStoreKind = "vault" | "aws" | "azure" | "gcp" | "infisical" | "onepassword";

/** A secret field part of each kind: what it needs and which of it is secret. */
export const SECRET_STORE_KINDS: {
  kind: SecretStoreKind;
  name: string;
  /** Settings kept as they are. */
  fields: { key: string; label: string; placeholder?: string; optional?: boolean; options?: { value: string; label: string }[] }[];
  /** The one secret it signs in with. */
  secret: { label: string; multiline?: boolean };
  /** What a name in a reference means, shown beside the field. */
  names: string;
}[] = [
  {
    kind: "vault",
    name: "HashiCorp Vault",
    fields: [
      { key: "address", label: "Address", placeholder: "https://vault.example.com:8200" },
      { key: "mount", label: "KV v2 mount", placeholder: "secret", optional: true },
      { key: "namespace", label: "Namespace", optional: true },
      { key: "authMethod", label: "Sign in with", options: [{ value: "token", label: "Token" }, { value: "approle", label: "AppRole" }] },
      { key: "roleId", label: "Role ID", optional: true },
    ],
    secret: { label: "Token, or the AppRole's secret ID" },
    names: "path/to/secret#field",
  },
  {
    kind: "aws",
    name: "AWS Secrets Manager",
    fields: [
      { key: "region", label: "Region", placeholder: "eu-west-1" },
      { key: "accessKeyId", label: "Access key ID" },
    ],
    secret: { label: "Secret access key" },
    names: "secret-name#json-field",
  },
  {
    kind: "azure",
    name: "Azure Key Vault",
    fields: [
      { key: "vaultName", label: "Vault name", placeholder: "my-vault" },
      { key: "tenantId", label: "Tenant ID" },
      { key: "clientId", label: "Client ID" },
    ],
    secret: { label: "Client secret" },
    names: "secret-name",
  },
  {
    kind: "gcp",
    name: "Google Cloud Secret Manager",
    fields: [{ key: "projectId", label: "Project ID" }],
    secret: { label: "Service account key (JSON)", multiline: true },
    names: "secret-name#json-field",
  },
  {
    kind: "infisical",
    name: "Infisical",
    fields: [
      { key: "siteUrl", label: "Address", placeholder: "https://app.infisical.com", optional: true },
      { key: "projectId", label: "Project ID" },
      { key: "environment", label: "Environment", placeholder: "prod" },
      { key: "secretPath", label: "Folder", placeholder: "/", optional: true },
      { key: "clientId", label: "Machine identity client ID" },
    ],
    secret: { label: "Client secret" },
    names: "SECRET_NAME",
  },
  {
    kind: "onepassword",
    name: "1Password Connect",
    fields: [
      { key: "connectUrl", label: "Connect server address", placeholder: "http://op-connect:8080" },
      { key: "vaultId", label: "Vault ID" },
    ],
    secret: { label: "Connect token" },
    names: "Item title#field label",
  },
];

/** `{{secret:<store>.<name>}}` in a connection's or credential's secret value; `#field` picks a field. */
export const SECRET_STORE_REF = /\{\{secret:([a-z0-9][a-z0-9-]{0,39})\.([^}#\s]+)(?:#([^}\s]+))?\}\}/g;
export const secretStoreRef = (store: string, name: string, field?: string) => `{{secret:${store}.${name}${field ? `#${field}` : ""}}}`;

export interface SecretStoreDto {
  id: string;
  /** Used in references: `{{secret:<key>.<name>}}`. */
  key: string;
  name: string;
  kind: SecretStoreKind;
  config: Record<string, string>;
  hasSecret: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  /** Connections and credentials whose values point at it. */
  usedBy: number;
  /** Who may point a connection or credential at it: owners only, or editors too. */
  usableBy: "owners" | "editors";
  /** Whether the caller may reference it and list its names. */
  canUse: boolean;
  createdAt: string;
}

/** Who may use or change a connection (MVP item 49). */
export type ConnectionAccess = "org" | "restricted";
export type ShareLevel = "use" | "edit";
export interface ConnectionShareDto {
  kind: "user" | "workspace";
  id: string;
  name: string;
  level: ShareLevel;
}
export interface ConnectionSharingDto {
  access: ConnectionAccess;
  createdBy: { id: string; name: string } | null;
  shares: ConnectionShareDto[];
  /** Whether the caller may change the connection and its sharing. */
  canEdit: boolean;
}

/** The security check (MVP item 50). */
export type SecurityArea = "connections" | "credentials" | "triggers" | "tokens" | "members" | "workflows" | "instance";
export type SecuritySeverity = "high" | "medium" | "low";
export interface SecurityFindingDto {
  id: string;
  area: SecurityArea;
  severity: SecuritySeverity;
  title: string;
  /** What it is about: a connection, a token, a workspace's trigger. */
  subject: string;
  /** Why it matters and what to do, one or two sentences. */
  detail: string;
  /** Where to fix it in the app. */
  href: string | null;
}
export interface SecurityReportDto {
  at: string;
  findings: SecurityFindingDto[];
  counts: Record<SecuritySeverity, number>;
}

export const SECURITY_AREA_NAMES: Record<SecurityArea, string> = {
  connections: "Connections",
  credentials: "Saved credentials",
  triggers: "Triggers",
  tokens: "Access tokens",
  members: "Members",
  workflows: "Workflows",
  instance: "This server",
};

/** Git environments (MVP item 48). */
export interface GitSettingsDto {
  repoUrl: string | null;
  branch: string;
  authorName: string;
  authorEmail: string;
  hasToken: boolean;
  /** This instance takes changes from Git only: task types can't be edited here. */
  readOnly: boolean;
  lastPushAt: string | null;
  lastPullAt: string | null;
  lastCommit: string | null;
  /** Set when the server has no git command. */
  unavailable: string | null;
}
export interface GitChangeDto {
  path: string;
  /** What pushing would do to the file in the repository. */
  change: "added" | "changed" | "deleted";
}
export interface GitStatusDto {
  /** What this instance has that the branch doesn't. */
  outgoing: GitChangeDto[];
  /** What the branch has that this instance doesn't. */
  incoming: GitChangeDto[];
  commit: string | null;
}

/** The brand an instance shows (MVP item 52). */
export interface BrandDto {
  name: string;
  /** A data: URL or https URL, or null for the Ubyss mark. */
  logo: string | null;
  /** The accent, as #rrggbb; null keeps navy. */
  accent: string | null;
  /** Whether "Ubyss" shows anywhere (the sign-in footer, the about line). */
  poweredBy: boolean;
  /** Origins that may show this app in a frame. */
  embedOrigins: string[];
}
