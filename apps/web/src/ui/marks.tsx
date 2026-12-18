import * as Icons from "./icons";

const marks = {
  model: Icons.ModelIcon,
  local: Icons.LocalIcon,
  agent: Icons.AgentIcon,
  workflow: Icons.WorkflowIcon,
  tool: Icons.ToolIcon,
  knowledge: Icons.KnowledgeIcon,
  search: Icons.SearchIcon,
  trigger: Icons.BoltIcon,
  channel: Icons.ChatIcon,
  device: Icons.DeviceIcon,
  storage: Icons.StorageIcon,
  media: Icons.ImageIcon,
  module: Icons.ModuleIcon,
  api: Icons.ApiIcon,
  terminal: Icons.TerminalIcon,
  webhook: Icons.WebhookIcon,
  workspace: Icons.WorkspaceIcon,
  text: Icons.TextIcon,
  branch: Icons.BranchIcon,
  router: Icons.RouterIcon,
  merge: Icons.MergeIcon,
  stop: Icons.StopIcon,
  approval: Icons.ApproveIcon,
  lookup: Icons.SearchIcon,
  budget: Icons.BudgetIcon,
  calendar: Icons.CalendarIcon,
  chart: Icons.SpendIcon,
  shield: Icons.ShieldIcon,
  globe: Icons.GlobeIcon,
  people: Icons.TeamIcon,
  folder: Icons.FolderIcon,
  cart: Icons.CartIcon,
  pen: Icons.PenIcon,
  cloud: Icons.CloudIcon,
  pulse: Icons.ActivityIcon,
  megaphone: Icons.MegaphoneIcon,
  headset: Icons.HeadsetIcon,
  card: Icons.CardIcon,
  code: Icons.CodeIcon,
  tasks: Icons.TasksIcon,
  key: Icons.KeyIcon,
  signin: Icons.SignInIcon,
  open: Icons.OpenIcon,
};
export type MarkName = keyof typeof marks;

export function Mark({
  name,
  size = 18,
  color,
  className,
  title,
}: {
  name: MarkName;
  size?: number;
  color?: string;
  className?: string;
  title?: string;
}) {
  const Icon = marks[name];
  return <Icon size={size} className={className} title={title} style={color ? { color } : undefined} />;
}

/** What a module is, from its id: the mark that stands for it in every list. */
export function markForModule(id: string, name = ""): MarkName {
  const s = `${id} ${name}`.toLowerCase();
  if (/local-models|ollama|llama|local model/.test(s)) return "local";
  if (/anthropic|openai|mock-model|model|gpt|claude|gemini|mistral/.test(s))
    return "model";
  if (/a2a|agent/.test(s)) return "agent";
  if (/n8n|webhook-workflow|workflow|zapier|make\b/.test(s)) return "workflow";
  if (/notes|knowledge|rag|docs|drive|notion/.test(s)) return "knowledge";
  if (/search/.test(s)) return "search";
  if (/mcp|tool/.test(s)) return "tool";
  if (/cli/.test(s)) return "terminal";
  if (/http|api/.test(s)) return "api";
  if (/webhook|trigger|schedule/.test(s)) return "trigger";
  if (/slack|email|mail|chat|telegram|discord|channel/.test(s))
    return "channel";
  if (/s3|storage|bucket|database|postgres/.test(s)) return "storage";
  if (/image|video|voice|audio|media/.test(s)) return "media";
  return "module";
}

/** The mark of a workflow step, by its kind. */
export const STEP_MARK: Record<string, MarkName> = {
  role: "model",
  tool: "tool",
  lookup: "lookup",
  workspace: "workspace",
  agent: "agent",
  automation: "workflow",
  text: "text",
  branch: "branch",
  classify: "router",
  merge: "merge",
  stop: "stop",
  approval: "approval",
};

/** The mark of each shelf in the app catalogue. */
export const SHELF_MARK: Record<string, MarkName> = {
  ai: "model",
  docs: "knowledge",
  projects: "tasks",
  chat: "channel",
  meetings: "calendar",
  crm: "people",
  marketing: "megaphone",
  support: "headset",
  finance: "card",
  commerce: "cart",
  design: "pen",
  sites: "globe",
  dev: "code",
  cloud: "cloud",
  data: "chart",
  databases: "storage",
  monitoring: "pulse",
  security: "shield",
  search: "search",
  files: "folder",
  people: "people",
  automation: "trigger",
  research: "lookup",
  social: "channel",
};
