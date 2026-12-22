import { taskTypeFileSchema, type TaskTypeFile } from "@ubyss/contract";
import type { z } from "zod";

/**
 * The template gallery (MVP item 27): task type files shipped with the server, one click to add to a workspace.
 * Each is a plain task type file, so Export, Import and this list read the same format. A test imports every one.
 */
type GalleryFile = z.input<typeof taskTypeFileSchema> & { summary: string; tags: string[] };

const writer = { key: "writer", name: "Writer", description: "Writes clear, plain drafts", instructions: "Write plainly and briefly. Never invent facts, names or figures.", port: "model@1" as const };
const reviewer = { key: "reviewer", name: "Reviewer", description: "Checks work against the brief", instructions: "Check the work against the brief. Name each problem in one line.", port: "model@1" as const };
const analyst = { key: "analyst", name: "Analyst", description: "Reads text and pulls out what matters", instructions: "Be exact. Quote the source for every point.", port: "model@1" as const };

const FILES: GalleryFile[] = [
  {
    ubyss: "task-type@1",
    summary: "Sort a customer message, draft a reply in your tone, and wait for approval",
    tags: ["support", "email", "approval"],
    roles: [{ key: "support", name: "Support", description: "Answers customers", instructions: "Answer warmly and briefly. Promise nothing the business has not stated.", port: "model@1" }],
    taskType: {
      key: "support-reply",
      name: "Support reply",
      description: "Sorts a customer message and drafts a reply for approval",
      inputFields: [
        { key: "message", label: "Customer message", type: "longtext" },
        { key: "policy", label: "What we can offer", type: "longtext", required: false },
      ],
      workflow: {
        version: 1,
        steps: [
          {
            key: "sort",
            kind: "role",
            role: "support",
            prompt: "Answer with one word, billing, problem or question, for what this customer message is about:\n\n{{input.message}}",
            maxTokens: 16,
          },
          {
            key: "reply",
            kind: "role",
            role: "support",
            prompt: "Draft a reply to this {{steps.sort.output}} message.\n\nMessage:\n{{input.message}}\n\nWhat we can offer:\n{{input.policy | default:\"Nothing beyond our usual help\"}}",
            maxTokens: 800,
          },
          { key: "approve", kind: "approval", title: "Send this reply?", show: "{{steps.reply.output}}", revises: ["reply"] },
        ],
      },
    },
  },
  {
    ubyss: "task-type@1",
    summary: "Turn meeting notes into decisions and action items with owners and dates",
    tags: ["meetings", "notes"],
    roles: [analyst],
    taskType: {
      key: "meeting-actions",
      name: "Meeting notes to actions",
      description: "Pulls decisions and action items out of meeting notes",
      inputFields: [{ key: "notes", label: "Meeting notes", type: "longtext" }],
      workflow: {
        version: 1,
        steps: [
          {
            key: "extract",
            kind: "role",
            role: "analyst",
            output: "json",
            prompt: 'From these notes, list decisions and action items as JSON: {"decisions": [string], "actions": [{"what": string, "owner": string, "due": string}]}. Use "unknown" when the notes do not say.\n\n{{input.notes}}',
            maxTokens: 1500,
          },
          {
            key: "summary",
            kind: "code",
            output: "text",
            code: 'const d = steps.extract.output;\nconst lines = ["Decisions", ...(d.decisions ?? []).map((x) => "- " + x), "", "Actions", ...(d.actions ?? []).map((a) => `- ${a.what} (${a.owner}, ${a.due})`)];\nreturn lines.join("\\n");',
          },
        ],
      },
    },
  },
  {
    ubyss: "task-type@1",
    summary: "Outline, draft and review an article, then approve it before it is used",
    tags: ["writing", "review", "approval"],
    roles: [writer, reviewer],
    taskType: {
      key: "article",
      name: "Article with review",
      description: "Outlines, drafts and reviews an article for approval",
      inputFields: [
        { key: "topic", label: "Topic", type: "text" },
        { key: "audience", label: "Audience", type: "text", required: false },
      ],
      workflow: {
        version: 1,
        steps: [
          { key: "outline", kind: "role", role: "writer", prompt: "Outline an article on {{input.topic}} for {{input.audience | default:\"a general reader\"}}: five headings with one line each.", maxTokens: 600 },
          { key: "draft", kind: "role", role: "writer", prompt: "Write the article from this outline, about 700 words.\n\n{{steps.outline.output}}", maxTokens: 2500, targetWords: 700 },
          { key: "review", kind: "role", role: "reviewer", prompt: "Review this article against its outline. List problems, or say it is ready.\n\nOutline:\n{{steps.outline.output}}\n\nArticle:\n{{steps.draft.output}}", maxTokens: 600 },
          { key: "approve", kind: "approval", title: "Use this article?", show: "{{steps.draft.output}}\n\n---\nReview:\n{{steps.review.output}}", revises: ["draft"] },
        ],
      },
    },
  },
  {
    ubyss: "task-type@1",
    summary: "Translate text and check the meaning survived with a translation back",
    tags: ["translation", "writing"],
    roles: [{ key: "translator", name: "Translator", description: "Translates faithfully", instructions: "Translate faithfully. Keep names, numbers and formatting.", port: "model@1" }],
    taskType: {
      key: "translate-check",
      name: "Translate and check",
      description: "Translates text, translates it back, and lists any change in meaning",
      inputFields: [
        { key: "text", label: "Text", type: "longtext" },
        { key: "language", label: "Into", type: "text", default: "Spanish" },
      ],
      workflow: {
        version: 1,
        steps: [
          { key: "translate", kind: "role", role: "translator", prompt: "Translate into {{input.language}}:\n\n{{input.text}}", maxTokens: 3000 },
          { key: "back", kind: "role", role: "translator", prompt: "Translate into English:\n\n{{steps.translate.output}}", maxTokens: 3000 },
          { key: "compare", kind: "role", role: "translator", prompt: "Compare the original with the translation back. List each change in meaning, or say there is none.\n\nOriginal:\n{{input.text}}\n\nBack:\n{{steps.back.output}}", maxTokens: 600 },
        ],
        output: "translate",
      },
    },
  },
  {
    ubyss: "task-type@1",
    summary: "Look a company up with a search tool and write a one-page brief for a first call",
    tags: ["sales", "research"],
    roles: [{ key: "search", name: "Web search", description: "Any search tool", instructions: "", port: "tool@1" }, analyst],
    taskType: {
      key: "company-brief",
      name: "Company brief",
      description: "Searches for a company and writes a brief for a first call",
      inputFields: [
        { key: "company", label: "Company", type: "text" },
        { key: "goal", label: "What the call is for", type: "text", required: false },
      ],
      workflow: {
        version: 1,
        steps: [
          { key: "search", kind: "tool", role: "search", optional: true, args: { query: "{{input.company}} company news products" } },
          {
            key: "brief",
            kind: "role",
            role: "analyst",
            prompt: "Write a one-page brief on {{input.company}} for a first call about {{input.goal | default:\"working together\"}}: what they do, recent news, likely needs, three questions to ask. Use only the search results; say what is unknown.\n\n{{steps.search.output}}",
            maxTokens: 1500,
          },
        ],
      },
    },
  },
  {
    ubyss: "task-type@1",
    summary: "Clean up a pasted CSV with code and summarise what changed, at no model cost for the cleanup",
    tags: ["data", "code"],
    roles: [analyst],
    taskType: {
      key: "csv-cleanup",
      name: "CSV cleanup",
      description: "Trims, dedupes and counts a pasted CSV, then summarises it",
      inputFields: [{ key: "csv", label: "CSV", type: "longtext" }],
      workflow: {
        version: 1,
        steps: [
          {
            key: "clean",
            kind: "code",
            code: 'const rows = input.csv.split(/\\r?\\n/).map((l) => l.split(",").map((c) => c.trim())).filter((r) => r.some(Boolean));\nconst [head, ...body] = rows;\nconst seen = new Set();\nconst kept = body.filter((r) => { const k = r.join("|").toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });\nreturn { columns: head, rows: kept.length, removed: body.length - kept.length, csv: [head, ...kept].map((r) => r.join(",")).join("\\n") };',
          },
          { key: "summary", kind: "role", role: "analyst", prompt: "Summarise this table in three lines: what it holds and anything odd. Columns: {{steps.clean.output.columns}}. Rows: {{steps.clean.output.rows}}, duplicates removed: {{steps.clean.output.removed}}.\n\n{{steps.clean.output.csv}}", maxTokens: 400 },
        ],
      },
    },
  },
  {
    ubyss: "task-type@1",
    summary: "Write posts for several channels from one announcement, each in its own length and tone",
    tags: ["social", "writing", "approval"],
    roles: [writer],
    taskType: {
      key: "announcement-posts",
      name: "Announcement posts",
      description: "Writes a short post, a long post and an email from one announcement",
      inputFields: [{ key: "news", label: "Announcement", type: "longtext" }],
      workflow: {
        version: 1,
        steps: [
          { key: "short", kind: "role", role: "writer", needs: [], prompt: "Write a post under 280 characters announcing:\n\n{{input.news}}", maxTokens: 200 },
          { key: "long", kind: "role", role: "writer", needs: [], prompt: "Write a 150-word post for a professional network announcing:\n\n{{input.news}}", maxTokens: 500 },
          { key: "email", kind: "role", role: "writer", needs: [], prompt: "Write a short email to customers announcing this, with a subject line:\n\n{{input.news}}", maxTokens: 700 },
          { key: "together", kind: "text", needs: ["short", "long", "email"], template: "Short post\n{{steps.short.output}}\n\nLong post\n{{steps.long.output}}\n\nEmail\n{{steps.email.output}}" },
          { key: "approve", kind: "approval", title: "Use these posts?", show: "{{steps.together.output}}", revises: ["short", "long", "email"] },
        ],
        output: "together",
      },
    },
  },
  {
    ubyss: "task-type@1",
    summary: "Answer a question from your notes or handbook, quoting the passages it used",
    tags: ["knowledge", "answers"],
    roles: [{ key: "handbook", name: "Handbook", description: "A notes folder or search endpoint", instructions: "", port: "knowledge@1" }, analyst],
    taskType: {
      key: "handbook-answer",
      name: "Answer from the handbook",
      description: "Looks a question up in your sources and answers with quotes",
      inputFields: [{ key: "question", label: "Question", type: "text" }],
      workflow: {
        version: 1,
        steps: [
          { key: "find", kind: "lookup", role: "handbook", query: "{{input.question}}", limit: 6 },
          { key: "answer", kind: "role", role: "analyst", prompt: "Answer the question from these passages only, quoting what you use. If they do not answer it, say so.\n\nQuestion: {{input.question}}\n\nPassages:\n{{steps.find.output}}", maxTokens: 800 },
        ],
      },
    },
  },
];

export interface GalleryEntry {
  key: string;
  name: string;
  summary: string;
  tags: string[];
  steps: number;
  roles: string[];
}

const parsed = FILES.map((f) => taskTypeFileSchema.parse(f));

/** What the gallery offers, without the workflows. */
export const galleryList = (): GalleryEntry[] =>
  parsed.map((f) => ({ key: f.taskType.key, name: f.taskType.name, summary: f.summary ?? "", tags: f.tags ?? [], steps: f.taskType.workflow.steps.length, roles: f.roles.map((r) => r.name) }));

/** One gallery file by its key. */
export const galleryFile = (key: string): TaskTypeFile | undefined => parsed.find((f) => f.taskType.key === key);
