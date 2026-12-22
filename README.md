# Ubyss

Ubyss is a self-hosted application for building and running AI workflows. Combine models, tools and human review in a single workflow, then follow each task from the initial request to the finished files.

[Quick start](#quick-start) · [Workflow editor](#workflow-editor) · [Connections](#connections) · [Setup and administration](docs/setup.md)

![Ubyss home showing tasks waiting for review, active workspaces and monthly spending](docs/screenshots/home.png)

## Quick start

From a checkout of this repository, run Docker Compose with the default PostgreSQL configuration.

```sh
docker compose up -d --build --wait
docker compose logs ubyss
```

Open [localhost:8787](http://localhost:8787) and use the setup code from the logs to create the owner account.

For a first run without a provider account, add **Mock model** in Connections and create a workspace from the **Research Brief** template. Submit a topic, then open **Waiting on you** to review the draft. The mock model returns sample text and uses no API credits.

For a local installation without Docker, see [Node.js setup](docs/setup.md#with-node-only-pglite-no-postgres-server). The [desktop app](docs/setup.md#the-desktop-app-tray) can connect to an existing server or start one locally.

<details>
<summary>Explore workspace templates</summary>

Research Brief, Support Triage, Field Research and Content Desk come with predefined roles and steps. Choose a template to preview its workflow and set a monthly budget, or start with a blank workspace.

![Workspace templates with roles, monthly budget and a preview of the Research Brief workflow](docs/screenshots/templates.png)

</details>

## Workflow editor

A workflow defines what happens each time a task runs. In the Research Brief example, a search step gathers material, a researcher prepares notes, an editor writes the draft and a person reviews it. Select any step to change its instructions, inputs or assigned role.

![Research Brief on the workflow canvas with the Draft step and its instructions selected](docs/screenshots/workflow.png)

- Start tasks from a form, a schedule, a webhook or a supported GitHub event.
- Run independent steps in parallel, choose a branch based on a result or repeat steps in a loop.
- Hand work to another workspace, an external agent or an existing automation.
- Generate text, images or video with compatible connections. Preview images, PDFs and other files without leaving the task.

## Approvals and changes

A task can pause for a decision. Review the output, request changes or approve the next step. **Waiting on you** collects pending decisions and questions across workspaces. With Gmail configured, reviewers can also respond by email.

![A research task paused for review with the draft, approval button and change request field](docs/screenshots/task.png)

## Connections

Use local models through Ollama, connect a hosted model provider or add a tool through a REST API or Model Context Protocol (MCP) server. The catalogue shows how each service connects and which credentials it requires.

![The Connections catalogue filtered to Google services, including Gemini, Docs, Sheets, Forms and Gmail](docs/screenshots/connections.png)

The **Free** category distinguishes free plans from limited trials. Groq and OpenRouter Free provide chat options. Wan 2.1 Turbo and Z-Image Turbo use eligible Alibaba Cloud trial credits for video and images. Each user supplies their own key. Provider limits and billing rules apply.

The **Local Bridge** lets workflows use tools on a paired computer, including command-line agents. For voice input, install the local dictation model or select a speech provider in Connections.

## Cost and activity

The workspace map shows which models and agents each workspace calls. The table below it lists calls, failures and spending for the selected period.

![Activity map connecting two workspaces to a model and an agent, with usage totals below](docs/screenshots/map.png)

The optional **Cost-aware planner** (beta) compares estimated costs before a task starts. It can use past results and reviewer feedback to guide model selection. Enable it per workspace under **Settings**.

<details>
<summary>Inspect a single task</summary>

The task timeline separates execution time from time spent waiting for review. It also shows which systems ran, what they cost and where a step failed.

![Task timeline showing the search, research, drafting and review steps](docs/screenshots/trace.png)

</details>

## Documentation

- [Deployment, backups, configuration and tests](docs/setup.md)
- [Integration catalogue and provider requirements](docs/integration-catalogue.md)
- [Local models](docs/local-models.md)
- [Workflow branches and loops](docs/workflow-logic.md)
- [External agents and workflows](docs/agent-workflow-ports.md)
- [Roadmap](docs/after-mvp.md)

Screenshots use sample workspaces and simulated model responses.

## Licence and your own brand

Ubyss is proprietary: all rights are reserved (see [LICENSE](LICENSE)). You may read the code, but copying, modifying, hosting it for others or reselling it needs the copyright holder's written permission.

Running Ubyss under your own name, logo and accent, or inside another product, is a setting rather than a fork: see [Embedding and your own brand](docs/setup.md#embedding-and-your-own-brand). It is for deployments the copyright holder has agreed to; by default the sign-in screen says "Powered by Ubyss", and turning that off is part of that agreement.
