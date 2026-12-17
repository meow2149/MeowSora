<p align="center">
  <img src="resources/icons/app-icon.png" width="112" height="112" alt="MeowSora app icon">
</p>

<h1 align="center">MeowSora</h1>

<p align="center">A desktop app for macOS and Windows where you can write and test code with one AI assistant or a group.</p>

<p align="center">
  <a href="https://github.com/meowsora/meowsora/releases"><strong>Download MeowSora</strong></a> ·
  <a href="#installation">Installation</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

## Installation

Download MeowSora from [GitHub Releases](https://github.com/meowsora/meowsora/releases).
Choose the `.dmg` for a Mac with Apple silicon or the `.exe` for Windows x64.

MeowSora includes the Codex engine. Sign in with ChatGPT in your browser to use the OpenAI models
available to your account. You can use MeowSora whether or not the Codex app or CLI is installed.

## Features

Ask MeowSora to explain an unfamiliar project, fix a bug, or add a feature. You can follow each assistant's
work and review the changes in the same conversation.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/group-chat-dark.png">
  <img src="docs/images/group-chat-light.png" width="100%" alt="A group chat where Nova adds an Escape shortcut, Pip reports three passing tests, and Sora explains how to try it.">
</picture>

<p align="center"><em>In this example, Nova makes Escape clear the search box, Pip tests that the cursor stays in place, and Sora summarizes the result.</em></p>

| What you can do                     | How it works                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Work directly on a project**      | Choose a folder. Ask an assistant to find code, edit files, run commands, or test a change. Attach files and screenshots for context. |
| **Give assistants different roles** | Give each assistant its own instructions, OpenAI model, and reasoning effort.                                                         |
| **Split work across a group**       | Choose a coordinator or address members directly with `@name`. Independent steps can run in parallel.                                 |
| **Review and control the work**     | Inspect commands, test output, and file changes in chat. Send more instructions during a reply or stop it.                            |
| **Keep chats separate**             | Start several chats with the same assistant. Scope a memory to an assistant, a group, a project, or everyone.                         |
| **Add tools and instructions**      | Install Skills and connect MCP servers in **Extensions**. All assistants can use enabled extensions.                                  |
| **Track model usage**               | Check **Settings → Usage** for token counts by day and model. The sidebar shows remaining account quota when available.               |

## Quick start

> [!IMPORTANT]
> Assistants can read and change files, run commands, and use connected services with your system account's
> permissions, without asking before each action. The working folder sets where work starts. It does not
> restrict access. Try a copy of a project first.

1. Open MeowSora and click **Sign in with ChatGPT**. Complete the sign-in in your browser.
2. In **Settings → Account & model**, choose your default model and reasoning effort or keep the account defaults.
3. Press **Esc** to return to Sora, your first assistant. Choose **Chat menu (⋯) → Change folder**
   and select your project. Try this request.

> What does this project do? Show me the three files I should read first and explain why. Leave the files unchanged.

To try a group, use **Create (+) → New bot** to add a reviewer named Nova. Choose **Create (+) → New group**,
select Sora and Nova, and set the group's working folder. Type `@Nova` to ask Nova directly or `@everyone`
to hear from both.

## Data and privacy

The bundled Codex engine uses a dedicated MeowSora data directory for sign-in, configuration, and
conversation history. It does not import your Codex profile. Each group member has a separate session.
MeowSora stores the shared group conversation, searchable chat index, attachments, memories, and settings
locally. Signing out leaves local data on this computer.

OpenAI and the tools you use can receive messages, relevant memories, and file contents. Review Skills
and MCP servers before enabling them. Use environment variable names for MCP secrets or sign in with
the server's supported OAuth flow.

<details>
<summary>What can I export or restore?</summary>

**Settings → Data → Export chat data** saves contacts, chat text, and memories. The file can contain
instructions and local paths. It excludes credentials, attachments, usage, tool logs,
and extensions. Import previews the file and skips existing records.

**View changes** lets you inspect and restore tracked edits. MeowSora preserves later edits to the same
file. Restore only covers file contents. It cannot undo actions on external services. Command tracking
covers a limited set of small text files, so keep a separate backup of important work.

</details>

<details>
<summary>How do updates work?</summary>

Signed stable builds check for updates at startup and download them in the background. Open **Settings → About**
to check progress, retry, or restart to install. You can also install on quit. Disable automatic checks
in **Settings → General**. Preview and test builds require manual updates.

Update requests go to GitHub Releases and exclude chats, files, and model credentials. GitHub receives
network information such as your IP address. See [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)
and the [MeowSora code signing policy](docs/CODE_SIGNING.md).

</details>

## Help

Switch between English and Simplified Chinese or change the theme in **Settings → General**.
If a model stops responding, refresh the available models in **Settings → Account & model**.
To [report a problem](https://github.com/meowsora/meowsora/issues/new),
include your operating system, app version, and steps to reproduce it. Remove private information first.

## Build from source

Use Node.js 24.23 or newer and the pnpm version in [package.json](package.json).

```sh
git clone https://github.com/meowsora/meowsora.git
cd meowsora
pnpm install --frozen-lockfile
pnpm dev
```

[Build and test guide](docs/BUILDING.md) · [Product requirements](docs/PRD.md) · [Engineering guidelines](AGENTS.md)

## Credits and license

MeowSora uses [OpenAI Codex](https://github.com/openai/codex) to run coding assistants and
[@meowsora/bloub](https://www.npmjs.com/package/@meowsora/bloub) for animated avatars.

MeowSora is licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own
licenses, including [Codex](resources/Codex-LICENSE.txt), [ripgrep](resources/Ripgrep-LICENSE.txt), [Bloub](resources/Bloub-LICENSE.txt), and
[Lobe Icons](resources/LobeIcons-LICENSE.txt). Please label unofficial builds clearly and avoid implying
project endorsement.
