/** Evaluation shapes (MVP item 39), as the server sends them. */
export type EvalScorer =
  | { kind: "equals" | "contains"; caseSensitive?: boolean }
  | { kind: "pattern" }
  | { kind: "json"; field: string }
  | { kind: "judge"; connectionId: string; model: string; criteria?: string };
export interface EvalSetInput { taskTypeId: string; name: string; scorer: EvalScorer; rows: { brief: Record<string, string>; expected: string }[] }
export interface EvalSet { id: string; taskTypeId: string; name: string; scorer: EvalScorer; rows: { id: string; brief: Record<string, string>; expected: string }[]; updatedAt: string }
export interface EvalRun {
  id: string; setId: string; target: "saved" | "draft"; scorer: EvalScorer; status: "running" | "done"; score: number | null; scored: number; total: number; costUsd: number; createdAt: string; finishedAt: string | null;
  results: { rowId: string; runId: string | null; status: "running" | "scored" | "failed"; output: string | null; score: number | null; reason: string | null }[];
}
import type { InputField, PhonePairingDto, RemoteAccessDto, StepSettingDto, StepSettingsInput } from "@ubyss/contract";
import type { BrandDto, ConnectionSharingDto, GitSettingsDto, GitStatusDto, SecretStoreDto, SecretStoreKind, SecurityReportDto } from "@ubyss/contract";
import type { SpeechChoice, CredentialDto, CredentialKind, LogStreamConfig, LogStreamDto, LogStreamEvents, LogStreamKind, OrgRunSettingsDto, TaskTypeInsightsDto, TaskTypeRunSettings } from "@ubyss/contract";
import type {
  CodeSampleDto,
  CodeTryBody,
  CodeTryDto,
  FileDto,
  FileLinkDto,
  VariableDto,
  VariableInput,
  FeedbackDto,
  PasswordResetLinkDto,
  InboxCountsDto,
  TaskTotalsDto,
  LocalSpeechDto,
  SearchResultsDto,
  Decider,
  AuthStateDto,
  InviteDto,
  MeDto,
  MfaChallengeDto,
  PasskeyDto,
  SecurityDto,
  TotpSetupDto,
  MemberDto,
  PermissionName,
  RoleName,
  TokenDto,
  WorkspaceMemberDto,
  ConnectionDto,
  ConnectionTestDto,
  EstimateDto,
  Effort,
  PlanDto,
  OutputRating,
  TaskPlanInput,
  InboxItemDto,
  ModelInfo,
  ToolInfo,
  KnowledgeSource,
  ModuleDto,
  RunDetailDto,
  RunSummaryDto,
  BuilderAnswers,
  CallTargetDto,
  SsoSettingsDto,
  AgentSkill,
  WorkflowInfo,
  RoleInput,
  Step,
  TaskTypeInput,
  TemplateDto,
  AlertLevel,
  NotificationPrefsDto,
  NotificationSettingsDto,
  WorkspaceDetailDto,
  WorkspaceStorageDto,
  TaskTypeVersionDto,
  TaskTypeVersionDetailDto,
  TaskTypeFile,
  GalleryEntryDto,
  WorkspaceDto,
  TraceDto,
  UsageInsightsDto,
  AuditPageDto,
  ExecutionMapDto,
  MapLine,
  MapLineTasksDto,
  TriggerDto,
  TriggerInput,
  ChannelDto,
  ChannelInput,
  ChannelMessageDto,
  ChannelSetupDto,
  TriggerSchedule,
  TriggerFilter,
  TriggerOptions,
  TriggerEventDto,
  TriggerTestDto,
  TriggerSourceDto,
  PolicyEffect,
  PolicyRuleDto,
  WorkspacePoliciesDto,
  PluginDto,
  PluginPageDto,
  CustomPluginInput,
  LocalModelsDto,
  LocalBenchmarkDto,
  LocalHardwareDto,
  HubSuggestionsDto,
  LocalModelSettings,
  LocalFitDto,
  LocalRunningDto,
  HubModelDto,
  HubRepoDto,
  LocalDownloadDto,
  RunnerStatusDto,
  PublicFormDto,
  FormSentDto,
  AskView,
  PublicChatDto,
  ChatMessageDto,
} from "@ubyss/contract";

/** A paired Local Bridge device (SRS 8.8), with whether it is connected now. */
export interface DeviceDto {
  id: string;
  name: string;
  userId: string;
  createdAt: string;
  lastSeenAt: string | null;
  online: boolean;
  targets: { name: string; kind: string }[];
}

export class ApiError extends Error {
  readonly status: number;
  readonly errors: string[];

  constructor(message: string, status: number, errors: string[]) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

/** Called when a request finds the session gone, so the app can show sign-in. */
let onSignedOut: () => void = () => {};
export const setSignedOutHandler = (fn: () => void) => {
  onSignedOut = fn;
};

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(path, {
    method,
    ...(signal ? { signal } : {}),
    credentials: "same-origin",
    // Browser writes must carry this header; cross-site forms cannot (SEC-001).
    headers: {
      "x-requested-with": "ubyss",
      ...(body !== undefined ? { "content-type": body instanceof Blob ? body.type : "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: body instanceof Blob ? body : JSON.stringify(body) } : {}),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (res.status === 401 && !path.startsWith("/v1/auth/")) onSignedOut();
  if (!res.ok) {
    const errors: string[] =
      data?.errors ?? (data?.detail ? [data.detail] : []);
    throw new ApiError(data?.title ?? res.statusText, res.status, errors);
  }
  return data as T;
}

/** Page sizes for the lists that grow without end: the inbox, and a workspace's finished tasks. */
export const INBOX_PAGE = 40;
export const TASK_PAGE = 50;
/** A trigger's event log is read this many events at a time. */
export const EVENT_PAGE = 50;
/** Where a newest-first list continues: the last shown item's time and id (the server's list cursor). */
export const cursorOf = (item: { createdAt: string; id: string }) => `${item.createdAt}|${item.id}`;

export const api = {
  // Accounts
  billing: () => request<import("@ubyss/contract").BillingView>("GET","/v1/org/billing"),
  bill: (body:unknown) => request<import("@ubyss/contract").BillingResult>("POST","/v1/org/billing",body),
  planUsage: () => request<import("@ubyss/contract").PlanUsageDto>("GET","/v1/org/plan"),
  reconcilePlan: () => request<{restored:number}>("POST","/v1/org/plan/reconcile",{}),
  signupCode: (email:string,invite?:string) => request<{ok:boolean}>("POST","/v1/auth/signup/code",{email,invite}),
  signup: (body:{email:string;name:string;orgName:string;password:string;code:string}) => request<MeDto>("POST","/v1/auth/signup",body),
  authState: () => request<AuthStateDto>("GET", "/v1/auth/state"),
  setup: (body: {
    name: string;
    email: string;
    password: string;
    orgName?: string;
    setupCode?: string;
  }) => request<MeDto>("POST", "/v1/auth/setup", body),
  /** A session, or a second step when the account has two-factor on (ACC-002). */
  signIn: (body: { email: string; password: string }) =>
    request<MeDto | { mfaRequired: MfaChallengeDto }>(
      "POST",
      "/v1/auth/sign-in",
      body,
    ),
  completeSignIn: (body: {
    ticket: string;
    code?: string;
    recoveryCode?: string;
    passkey?: unknown;
  }) => request<MeDto>("POST", "/v1/auth/mfa", body),
  passkeySignInOptions: () =>
    request<{ challengeId: string; options: unknown }>(
      "POST",
      "/v1/auth/passkey/options",
      {},
    ),
  passkeySignIn: (body: { challengeId: string; response: unknown }) =>
    request<MeDto>("POST", "/v1/auth/passkey", body),
  security: () => request<SecurityDto>("GET", "/v1/me/security"),
  totpSetup: () => request<TotpSetupDto>("POST", "/v1/me/totp/setup", {}),
  totpEnable: (code: string) =>
    request<{ recoveryCodes: string[] }>("POST", "/v1/me/totp/enable", {
      code,
    }),
  totpDisable: (body: { code?: string; recoveryCode?: string }) =>
    request<void>("POST", "/v1/me/totp/disable", body),
  newRecoveryCodes: (code: string) =>
    request<{ recoveryCodes: string[] }>("POST", "/v1/me/recovery-codes", {
      code,
    }),
  passkeyOptions: () =>
    request<{ challengeId: string; options: unknown }>(
      "POST",
      "/v1/me/passkeys/options",
      {},
    ),
  addPasskey: (body: {
    challengeId: string;
    response: unknown;
    name?: string;
  }) => request<PasskeyDto>("POST", "/v1/me/passkeys", body),
  renamePasskey: (id: string, name: string) =>
    request<PasskeyDto>("PATCH", `/v1/me/passkeys/${encodeURIComponent(id)}`, {
      name,
    }),
  removePasskey: (id: string) =>
    request<void>("DELETE", `/v1/me/passkeys/${encodeURIComponent(id)}`),
  signOut: () => request<void>("POST", "/v1/auth/sign-out"),
  /** An agent's request to connect, by the code it shows, and the answer to it (RFC 8628). */
  deviceRequest: (code: string) =>
    request<{ clientName: string; scopes: { scope: PermissionName; allowed: boolean }[]; expiresAt: string; tokenDays: number }>(
      "GET",
      `/v1/device/${encodeURIComponent(code)}`,
    ),
  decideDevice: (code: string, body: { allow: boolean; scopes: string[] }) =>
    request<void>("POST", `/v1/device/${encodeURIComponent(code)}`, body),
  /** Emails a reset link; the answer is the same whether or not the address has an account (ACC-007). */
  requestPasswordReset: (email: string) => request<{ sent: true }>("POST", "/v1/auth/password-reset", { email }),
  checkPasswordReset: (token: string) => request<{ email: string }>("GET", `/v1/auth/password-reset/${encodeURIComponent(token)}`),
  completePasswordReset: (token: string, password: string) =>
    request<{ email: string }>("POST", `/v1/auth/password-reset/${encodeURIComponent(token)}`, { password }),
  memberPasswordReset: (userId: string) => request<PasswordResetLinkDto>("POST", `/v1/org/members/${userId}/password-reset`),
  /** Feedback and caught errors (ACC-008). */
  sendFeedback: (body: { message: string; page?: string | null; detail?: Record<string, string | number | boolean> }) =>
    request<{ id: string }>("POST", "/v1/feedback", body),
  reportError: (body: { message: string; stack?: string; page?: string; detail?: Record<string, string | number | boolean> }) =>
    request<{ ok: true }>("POST", "/v1/feedback/errors", body),
  feedback: (opts: { kind?: "feedback" | "errors"; all?: boolean; before?: string }) =>
    request<FeedbackDto[]>("GET", `/v1/feedback?${new URLSearchParams({ limit: "50", ...(opts.kind ? { kind: opts.kind } : {}), ...(opts.all ? { all: "true" } : {}), ...(opts.before ? { before: opts.before } : {}) })}`),
  resolveFeedback: (id: string, resolved: boolean) => request<void>("PATCH", `/v1/feedback/${id}`, { resolved }),
  /** Variables (MVP item 5): the organisation's, or a workspace's with the organisation's it can read. */
  store: (id: string, table: string) => request<{ result: { key: string; value: unknown }[] }>("GET", "/v1/workspaces/" + id + "/store/" + encodeURIComponent(table)),
  changeRecord: (id: string, table: string, body: { operation: "set" | "delete"; key: string; value?: unknown }) =>
    request("POST", "/v1/workspaces/" + id + "/store/" + encodeURIComponent(table), body),
  variables: (workspaceId?: string) => request<VariableDto[]>("GET", workspaceId ? `/v1/workspaces/${workspaceId}/variables` : "/v1/variables"),
  setVariable: (workspaceId: string | undefined, key: string, body: VariableInput) =>
    request<VariableDto>("PUT", `${workspaceId ? `/v1/workspaces/${workspaceId}` : "/v1"}/variables/${encodeURIComponent(key)}`, body),
  removeVariable: (workspaceId: string | undefined, key: string) =>
    request<void>("DELETE", `${workspaceId ? `/v1/workspaces/${workspaceId}` : "/v1"}/variables/${encodeURIComponent(key)}`),
  /** Trying a code step on sample data (the latest task's, editable), without starting a task. */
  codeSample: (workspaceId: string, taskType: string, runId?: string) =>
    request<CodeSampleDto>("GET", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(taskType)}/sample${runId ? `?runId=${encodeURIComponent(runId)}` : ""}`),
  /** Test the draft (MVP item 21): a real task from it, stopping after `until`, with pins standing in for steps. */
  testTaskType: (workspaceId: string, taskType: string, body: { brief: Record<string, string>; until?: string }) =>
    request<RunDetailDto>("POST", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(taskType)}/test`, body),
  // Live choices for a typed tool field (MVP item 35).
  stepSettings: (workspaceId: string, taskTypeKey: string) =>
    request<StepSettingDto[]>("GET", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(taskTypeKey)}/settings`),
  stepSettingOptions: (workspaceId: string, taskTypeKey: string, step: string, arg: string) =>
    request<{ value: string; label: string }[]>("POST", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(taskTypeKey)}/settings/options`, { step, arg }),
  fieldOptions: (workspaceId: string, from: NonNullable<InputField["optionsFrom"]>) =>
    request<{ value: string; label: string }[]>("POST", `/v1/workspaces/${workspaceId}/field-options`, from),
  toolOptions: (connectionId: string, tool: string, field: string, values: Record<string, string>) =>
    request<{ value: string; label: string }[]>("POST", `/v1/connections/${connectionId}/tools/${encodeURIComponent(tool)}/options`, { field, values }),
  // Embedded chats (MVP item 30): public, the address is the permission; a conversation also needs its secret.
  chat: (token: string) => request<PublicChatDto>("GET", `/v1/chats/${encodeURIComponent(token)}`),
  openChat: (token: string) => request<{ sessionId: string; secret: string }>("POST", `/v1/chats/${encodeURIComponent(token)}/sessions`, {}),
  chatMessages: (token: string, sessionId: string, secret: string) =>
    request<ChatMessageDto[]>("GET", `/v1/chats/${encodeURIComponent(token)}/sessions/${sessionId}/messages`, undefined, { "x-chat-secret": secret }),
  sendChat: (token: string, sessionId: string, secret: string, text: string) =>
    request<ChatMessageDto[]>("POST", `/v1/chats/${encodeURIComponent(token)}/sessions/${sessionId}/messages`, { text }, { "x-chat-secret": secret }),
  // Ask steps' reply page (MVP item 31): public, the link is the permission.
  ask: (token: string) => request<AskView>("GET", `/v1/asks/${encodeURIComponent(token)}`),
  answerAsk: (token: string, body: { answer?: string; answers?: Record<string, string> }) => request<void>("POST", `/v1/asks/${encodeURIComponent(token)}`, body),
  // Hosted forms (MVP item 29): public, the address is the permission.
  form: (token: string) => request<PublicFormDto>("GET", `/v1/forms/${encodeURIComponent(token)}`),
  sendForm: (token: string, answers: Record<string, string>) => request<FormSentDto>("POST", `/v1/forms/${encodeURIComponent(token)}`, { answers }),
  formUpload: (token: string, file: File) =>
    request<{ link: string }>("POST", `/v1/forms/${encodeURIComponent(token)}/files?name=${encodeURIComponent(file.name)}`, file.type ? file : new Blob([file], { type: "application/octet-stream" })),
  /** A file for a brief's file field; the task that uses it keeps it. */
  uploadFile: (workspaceId: string, file: File) =>
    request<FileDto>("POST", `/v1/workspaces/${workspaceId}/files?name=${encodeURIComponent(file.name)}`, file.type ? file : new Blob([file], { type: "application/octet-stream" })),
  tryCode: (workspaceId: string, body: CodeTryBody) => request<CodeTryDto>("POST", `/v1/workspaces/${workspaceId}/code/try`, body),
  inviteInfo: (token: string) =>
    request<{ orgName: string; role: RoleName; email: string | null }>(
      "GET",
      `/v1/auth/invites/${encodeURIComponent(token)}`,
    ),
  acceptInvite: (
    token: string,
    body: { name?: string; email?: string; password?: string; code?: string },
  ) =>
    request<MeDto>(
      "POST",
      `/v1/auth/invites/${encodeURIComponent(token)}/accept`,
      body,
    ),
  me: () => request<MeDto>("GET", "/v1/me"),
  updateMe: (body: { name: string }) => request<MeDto>("PATCH", "/v1/me", body),
  changePassword: (body: { current?: string; next: string }) =>
    request<void>("POST", "/v1/me/password", body),
  switchOrg: (orgId: string) =>
    request<MeDto>("POST", "/v1/auth/switch-org", { orgId }),
  createOrg: (name: string) =>
    request<{ id: string; name: string }>("POST", "/v1/orgs", { name }),
  members: () => request<MemberDto[]>("GET", "/v1/org/members"),
  sso: () => request<SsoSettingsDto>("GET", "/v1/org/sso"),
  setMemberRole: (userId: string, role: RoleName) =>
    request<MemberDto[]>("PATCH", `/v1/org/members/${userId}`, { role }),
  removeMember: (userId: string) =>
    request<void>("DELETE", `/v1/org/members/${userId}`),
  invites: () => request<InviteDto[]>("GET", "/v1/org/invites"),
  createInvite: (body: { email?: string | null; role: RoleName }) =>
    request<{ invite: InviteDto; link: string }>(
      "POST",
      "/v1/org/invites",
      body,
    ),
  revokeInvite: (id: string) =>
    request<void>("DELETE", `/v1/org/invites/${id}`),
  workspaceMembers: (workspaceId: string) =>
    request<WorkspaceMemberDto[]>(
      "GET",
      `/v1/workspaces/${workspaceId}/members`,
    ),
  setWorkspaceRole: (
    workspaceId: string,
    userId: string,
    role: RoleName | null,
  ) =>
    request<WorkspaceMemberDto[]>(
      "PUT",
      `/v1/workspaces/${workspaceId}/members/${userId}`,
      { role },
    ),
  tokens: () => request<TokenDto[]>("GET", "/v1/tokens"),
  createToken: (body: {
    name: string;
    scopes: PermissionName[];
    expiresInDays?: number | null;
  }) => request<{ token: string; info: TokenDto }>("POST", "/v1/tokens", body),
  revokeToken: (id: string) => request<void>("DELETE", `/v1/tokens/${id}`),

  modules: () => request<ModuleDto[]>("GET", "/v1/modules"),
  templates: () => request<TemplateDto[]>("GET", "/v1/templates"),
  // Saved credentials, used by connections through references.
  credentials: () => request<CredentialDto[]>("GET", "/v1/credentials"),
  createCredential: (body: { name: string; kind: CredentialKind; service: string | null; values: Record<string, string>; allowedHosts: string[] | null }) =>
    request<CredentialDto>("POST", "/v1/credentials", body),
  updateCredential: (id: string, body: { name?: string; values?: Record<string, string>; allowedHosts?: string[] | null }) =>
    request<CredentialDto>("PATCH", `/v1/credentials/${id}`, body),
  deleteCredential: (id: string) => request<void>("DELETE", `/v1/credentials/${id}`),
  // The module marketplace (MVP item 41).
  marketplace: () =>
    request<{
      configured: boolean;
      enabled: boolean;
      signedBy: string | null;
      issuedAt: string | null;
      modules: { id: string; name: string; version: string; description: string; publisher: string; ports: string[]; homepage?: string; installedVersion: string | null; verified: boolean }[];
    }>("GET", "/v1/marketplace"),
  inspectMarket: (id: string) => request<{ module: ModuleDto; replaces: string | null; blocked: string | null }>("POST", `/v1/marketplace/${id}/inspect`),
  installMarket: (id: string) => request<ModuleDto>("POST", `/v1/marketplace/${id}/install`),
  // Modules installed from the app (MOD-002).
  moduleUploads: () =>
    request<{
      enabled: boolean;
      modules: { module: ModuleDto; connections: number }[];
    }>("GET", "/v1/modules/uploads"),
  inspectModule: (source: string) =>
    request<{
      module: ModuleDto;
      replaces: string | null;
      blocked: string | null;
    }>("POST", "/v1/modules/inspect", { source }),
  installModule: (source: string) =>
    request<ModuleDto>("POST", "/v1/modules/install", { source }),
  removeModule: (id: string) =>
    request<void>("DELETE", `/v1/modules/uploads/${id}`),

  localSpeech: () => request<LocalSpeechDto>("GET", "/v1/speech/local"),
  installLocalSpeech: () => request<LocalSpeechDto>("POST", "/v1/speech/local"),
  removeLocalSpeech: () => request<LocalSpeechDto>("DELETE", "/v1/speech/local"),
  speechModels: () => request<SpeechChoice[]>("GET", "/v1/speech/models"),
  transcribe: (choice: SpeechChoice, language: string, audio: Blob, signal: AbortSignal) => {
    const params = new URLSearchParams({ connection: choice.connectionId, model: choice.id, destination: choice.destination });
    if (language) params.set("language", language);
    return request<{ text: string }>("POST", "/v1/speech/transcribe?" + params, audio, {}, signal);
  },
  connections: () => request<ConnectionDto[]>("GET", "/v1/connections"),
  plugins: (query: {
    q?: string;
    category?: string;
    source?: "featured" | "custom" | "directory" | "all" | "free";
    cursor?: string;
  }) => {
    const qs = new URLSearchParams(
      Object.entries(query).filter((e): e is [string, string] => !!e[1]),
    );
    return request<PluginPageDto>(
      "GET",
      `/v1/plugins${qs.size ? `?${qs}` : ""}`,
    );
  },
  reviewPlugin: (id:string,proposal:PluginDto) => request<void>("POST","/v1/plugins/review",{id,proposal}),
  resolvePlugin: (id: string) => request<PluginDto>("GET", `/v1/plugins/resolve?id=${encodeURIComponent(id)}`),
  pluginMeta: () =>
    request<{ directory: boolean; gmail: boolean; speechHost?: string; redirectUri: string }>(
      "GET",
      "/v1/plugins/meta",
    ),
  addPlugin: (body: CustomPluginInput) =>
    request<PluginDto>("POST", "/v1/plugins", body),
  removePlugin: (id: string) =>
    request<void>("DELETE", `/v1/plugins/${encodeURIComponent(id)}`),
  // Local models run by Ubyss, and Ollama's state.
  localModels: (rescan = false) =>
    request<LocalModelsDto>(
      "GET",
      `/v1/local/models${rescan ? "?rescan=1" : ""}`,
    ),
  localFit: (modelId: string, settings: LocalModelSettings) =>
    request<LocalFitDto>("POST", "/v1/local/models/fit", { modelId, settings }),
  deleteLocalModel: (id: string) =>
    request<void>("DELETE", `/v1/local/models/${encodeURIComponent(id)}`),
  localRunning: () => request<LocalRunningDto[]>("GET", "/v1/local/running"),
  unloadLocalModel: (modelId: string) =>
    request<{ unloaded: boolean }>("POST", "/v1/local/running/unload", {
      modelId,
    }),
  warmLocalModel: (modelId: string, settings: LocalModelSettings) =>
    request<LocalRunningDto>("POST", "/v1/local/models/load", {
      modelId,
      settings,
    }),
  benchmarkLocalModel: (modelId: string, settings: LocalModelSettings) =>
    request<LocalBenchmarkDto>("POST", "/v1/local/models/benchmark", {
      modelId,
      settings,
    }),
  localBenchmarks: () =>
    request<LocalBenchmarkDto[]>("GET", "/v1/local/benchmarks"),
  setLocalBackend: (backend: string) =>
    request<LocalHardwareDto>("PUT", "/v1/local/engine", { backend }),
  checkLocalBackends: () =>
    request<LocalHardwareDto>("POST", "/v1/local/engine/check"),
  hubSuggestions: () =>
    request<HubSuggestionsDto>("GET", "/v1/local/hub/suggestions"),
  hubSearch: (q: string) =>
    request<HubModelDto[]>("GET", `/v1/local/hub?q=${encodeURIComponent(q)}`),
  hubRepo: (repo: string) =>
    request<HubRepoDto>(
      "GET",
      `/v1/local/hub/${repo.split("/").map(encodeURIComponent).join("/")}`,
    ),
  downloads: () => request<LocalDownloadDto[]>("GET", "/v1/local/downloads"),
  startDownload: (repo: string, file: string) =>
    request<LocalDownloadDto>("POST", "/v1/local/downloads", { repo, file }),
  cancelDownload: (id: string) =>
    request<void>("DELETE", `/v1/local/downloads/${id}`),
  ollamaStatus: (host?: string) =>
    request<RunnerStatusDto>(
      "GET",
      `/v1/local/ollama${host ? `?host=${encodeURIComponent(host)}` : ""}`,
    ),
  startOllama: (host?: string) =>
    request<RunnerStatusDto>(
      "POST",
      "/v1/local/ollama/start",
      host ? { host } : {},
    ),
  startOAuth: (connectionId: string) =>
    request<{ authorizeUrl: string }>(
      "POST",
      `/v1/connections/${connectionId}/oauth`,
    ),
  createConnection: (body: {
    moduleId: string;
    name: string;
    values: Record<string, unknown>;
    spendLimitUsd?: number | null;
    pluginId?: string | null;
  }) => request<ConnectionDto>("POST", "/v1/connections", body),
  updateConnection: (
    id: string,
    body: {
      name?: string;
      values?: Record<string, unknown>;
      callsPerMinute?: number | null;
      spendLimitUsd?: number | null;
    },
  ) => request<ConnectionDto>("PATCH", `/v1/connections/${id}`, body),
  testConnection: (id: string) =>
    request<ConnectionTestDto>("POST", `/v1/connections/${id}/test`),
  setConnectionDisabled: (id: string, disabled: boolean) =>
    request<ConnectionDto>(
      "POST",
      `/v1/connections/${id}/${disabled ? "disable" : "enable"}`,
    ),
  deleteConnection: (id: string) =>
    request<void>("DELETE", `/v1/connections/${id}`),
  models: (id: string) =>
    request<ModelInfo[]>("GET", `/v1/connections/${id}/models`),
  tools: (id: string) =>
    request<ToolInfo[]>("GET", `/v1/connections/${id}/tools`),
  // Evaluations (MVP item 39).
  evals: (workspaceId: string, taskTypeId: string) => request<EvalSet[]>("GET", `/v1/workspaces/${workspaceId}/evals?taskType=${encodeURIComponent(taskTypeId)}`),
  saveEval: (workspaceId: string, id: string | null, body: EvalSetInput) =>
    id ? request<EvalSet>("PUT", `/v1/workspaces/${workspaceId}/evals/${id}`, body) : request<EvalSet>("POST", `/v1/workspaces/${workspaceId}/evals`, body),
  deleteEval: (workspaceId: string, id: string) => request<void>("DELETE", `/v1/workspaces/${workspaceId}/evals/${id}`),
  startEval: (workspaceId: string, id: string, target: "saved" | "draft") => request<EvalRun>("POST", `/v1/workspaces/${workspaceId}/evals/${id}/runs`, { target }),
  evalRuns: (workspaceId: string, id: string) => request<EvalRun[]>("GET", `/v1/workspaces/${workspaceId}/evals/${id}/runs`),
  collections: (workspaceId: string) =>
    request<{ name: string; docs: number; chunks: number; model: string; updatedAt: string }[]>("GET", `/v1/workspaces/${workspaceId}/collections`),
  sources: (id: string) =>
    request<KnowledgeSource[]>("GET", `/v1/connections/${id}/sources`),
  skills: (id: string) =>
    request<AgentSkill[]>("GET", `/v1/connections/${id}/skills`),
  workflows: (id: string) =>
    request<WorkflowInfo[]>("GET", `/v1/connections/${id}/workflows`),
  phones: () => request<{ direct: boolean; remote: RemoteAccessDto | null }>("GET", "/v1/phones"),
  setRemoteAccess: (on: boolean) => request<RemoteAccessDto>("PUT", "/v1/phones/remote", { on }),
  pairPhone: () => request<PhonePairingDto>("POST", "/v1/phones/pairings", {}),
  devices: () => request<DeviceDto[]>("GET", "/v1/devices"),
  bridgePackage: () =>
    request<{
      available: boolean;
      version?: string;
      path?: string;
      sha256?: string;
    }>("GET", "/v1/bridge/package"),
  claimDevice: (code: string) =>
    request<{ pairingId: string; name: string }>("POST", "/v1/bridge/claim", {
      code,
    }),
  removeDevice: (id: string) => request<void>("DELETE", `/v1/devices/${id}`),

  workspaces: () => request<WorkspaceDto[]>("GET", "/v1/workspaces"),
  workspace: (id: string) =>
    request<WorkspaceDetailDto>("GET", `/v1/workspaces/${id}`),
  /** Exactly one of templateKey, answers, blank or package (WS-001, WS-005). */
  createWorkspace: (body: {
    avatar?: string;
    templateKey?: string;
    answers?: BuilderAnswers;
    blank?: boolean;
    package?: unknown;
    name?: string;
    private?: boolean;
    defaultNode?: { connectionId: string | null; model: string | null };
  }) => request<WorkspaceDetailDto>("POST", "/v1/workspaces", body),
  /** What the guided builder would create; creates nothing. */
  composeWorkspace: (answers: BuilderAnswers) =>
    request<TemplateDto>("POST", "/v1/workspaces/compose", answers),
  assignRole: (
    workspaceId: string,
    roleKey: string,
    body: {
      connectionId: string | null;
      model: string | null;
      effort?: string | null;
    },
  ) =>
    request<WorkspaceDetailDto>(
      "PUT",
      `/v1/workspaces/${workspaceId}/roles/${roleKey}`,
      body,
    ),
  renameWorkspace: (
    workspaceId: string,
    body: { avatar?: string; name?: string; description?: string },
  ) =>
    request<WorkspaceDetailDto>("PATCH", `/v1/workspaces/${workspaceId}`, body),
  deleteWorkspace: (workspaceId: string) =>
    request<void>("DELETE", `/v1/workspaces/${workspaceId}`),
  updateBudget: (
    workspaceId: string,
    body: { taskUsd?: number; monthUsd?: number; plannerEnabled?: boolean },
  ) =>
    request<WorkspaceDetailDto>(
      "PATCH",
      `/v1/workspaces/${workspaceId}/budget`,
      body,
    ),
  // Public links to task files: make, list, revoke, and the workspace switch (off revokes them all).
  makeFileLink: (fileId: string, expiresIn: "1h" | "1d" | "7d" | "30d") =>
    request<FileLinkDto>("POST", `/v1/files/${fileId}/links`, { expiresIn }),
  fileLinks: (fileId: string) => request<FileLinkDto[]>("GET", `/v1/files/${fileId}/links`),
  workspaceStorage: (workspaceId: string) => request<WorkspaceStorageDto>("GET", `/v1/workspaces/${workspaceId}/storage`),
  setWorkspaceStorage: (workspaceId: string, connectionId: string | null) =>
    request<WorkspaceStorageDto>("PUT", `/v1/workspaces/${workspaceId}/storage`, { connectionId }),
  setStorageLimit: (workspaceId: string, limitBytes: number | null) =>
    request<WorkspaceStorageDto>("PUT", `/v1/workspaces/${workspaceId}/storage/limit`, { limitBytes }),
  workspaceLinks: (workspaceId: string) => request<FileLinkDto[]>("GET", `/v1/workspaces/${workspaceId}/links`),
  revokeLink: (linkId: string) => request<void>("DELETE", `/v1/links/${linkId}`),
  setPublicLinks: (workspaceId: string, enabled: boolean) =>
    request<{ enabled: boolean; revoked: number }>("PUT", `/v1/workspaces/${workspaceId}/public-links`, { enabled }),
  // Who answers "Ask first" rules here: a model role with criteria, or null for people.
  setPermissionDecider: (workspaceId: string, decider: Decider | null) =>
    request<WorkspaceDetailDto>("PUT", `/v1/workspaces/${workspaceId}/permission-decider`, { decider }),
  exportWorkspace: (workspaceId: string) =>
    request<unknown>("GET", `/v1/workspaces/${workspaceId}/export`),
  // What tasks may use (SRS 4.12).
  workspacePolicies: (workspaceId: string) =>
    request<WorkspacePoliciesDto>(
      "GET",
      `/v1/workspaces/${workspaceId}/policies`,
    ),
  setWorkspacePolicy: (
    workspaceId: string,
    body: {
      connectionId: string;
      tool?: string | null;
      effect: PolicyEffect | "default";
    },
  ) =>
    request<WorkspacePoliciesDto>(
      "PUT",
      `/v1/workspaces/${workspaceId}/policies`,
      body,
    ),
  orgPolicies: () => request<PolicyRuleDto[]>("GET", "/v1/org/policies"),
  setOrgPolicy: (body: {
    connectionId: string;
    tool?: string | null;
    effect: PolicyEffect | "default";
  }) => request<PolicyRuleDto[]>("PUT", "/v1/org/policies", body),
  // The node editor (WF-007) and workspace steps (WF-008).
  callTargets: () => request<CallTargetDto[]>("GET", "/v1/call-targets"),
  createTaskType: (workspaceId: string, body: TaskTypeInput) =>
    request<WorkspaceDetailDto>(
      "POST",
      `/v1/workspaces/${workspaceId}/task-types`,
      body,
    ),
  saveTaskType: (workspaceId: string, key: string, body: TaskTypeInput) =>
    request<WorkspaceDetailDto>(
      "PUT",
      `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}`,
      body,
    ),
  // The editor assistant (MVP item 26).
  assistantDraft: (workspaceId: string, description: string) =>
    request<{ file: TaskTypeFile; problems: string[]; costUsd: number; role: string }>("POST", `/v1/workspaces/${workspaceId}/assistant/draft`, { description }),
  assistantExplain: (workspaceId: string, runId: string, stepKey: string) =>
    request<{ explanation: string; fix: Step | null; costUsd: number; role: string }>("POST", `/v1/workspaces/${workspaceId}/assistant/explain`, { runId, stepKey }),
  // A task type as an MCP tool (MVP item 33).
  /** A task type's limit on tasks running at once, retention and minutes saved (Phase 7). */
  setRunSettings: (workspaceId: string, key: string, settings: TaskTypeRunSettings) =>
    request<WorkspaceDetailDto>("PUT", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/run-settings`, settings),
  runLimit: () => request<OrgRunSettingsDto>("GET", "/v1/org/run-limit"),
  operationsHealth: () => request<import("@ubyss/contract").OperationsHealth>("GET","/v1/org/operations"),
  setRunLimit: (maxRunning: number | null) => request<OrgRunSettingsDto>("PUT", "/v1/org/run-limit", { maxRunning }),
  taskTypeInsights: (days: number) => request<TaskTypeInsightsDto>("GET", `/v1/insights/task-types?days=${days}`),
  logStreams: () => request<LogStreamDto[]>("GET", "/v1/log-streams"),
  createLogStream: (body: { name: string; kind: LogStreamKind; events: LogStreamEvents; config: LogStreamConfig; secret?: string }) =>
    request<LogStreamDto>("POST", "/v1/log-streams", body),
  updateLogStream: (id: string, body: { name?: string; events?: LogStreamEvents; config?: LogStreamConfig; secret?: string; enabled?: boolean }) =>
    request<LogStreamDto>("PATCH", `/v1/log-streams/${id}`, body),
  deleteLogStream: (id: string) => request<void>("DELETE", `/v1/log-streams/${id}`),
  testLogStream: (id: string) => request<{ ok: boolean; detail: string }>("POST", `/v1/log-streams/${id}/test`),
  // Phase 8: secret stores, sharing per connection, the security check, Git environments and the brand.
  secretStores: () => request<SecretStoreDto[]>("GET", "/v1/secret-stores"),
  createSecretStore: (body: { key: string; name: string; kind: SecretStoreKind; config: Record<string, string>; secret?: string; usableBy?: "owners" | "editors" }) => request<SecretStoreDto>("POST", "/v1/secret-stores", body),
  updateSecretStore: (id: string, body: { name?: string; config?: Record<string, string>; secret?: string; usableBy?: "owners" | "editors" }) => request<SecretStoreDto>("PATCH", `/v1/secret-stores/${id}`, body),
  deleteSecretStore: (id: string) => request<void>("DELETE", `/v1/secret-stores/${id}`),
  secretStoreNames: (id: string) => request<{ names: string[] }>("POST", `/v1/secret-stores/${id}/names`),
  connectionSharing: (id: string) => request<ConnectionSharingDto>("GET", `/v1/connections/${id}/sharing`),
  setConnectionSharing: (id: string, body: { access: "org" | "restricted"; shares: { kind: "user" | "workspace"; id: string; level: "use" | "edit" }[] }) =>
    request<ConnectionSharingDto>("PUT", `/v1/connections/${id}/sharing`, body),
  securityCheck: () => request<SecurityReportDto>("GET", "/v1/security/check"),
  gitSettings: () => request<GitSettingsDto>("GET", "/v1/git/settings"),
  setGitSettings: (body: { repoUrl?: string | null; branch?: string; authorName?: string; authorEmail?: string; username?: string | null; token?: string; readOnly?: boolean }) =>
    request<GitSettingsDto>("PUT", "/v1/git/settings", body),
  gitStatus: () => request<GitStatusDto & { conflicts: string[] }>("GET", "/v1/git/status"),
  gitPush: (body: { message?: string; force?: boolean }) => request<GitStatusDto & { conflicts: string[]; pushed: number }>("POST", "/v1/git/push", body),
  gitPull: (body: { force?: boolean }) => request<GitStatusDto & { conflicts: string[]; pulled: number; problems: string[] }>("POST", "/v1/git/pull", body),
  brand: () => request<BrandDto>("GET", "/v1/brand"),
  offerAsTool: (workspaceId: string, key: string, on: boolean) =>
    request<WorkspaceDetailDto>("PUT", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/mcp`, { on }),
  // Folders and tags (MVP item 28).
  placeWorkspace: (workspaceId: string, body: { folder: string; tags: string[] }) =>
    request<WorkspaceDetailDto>("PUT", `/v1/workspaces/${workspaceId}/place`, body),
  placeTaskType: (workspaceId: string, key: string, body: { folder: string; tags: string[] }) =>
    request<WorkspaceDetailDto>("PUT", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/place`, body),
  // The template gallery (MVP item 27).
  gallery: () => request<GalleryEntryDto[]>("GET", "/v1/task-type-gallery"),
  addFromGallery: (workspaceId: string, key: string) =>
    request<{ workspace: WorkspaceDetailDto; key: string; rolesAdded: string[] }>("POST", `/v1/workspaces/${workspaceId}/task-types/gallery/${encodeURIComponent(key)}`, {}),
  // Task type files (MVP item 24).
  exportTaskType: (workspaceId: string, key: string) =>
    request<TaskTypeFile>("GET", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/export`),
  importTaskType: (workspaceId: string, body: { url: string } | { file: unknown }) =>
    request<{ workspace: WorkspaceDetailDto; key: string; rolesAdded: string[] }>("POST", `/v1/workspaces/${workspaceId}/task-types/import`, body),
  // Drafts and versions (MVP item 23).
  saveDraft: (workspaceId: string, key: string, body: TaskTypeInput) =>
    request<WorkspaceDetailDto>("PUT", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/draft`, body),
  discardDraft: (workspaceId: string, key: string) =>
    request<WorkspaceDetailDto>("DELETE", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/draft`),
  publishTaskType: (workspaceId: string, key: string, note: string) =>
    request<WorkspaceDetailDto>("POST", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/publish`, { note }),
  taskTypeVersions: (workspaceId: string, key: string) =>
    request<TaskTypeVersionDto[]>("GET", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/versions`),
  taskTypeVersion: (workspaceId: string, key: string, version: number) =>
    request<TaskTypeVersionDetailDto>("GET", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/versions/${version}`),
  restoreVersion: (workspaceId: string, key: string, version: number) =>
    request<WorkspaceDetailDto>("POST", `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}/versions/${version}/restore`, {}),
  deleteTaskType: (workspaceId: string, key: string) =>
    request<WorkspaceDetailDto>(
      "DELETE",
      `/v1/workspaces/${workspaceId}/task-types/${encodeURIComponent(key)}`,
    ),
  createRole: (workspaceId: string, body: RoleInput) =>
    request<WorkspaceDetailDto>(
      "POST",
      `/v1/workspaces/${workspaceId}/roles`,
      body,
    ),
  updateRole: (
    workspaceId: string,
    key: string,
    body: { name?: string; description?: string; instructions?: string },
  ) =>
    request<WorkspaceDetailDto>(
      "PATCH",
      `/v1/workspaces/${workspaceId}/roles/${key}`,
      body,
    ),
  deleteRole: (workspaceId: string, key: string) =>
    request<WorkspaceDetailDto>(
      "DELETE",
      `/v1/workspaces/${workspaceId}/roles/${key}`,
    ),

  notifications: () =>
    request<NotificationSettingsDto>("GET", "/v1/me/notifications"),
  updateNotifications: (patch: Partial<NotificationPrefsDto>) =>
    request<NotificationSettingsDto>("PATCH", "/v1/me/notifications", patch),
  setAlertRule: (workspaceId: string, level: AlertLevel) =>
    request<NotificationSettingsDto>(
      "PUT",
      `/v1/me/notifications/workspaces/${workspaceId}`,
      { level },
    ),
  subscribePush: (sub: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }) =>
    request<NotificationSettingsDto>("POST", "/v1/me/push-subscriptions", sub),
  removePush: (id: string) =>
    request<NotificationSettingsDto>(
      "DELETE",
      `/v1/me/push-subscriptions/${id}`,
    ),
  removePushEndpoint: (endpoint: string) =>
    request<NotificationSettingsDto>(
      "POST",
      "/v1/me/push-subscriptions/remove",
      { endpoint },
    ),
  testNotification: () =>
    request<{ desktop: boolean; pushes: number; email: boolean }>(
      "POST",
      "/v1/me/notifications/test",
    ),

  search: (q: string, signal?: AbortSignal) =>
    request<SearchResultsDto>("GET", `/v1/search?${new URLSearchParams({ q })}`, undefined, {}, signal),
  activeTasks: () => request<RunSummaryDto[]>("GET", "/v1/tasks"),
  libraryState: (workspaceId: string) =>
    request<import("@ubyss/contract").LibraryState>("GET", `/v1/workspaces/${workspaceId}/library/state`),
  changeLibrary: (workspaceId: string, change: import("@ubyss/contract").LibraryChange) =>
    request<import("@ubyss/contract").LibraryState>("POST", `/v1/workspaces/${workspaceId}/library/state`, change),
  library: (workspaceId: string, query: import("@ubyss/contract").LibraryQuery) =>
    request<import("@ubyss/contract").LibraryItem[]>("POST", `/v1/workspaces/${workspaceId}/library`, query),
  tasks: (workspaceId: string) =>
    request<RunSummaryDto[]>("GET", `/v1/workspaces/${workspaceId}/tasks`),
  /** Finished tasks older than `before` (a list cursor), a page at a time. */
  taskTotals: (workspaceId: string, days = 30) =>
    request<TaskTotalsDto>("GET", `/v1/workspaces/${workspaceId}/tasks/totals?days=${days}`),
  olderTasks: (workspaceId: string, before: string, limit = TASK_PAGE) =>
    request<RunSummaryDto[]>("GET", `/v1/workspaces/${workspaceId}/tasks?${new URLSearchParams({ before, limit: String(limit) })}`),
  rateOutput: (runId: string, stepId: string, rating: OutputRating) =>
    request<OutputRating>("PUT", "/v1/tasks/" + runId + "/steps/" + stepId + "/rating", rating),
  task: (id: string) => request<RunDetailDto>("GET", `/v1/tasks/${id}`),
  estimate: (
    workspaceId: string,
    taskTypeId: string,
    brief: Record<string, string>,
  ) =>
    request<EstimateDto>("POST", `/v1/workspaces/${workspaceId}/estimate`, {
      taskTypeId,
      brief,
    }),
  /** Expected cost per model step, the total at each effort, and the moves that fit a budget (COST-008). */
  plan: (
    workspaceId: string,
    taskTypeId: string,
    body: { brief: Record<string, string>; budgetUsd?: number | null; effort?: Effort | null; keep?: string[] },
  ) => request<PlanDto>("POST", `/v1/workspaces/${workspaceId}/plan`, { taskTypeId, ...body }),
  startTask: (
    workspaceId: string,
    taskTypeId: string,
    brief: Record<string, string>,
    plan?: TaskPlanInput,
    settings?: StepSettingsInput,
  ) =>
    request<RunDetailDto>(
      "POST",
      `/v1/workspaces/${workspaceId}/tasks`,
      { taskTypeId, brief, ...(plan ? { plan } : {}), ...(settings && Object.keys(settings).length ? { settings } : {}) },
      { "idempotency-key": crypto.randomUUID() },
    ),
  /** The whole tree a task belongs to, as one trace. */
  trace: (id: string) => request<TraceDto>("GET", `/v1/tasks/${id}/trace`),
  executionMap: (days: number) =>
    request<ExecutionMapDto>("GET", `/v1/insights/map?days=${days}`),
  mapLineTasks: (line: MapLine, days: number) =>
    request<MapLineTasksDto>(
      "GET",
      `/v1/insights/map/tasks?days=${days}&${line.kind === "call" ? `workspace=${line.workspaceId}&connection=${line.connectionId}` : `from=${line.fromWorkspaceId}&to=${line.toWorkspaceId}`}`,
    ),
  // Schedules and webhooks that start tasks.
  triggers: (workspaceId: string) =>
    request<TriggerDto[]>("GET", `/v1/workspaces/${workspaceId}/triggers`),
  hookAddress: (ws: string, id: string) => request<{ path: string; secret: string | null }>("GET", "/v1/workspaces/" + ws + "/triggers/" + id + "/address"),
  createTrigger: (workspaceId: string, body: TriggerInput) =>
    request<{ trigger: TriggerDto; hookPath: string | null }>(
      "POST",
      `/v1/workspaces/${workspaceId}/triggers`,
      body,
    ),
  updateTrigger: (
    workspaceId: string,
    id: string,
    body: {
      name?: string;
      enabled?: boolean;
      schedule?: TriggerSchedule;
      brief?: Record<string, string>;
      eventTypes?: string[];
      filter?: TriggerFilter | null;
      options?: TriggerOptions;
    },
  ) =>
    request<TriggerDto>(
      "PATCH",
      `/v1/workspaces/${workspaceId}/triggers/${id}`,
      body,
    ),
  deleteTrigger: (workspaceId: string, id: string) =>
    request<void>("DELETE", `/v1/workspaces/${workspaceId}/triggers/${id}`),
  fireTrigger: (workspaceId: string, id: string) =>
    request<{ runId: string }>(
      "POST",
      `/v1/workspaces/${workspaceId}/triggers/${id}/fire`,
    ),
  triggerEvents: (workspaceId: string, id: string, before?: string) =>
    request<TriggerEventDto[]>("GET", `/v1/workspaces/${workspaceId}/triggers/${id}/events?${new URLSearchParams({ limit: String(EVENT_PAGE), ...(before ? { before } : {}) })}`),
  testTrigger: (workspaceId: string, id: string) =>
    request<TriggerTestDto>("POST", `/v1/workspaces/${workspaceId}/triggers/${id}/test`),
  replayTriggerEvent: (workspaceId: string, id: string, eventId: string) =>
    request<{ runId: string }>("POST", `/v1/workspaces/${workspaceId}/triggers/${id}/events/${eventId}/replay`),
  // Connections that send events (GitHub, feeds, signed webhooks), and pointing one at Ubyss.
  triggerSources: () => request<TriggerSourceDto[]>("GET", "/v1/trigger-sources"),
  registerTriggerSource: (connectionId: string) =>
    request<{ message: string }>("POST", `/v1/trigger-sources/${connectionId}/register`),
  // Chats and email lists linked to a workspace.
  channels: (workspaceId: string) =>
    request<ChannelDto[]>("GET", `/v1/workspaces/${workspaceId}/channels`),
  createChannel: (workspaceId: string, body: ChannelInput) =>
    request<ChannelDto>("POST", `/v1/workspaces/${workspaceId}/channels`, body),
  updateChannel: (
    workspaceId: string,
    id: string,
    body: Partial<Omit<ChannelInput, "connectionId">> & { enabled?: boolean },
  ) =>
    request<ChannelDto>(
      "PATCH",
      `/v1/workspaces/${workspaceId}/channels/${id}`,
      body,
    ),
  deleteChannel: (workspaceId: string, id: string) =>
    request<void>("DELETE", `/v1/workspaces/${workspaceId}/channels/${id}`),
  channelMessages: (workspaceId: string, id: string) =>
    request<ChannelMessageDto[]>(
      "GET",
      `/v1/workspaces/${workspaceId}/channels/${id}/messages`,
    ),
  testChannel: (workspaceId: string, id: string) =>
    request<{ sent: boolean; error: string | null }>(
      "POST",
      `/v1/workspaces/${workspaceId}/channels/${id}/test`,
    ),
  channelSetup: (connectionId: string) =>
    request<ChannelSetupDto>("GET", `/v1/channel-connections/${connectionId}`),
  registerChannelHook: (connectionId: string) =>
    request<{ detail: string }>(
      "POST",
      `/v1/channel-connections/${connectionId}/register`,
    ),
  channelLinkCode: (connectionId: string) =>
    request<{ code: string; expiresAt: string }>(
      "POST",
      `/v1/channel-connections/${connectionId}/link-code`,
    ),
  unlinkChannel: (connectionId: string) =>
    request<void>("DELETE", `/v1/channel-connections/${connectionId}/link`),
  usage: (days: number) =>
    request<UsageInsightsDto>("GET", `/v1/insights/usage?days=${days}`),
  audit: (opts: { area?: string; before?: string } = {}) => {
    const q = new URLSearchParams({
      ...(opts.area ? { area: opts.area } : {}),
      ...(opts.before ? { before: opts.before } : {}),
    }).toString();
    return request<AuditPageDto>("GET", `/v1/audit${q ? `?${q}` : ""}`);
  },
  // Carry on a failed or cancelled task where it stopped; "saved" picks up edits to its workflow.
  resumeTask: (id: string, workflow: "saved" | "original" = "saved") =>
    request<RunDetailDto>("POST", `/v1/tasks/${id}/resume`, { workflow }),
  cancelTask: (id: string) =>
    request<RunDetailDto>("POST", `/v1/tasks/${id}/cancel`),

  inbox: () => request<InboxItemDto[]>("GET", "/v1/inbox"),
  /** One page of an inbox view, newest first, continued from `before`. */
  inboxPage: (q: { view?: "needs" | "done" | "problems" | "attention"; workspaceId?: string; before?: string; limit?: number }) => {
    const qs = new URLSearchParams({ limit: String(q.limit ?? INBOX_PAGE) });
    if (q.view) qs.set("view", q.view);
    if (q.workspaceId) qs.set("workspaceId", q.workspaceId);
    if (q.before) qs.set("before", q.before);
    return request<InboxItemDto[]>("GET", `/v1/inbox?${qs}`);
  },
  inboxCounts: (workspaceId?: string) =>
    request<InboxCountsDto>("GET", `/v1/inbox/counts${workspaceId ? `?workspaceId=${workspaceId}` : ""}`),
  markAllRead: (workspaceId?: string) =>
    request<{ marked: number }>("POST", "/v1/inbox/read-all", workspaceId ? { workspaceId } : {}),
  markRead: (id: string) =>
    request<InboxItemDto>("POST", `/v1/inbox/${id}/read`),
  decide: (
    approvalId: string,
    decision: "approve" | "reject" | "changes",
    note?: string,
  ) =>
    request<RunDetailDto>("POST", `/v1/approvals/${approvalId}`, {
      decision,
      ...(note ? { note } : {}),
    }),
};

/** Only the brief fields that have text; the API rejects empty optional fields as unknown values otherwise. */
export const cleanBrief = (brief: Record<string, string>) =>
  Object.fromEntries(Object.entries(brief).filter(([, v]) => v.trim()));
