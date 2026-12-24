# Writing workflows

A workflow is data: `{ "version": 1, "steps": [...], "output"?: "<step key>" }`. The exact schema, with every
field, default and limit, is [workflow.schema.json](workflow.schema.json) (generated from the code). This page
is how to use it well.

## Steps

Every step has a `key` (lowercase letters, digits, underscores, starting with a letter; unique) and a `kind`.

| kind | Calls | Key fields | Output |
|---|---|---|---|
| `role` | a model role | `role`, `prompt`, `output` (`text`, `json`, `image`, `video`, `audio`), `maxTokens`, `media`, `schema` (JSON steps: the answer's shape), `attach` (files the model reads); with the budget beta, `targetWords`, `keepModel`, `qualityJudge` | the model's answer, or a file |
| `tool` | one tool of a tool role | `role`, `args` (each value a template), `files` (argument → file links) | the tool's result |
| `lookup` | a knowledge role | `role`, `query`, `limit` | numbered passages with where each came from |
| `agent` | an outside agent (A2A, Claude Code, Codex…) | `role`, `prompt`, `data`, `onQuestion` (`ask`/`fail`), `maxCostUsd`, `attach` (files for the agent) | the agent's answer |
| `assistant` | a model role that calls tools in a loop (the built-in agent) | `role`, `prompt`, `tools` (`{role, tool}` or `{taskType}`), `maxTurns` (1–30, default 8), `memory` (`key`, `window`), `output` (`text`/`json`), `schema`, `maxTokens` | its final answer |
| `vectors` | a model role's embeddings, into the workspace's vector store | `role`, `collection`, `operation` (`add`/`search`/`delete`), `from` (`text`/`files`/`links`), `source`, `doc`, `chunkSize`, `overlap`, `query`, `limit`, `minScore`, `format` | add: chunks stored; search: numbered passages, or JSON |
| `automation` | an outside workflow (n8n, a webhook) | `role`, `inputs`, `files` (input → file links), `maxCostUsd` | its result |
| `workspace` | a task type, here (`"self"`) or in another workspace | `workspace`, `taskType`, `inputs`, `until`, `repeat` | the sub-task's output |
| `ask` | anyone, by email or a workspace channel | `via` (`email`/`channel`), `to` (addresses, a template) or `channelId`, `question` (markdown template), `reply` (`text`, `choice` with `choices`, `form` with `fields`), `timeoutHours` (1–720, default 72) | the answer: text, the chosen word, or the fields as JSON |
| `approval` | a person, or a model role (`decider`) | `title`, `show` (template), `revises` (keys re-run on "changes"), `urgent`, `decider` | — |
| `branch` | nothing (If / Switch) | `value`, `cases[{key,label,when}]`, `mode` (`first`/`all`) | outputs: each case key, `else` |
| `classify` | a model picks a category | `role`, `value`, `categories[{key,label,description}]`, `other` | outputs: each category, `other` |
| `merge` | nothing | `mode` (`first`, `concat`, `json`, `key`, `position`), `separator`, `field` and `keep` (`left`, `inner`, `outer`) for `key` | the merged inputs; a JSON list for `key` and `position` |
| `image` | nothing, no cost (sharp) | `from` (file links) or `canvas`, `each`, `ops` (resize, crop, rotate, flip, overlay, text, adjust, format), `name` | the images it made, as files |
| `media` | nothing, no cost (ffmpeg) | `from` (file links), `action` (frame, trim, join, slideshow, caption, convert), `name`, `timeoutSec` | the files it made |
| `text` | nothing, no cost | `template` | the rendered text |
| `code` | JavaScript in a sandbox, no cost | `code`, `output` (`json`/`text`), `timeoutMs` (100–10,000, default 2,000), `memoryMb` (8–256), `seed` | what it returns |
| `stop` | nothing | `outcome` (`succeed`/`fail`), `message` | ends the task |

An `ask` step sends the question with a one-time link to a reply page (`/r/…`) and waits; the task waits on a
person meanwhile. The first answer is the step's output, and the link stops working. Nobody answering by
`timeoutHours` fails the step: give it an `error` connector to handle that. Email needs SMTP on the server. A
`choice` answer feeds a branch well (`{{steps.ask.output}}` is "Yes" or "No"). Use an approval for people in the
workspace; use ask for anyone else (a customer, a supplier).

Brief fields (`inputFields`) have a `type`: `text`, `longtext`, `number` (`min`, `max`), `email`, `url`,
`date`, `select` (`options`), `checkbox`, `file`; plus `required`, `help`, `default` and `page` (1–20, the page
of a hosted form it sits on). The first field must be `text` or `longtext`.

A `select` can read its choices from an API instead of `options`: `"optionsFrom": { "role": "<a tool role on a REST
API connection>", "path": "/models" }`, plus `list` (dotted path to the list; found by itself when it is the answer,
`data`, `items`, `models` or `results`), `value` and `label` (each item's fields, default `id`) and `contains` (keep
choices with that text). The form loads the list when it opens, with the connection's saved sign-in, so a model list
stays current. Any value is accepted when a task starts; the API turns down one it doesn't know.

A tool step needs no brief field for a model or a fixed choice: the task form offers its settings by itself, read from
the tool (see recipes, Run and follow a task). Add a brief field only when several steps share the value.

An approval with a `decider` is answered by a model instead of a person:
`"decider": { "role": "<a model role>", "criteria": "<what must hold to approve; a template>", "whenUnsure": "ask" }`.
The model reads what the approval shows and the criteria and approves, rejects or (when the step `revises`
something) asks for changes, with a reason. When it is unsure or cannot be reached, the approval goes to people
(`"whenUnsure": "reject"` rejects instead). After one round of changes it asked for on a step, its next
answer goes to people when it would ask again, so a model cannot loop. For "Ask first", the model is also told what the step calls
and what it will send. Any model role works, local or hosted. Write criteria a model can
check from what `show` gives it: the condition to approve, and what means reject.

Every step may also have `needs`, `optional`, `join`, `disabled` and `loop`. Steps that call something take
`retry: { maxAttempts, backoffMs, factor }` and `timeoutMs`. Time spent waiting on people (approvals,
questions, "Ask first", on the step or in sub-tasks under it) does not count against `timeoutMs`. Agent and automation steps are not retried unless
you say so, because outside runs are not idempotent.

## Templates

`{{today}}` is the date the step runs (`2026-12-15`, UTC) and `{{now}}` the moment. Models do not know the date:
give it to any prompt that judges "recent" or "in the last N months".

Prompts, args, queries, values and messages are templates:

- `{{input.<field>}}`: a field of the brief.
- `{{steps.<key>.output}}`: what an earlier step produced. `{{steps.<key>.files}}`: links to its files, one per
  line; `{{steps.<key>.files[0]}}` is the first. `{{steps.<key>.links}}`: public links to the same files, for a
  service outside that must fetch them (a social post, a chat message). Only when the workspace allows public links,
  else the step fails saying so; each lasts 7 days and is made once per file and task. `{{steps.<key>.files}}` need
  a sign-in, so never hand those to services outside.
- In a repeated workspace step: `{{loop.index}}`, `{{loop.item}}`, `{{loop.item.<field>}}`, `{{loop.previous}}`.

**Paths.** Read one field of a JSON output instead of adding a model step to pull it out:
`{{steps.plan.output.reel.voiceover}}`, `{{steps.plan.output.items[0].title}}`, `{{steps.plan.output.items[-1]}}`,
`{{steps.plan.output.items.length}}`. A brief field that holds JSON works the same: `{{input.brand.name}}`. JSON in a
```json fence or after a sentence is found too. A missing field renders empty; an object renders as JSON.

**Filters**, after a bar, in order: `{{now | tz:"Asia/Kolkata" | date:"EEE d MMM HH:mm"}}`.

| Filter | Does |
|---|---|
| `tz:"Area/City"` | shows a date or time in that time zone (IANA names) |
| `date:"pattern"` | formats: `yyyy yy MMMM MMM MM M dd d EEEE EEE HH H mm ss`, `'quoted'` text stays; default `yyyy-MM-dd` |
| `addDays:n`, `addHours:n`, `addMinutes:n` | moves a date or time (negative goes back) |
| `nextWeekday:"tue,wed,thu"` | the next of those days after the date, in its time zone |
| `default:"x"` | used when the value is empty |
| `json`, `join:", "`, `split:","`, `count`, `first`, `last` | lists and JSON |
| `upper`, `lower`, `trim`, `slug`, `truncate:n`, `round:n` | text and numbers |

A quoted value can start a template: `{{"2026-03-01" | date:"d MMMM"}}`. Braces never run code. A reference that
cannot be read (an unknown scope or filter, a bad time zone) is refused when the task type is saved, with the
reason. A step can only read steps that run before it.

## Code steps

A `code` step computes with JavaScript instead of asking a model: a weighted random pick, reshaping JSON, filtering
a list, date maths. Its `code` is a function body, and `return` gives the output.

```json
{ "key": "choose", "kind": "code", "needs": ["plan"],
  "code": "const recent = steps.history.output.products ?? [];\nconst left = input.products.split(\"\\n\").filter((p) => !recent.includes(p));\nreturn { format: pick({ reel: 40, carousel: 35, photo: 25 }), product: shuffle(left)[0] };" }
```

What it can read:
- `input`: the brief, as text fields.
- `steps.<key>.output`: parsed JSON when that step wrote JSON, else its text. `.text` is always the text, and
  `.files` is a list of file links.
- `loop`, `vars` (the variables, secrets left out), `now` and `today`.
- Helpers: `pick({ a: 40, b: 35 })` (a weighted choice), `shuffle(list)` and `console.log`.
- Data helpers, where a key is a field, a dotted path (`"stock.left"`) or a function:
  `sortBy(list, key, "desc")`, `uniqueBy(list, key)`, `groupBy`, `countBy`, `sum(list, key)`, `average`,
  `chunk(list, size)`, `mergeByKey(left, right, key, "left"|"inner"|"outer")`, `zip(a, b)`,
  `compare(before, after, key)` (gives `{ added, removed, changed, same }`) and `by(key)`. Filter and limit with
  `list.filter(…)` and `list.slice(0, n)`.

To join lists without code, use a `merge` step with `mode: "key"` and `field: "sku"` (records with the same
field become one, in connector order; later inputs win) or `mode: "position"` (item by item). Each input must
give a JSON list, or an object holding exactly one list. Anything else fails the step, and an On failure
connector can catch it.

## Files a model reads

A role step's `attach` lists templates that give file links: `{{steps.<step>.files}}` (what an earlier step made)
or `{{input.<field>}}` for a brief field of `"type": "file"`. Up to 20 entries; saving refuses an entry that gives
no files.

- Images (PNG, JPEG, WebP, GIF) and PDFs go to the model as files. Text, CSV, JSON and Markdown files are put in the
  prompt, so any model reads them. Sound, video and other files are refused when the step runs, before any spend.
- The role's model must read what is attached: Claude, GPT and Gemini read images and PDFs; Ollama and LM Studio
  read images only. A model that can't stops the step with a message saying so, before any money is held.
- Each attached file counts as about 1,600 input tokens in the estimate, and a budget plan only moves the step to
  a model the catalog says reads images.
- Image, video and sound steps work from the attached images instead of the images arriving from earlier steps.
- At most 30 MB attached per step.

**Tools, agents and outside workflows** take files too:

- A tool step's `files` maps an argument to file links: `"files": { "image": "{{input.photo}}" }`. Ubyss fills the
  argument in the form the tool's input schema asks for: a base64 string, a data URL (`format: "uri"`), an object
  (its `filename`/`name`, `content`/`data` and `mime_type`/`mimeType` fields), or a list of them for an array.
  A model never types the base64. The step's record keeps only `[file name, type, bytes]`.
- An agent step's `attach` sends the files with the task. A2A agents get file parts (raw bytes with a filename);
  CLI agents (Claude Code, Codex) find them in `.ubyss-inputs/<run>/` in their folder, listed at the end of the
  task. An agent that doesn't take files stops the step before anything is spent.
- An automation step's `files` sends each input as `{ name, mimeType, data, bytes }` (base64), or a list. In
  n8n, a Convert to File node turns it back into a binary file.

A brief's file field holds one file link. Upload the file first (`POST /v1/workspaces/:id/files`), then put its
`url` in the brief. The task keeps the file, and it is deleted with the task. An upload no task claims within a day is deleted.

## Image steps

`"kind": "image"` edits images with no model and no cost. It starts from `from` (a template giving file links:
`{{steps.photo.files}}`, `{{input.photo}}`) or a blank `canvas` (`{ "width", "height", "background" }`) for a card.
With `"each": true` every image is done the same way (up to 50); else only the first. `ops` run in order:

| op | Fields |
|---|---|
| `resize` | `width`, `height` (one or both), `fit` (`cover` fills and crops, `contain` adds bars, `inside`, `outside`, `fill`), `position` (a gravity, or `attention` for the busiest part), `background`, `noEnlarge` |
| `crop` | `left`, `top`, `width`, `height` in pixels; a crop past the edge fails the step |
| `rotate` | `angle`, `background` for the corners |
| `flip` | `direction`: `horizontal` or `vertical` |
| `overlay` | `file` (a template giving a link), `gravity`, `scale` (share of the width), `margin`, `opacity` |
| `text` | `text` (a template), `gravity`, `font` (`sans`, `serif`, `mono`), `bold`, `size` px, `colour`, `background` (a box), `padding`, `width` (wrap, share of the image), `align` |
| `adjust` | `blur`, `sharpen`, `greyscale` |
| `format` | `type` (`png`, `jpeg`, `webp`, `avif`), `quality`; without it, PNG |

Gravities: `centre`, `north`, `northeast`, `east`, `southeast`, `south`, `southwest`, `west`, `northwest`.
Colours: `#rgb`, `#rrggbb`, `#rrggbbaa` or `transparent`. `name` is the file name without the extension (a
template); several images are numbered. Inputs may be PNG, JPEG, WebP, GIF, AVIF or TIFF (not SVG), up to 50
million pixels; nothing larger than 8,000 pixels a side is made. A step that can't do an edit fails with the
reason and is not retried. Later steps read the images as `{{steps.<key>.files}}`: attach them to a model,
post them, or edit them again.

## Media steps

`"kind": "media"` works on video and sound with ffmpeg, with no model and no cost. `from` is a template giving
file links (several lines for a join or a slideshow). Each step does one `action`; chain steps for more:

| `do` | Fields | Makes |
|---|---|---|
| `frame` | `at` (seconds; the middle when left out), `count` (1–20, spread evenly), `width`, `type` (`jpeg`, `png`, `webp`) | images |
| `trim` | `start`, `end` (seconds; the end when left out), `format` | one file |
| `join` | `format`; every file in order, videos at the first one's size | one file |
| `slideshow` | `seconds` each (else a sound's length shared out), `width`, `height`, `format` (`mp4`, `webm`, `gif`); images plus at most one sound | a video |
| `caption` | `text` (a template), `position` (`top`, `middle`, `bottom`), `size`, `colour`, `background` (a box), `from`, `until`, `format` | a video |
| `convert` | `format`, `width`, `fps`, `mute`; a video's sound as `mp3`, `m4a`, `wav` or `ogg` | one file |

Formats: `mp4` (H.264 and AAC), `webm` (VP9 and Opus), `gif`, `mp3`, `m4a`, `wav`, `ogg`. Without `format`, a
file keeps its own kind. `timeoutSec` (default 600, at most 1800) stops a long job. Inputs come to at most
200 MB and each file made to 50 MB. Inputs must be real video, sound or image files: playlists and lists that
name other files are refused. While it runs, the task shows how far it has got. A failed action says why (a trim
past the end gives the file's length) and is not retried. Needs ffmpeg on the server: the Docker image has it;
elsewhere install it or set `UBYSS_FFMPEG`.

## Built-in agent steps

`"kind": "assistant"` gives a model role a set of tools and lets it call them until it answers, at most
`maxTurns` turns. Each entry in `tools` is a tool role with one tool (`{"role": "crm", "tool": "find_contact"}`)
or all of its tools (`"tool": "*"`), or a task type in this workspace (`{"taskType": "research", "description": "…"}`),
which runs as a sub-task. Every call goes through the workspace's rules: a tool on Never is hidden from the model,
one on Ask first waits for a person, and each turn is reserved, settled and in the ledger. Models with native tool
calls (Claude, OpenAI-compatible) use them; others answer in a JSON protocol. `memory` keeps the conversation
under a key (a template, such as `"customer:{{input.email}}"`) across tasks, the last `window` messages. With
`"output": "json"` and a `schema`, a wrong answer gets one fixing retry.

## Vector steps

`"kind": "vectors"` stores and searches text by meaning in the workspace's own Postgres (pgvector), with the
embedding model of a model role (OpenAI-compatible, Ollama). `add` splits `source` (text, files from a brief or
step, or web links) into chunks of `chunkSize` characters with `overlap`, under `doc` (re-adding a doc replaces
it); PDFs, HTML and text are read. `search` returns the `limit` closest chunks scoring at least `minScore`, as
numbered passages or JSON (`format`). `delete` removes a doc, or the collection. `GET /v1/workspaces/:id/collections`
lists collections. Use one embedding model per collection: searches compare only chunks of the same size.

## Variables

`{{vars.name}}` in a template and `vars.name` in code read a variable: the organisation's (Settings, Variables;
`PUT /v1/variables/:key`), or the workspace's own of the same name, which wins (`PUT
/v1/workspaces/:id/variables/:key`, body `{ "value": "…", "type": "text", "description": "…" }`).
`type` says how workflows read the text: `text` (as is), `number`, `boolean` (true/false, yes/no), `list` (one item
a line: `{{vars.products | join:", "}}`, `{{vars.products[0]}}`, `vars.products.length` in code) or `json`
(`{{vars.brand.tone}}`). A value that does not fit its type is refused when saved. Saving a task type refuses a
name that is not a variable there, so add variables first. A variable saved with `"secret": true` is sealed, never
returned, and never readable by templates or code; saving refuses a workflow that names one.

Rules:
- `Math.random` is seeded from the task, the step and the attempt, so the same seed replays the same choices. The
  seed and the logs are kept on the step and shown in the task. Pin `seed` to test a choice.
- `new Date()` and `Date.now()` give the moment the step started.
- There is no network, file system, Node or timer: nothing outside is reachable. To call a service, use a tool step.
- It stops at `timeoutMs` and `memoryMb`. An error fails the step with its line ("Near line 3: TypeError…"); add
  an On failure connector to handle it. It is not retried unless it has `retry`, because the same code fails the
  same way.
- Saving refuses code that does not parse, or that reads `steps.x` where x does not run before it.
- It costs nothing. Use it, not a model step, for any choice that must be random by weight or exact.

## Answer shapes

A role step with `"output": "json"` may add `"schema"`, a JSON Schema for its answer:

```json
{ "key": "plan", "kind": "role", "role": "strategist", "output": "json", "prompt": "Plan today's post for {{input.brand}}.",
  "schema": { "type": "object", "required": ["format", "topic"],
              "properties": { "format": { "enum": ["reel", "carousel", "photo"] }, "topic": { "type": "string" } } },
  "retry": { "maxAttempts": 2, "backoffMs": 0, "factor": 1 } }
```

The model is told the shape. An answer that does not fit fails that attempt (it is still paid for) with reasons
such as `missing "format"`; the next attempt, by the step's `retry`, is shown its last answer and the reasons.
Later steps then read fields safely: `{{steps.plan.output.format}}`. Formats such as `email` are not checked.

## Order and connectors

Without `needs`, a step runs after the one before it in the list. `needs` makes a graph:

```json
{ "key": "review", "kind": "role", "role": "reviewer", "prompt": "...",
  "needs": ["research", { "step": "facts", "type": "if", "when": { "rules": [{ "field": "ok", "op": "true" }] } }] }
```

A connector is a step key (always taken) or an object:
- `type`: `always`, `if` (needs `when`), `else` (taken when none of the `if` connectors from the same step and
  output are), `error` (taken only when the step before failed; the failure is then handled).
- `port`: which output of a `branch` or `classify` step it leaves from. Required from those steps.
- `note`: an instruction to the next step about this input. `label`: shown on the canvas.

`join` decides a step with several connectors: `any` (default; run if at least one was taken), `all`, `first`.

## Conditions

`{ "match": "all" | "any", "rules": [{ "field": "", "op": "contains", "value": "urgent", "ignoreCase": true }] }`

`field` empty tests the whole text; otherwise a JSON path like `score` or `items[0].name` (use `output: "json"`
on the step before). Ops: `contains`, `not_contains`, `equals`, `not_equals`, `starts_with`, `ends_with`,
`empty`, `not_empty`, `gt`, `gte`, `lt`, `lte`, `true`, `false`.

## Loops

On the step where a round ends:

```json
"loop": { "to": "draft", "until": { "rules": [{ "field": "verdict", "op": "equals", "value": "pass" }] }, "max": 3, "onMax": "continue", "carry": true }
```

`to` is this step or one before it. `carry` shows the step at `to` what the last round ended with. Steps after
the loop wait for its last round. Loop guards stop a round that ends exactly where the last one did.

## Repeating a sub-task

On a `workspace` step:
- `{ "mode": "times", "count": 3, "parallel": 3 }`
- `{ "mode": "each", "items": "{{steps.ideas.output}}", "max": 20, "parallel": 3 }` (a JSON array or one item per line)
- `{ "mode": "until", "stopWhen": "DONE", "max": 5 }`

`until: "<step key>"` runs the called workflow only up to that step. A workflow can call itself (`"self"`) if
the inner run stops before reaching the call again. Sub-tasks nest at most 5 deep, 100 per task.

## Pins and notes

`workflow.pins` (drafts only) maps step keys to outputs that test runs use instead of running those steps; any
step but an approval, a branch, a classifier, an image or a media step can be pinned. `workflow.notes` are the
canvas's sticky notes (markdown, a `color`) and group frames (`"kind": "group"`, with `w` and `h`; the first
line of `text` is the frame's title). Neither changes what a task does.

## Validation

Saving checks everything and answers with a message naming the step: unknown steps in `needs` or `revises`,
cycles, a connector from a `branch`/`classify` without `port`, an `if` without rules, an `error` connector from
a step that cannot fail, anything after a `stop`, a loop to a later step, roles of the wrong port, a workspace
step whose task type does not exist, a template that reads a step that does not run before it or an input the
brief does not have. Fix the named step and save again.

## Good shape

- Give each role one job and say it in the role's `instructions`; keep step prompts about this task.
- Put a cheap model (or Ollama) on routing and sorting, a strong one where quality matters.
- Put an `approval` before any step that writes to the outside world (sends, posts, files, deletes), with
  `revises` naming the steps that made what is approved.
- Mark steps whose role may be empty `optional`, and catch steps that may fail with an `error` connector to a
  `text` or `stop` step that says what went wrong.
- Name `output` when the last step is not the result people want.
- Leave `layout` and `notes` alone when editing: they are the canvas.

### Time and external work

- A wait step takes waitFor with mode duration and seconds, time with a local at (YYYY-MM-DDTHH:mm) and timeZone, or webhook. A loop's delay is in seconds.
- A workspace step with detached true returns an array of task IDs. Use once or repeat.mode each. Child tasks keep the caller's policies and a share of the budget.
- A store step takes table, operation (get, set, list, delete), record (the key template) and value (JSON or text). A code step with storeTable can read store[key].
- For HTTP use a tool step with a role bound to the REST API request tool. Set args.method and args.path and optionally args.query and args.body as JSON strings. Set http.method to the same method, http.encoding to json or form and http.response to json, text or file. GET pages start at 1 with pageKey (default page). A JSON array write can use batchSize. At most 50 requests, pauseMs between them. A file response uses a single request. Multi-request output is an array.
- A respond step uses status, headers and a body template. Use file true with a single file URL from that task. Headers accept X- names, Cache-Control, Retry-After and Content-Language. Use the trigger's step reply mode.
- See [NEFOL](../examples/nefol.json) for a weighted campaign pick, frame and publishing approvals, HTTP publishing and cost tracking.
