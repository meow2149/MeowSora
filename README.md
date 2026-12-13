<p align="center">
  <img src="resources/icons/app-icon.png" width="112" height="112" alt="MeowSora app icon">
</p>

<h1 align="center">MeowSora</h1>

<p align="center">A desktop app for macOS and Windows where you can write and test code with one AI assistant or a group.</p>

<p align="center">
  <a href="https://github.com/meow2149/MeowSora/releases"><strong>Download MeowSora</strong></a> ·
  <a href="#installation">Installation</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

## Installation

Open [GitHub Releases](https://github.com/meow2149/MeowSora/releases). Under **Assets**, download the file
for your computer. The version number appears in place of `<version>`. Linux is unsupported.

| Computer               | Download                       | Install                                                |
| ---------------------- | ------------------------------ | ------------------------------------------------------ |
| Mac with Apple silicon | `MeowSora-<version>-arm64.dmg` | Open the disk image and drag MeowSora to Applications. |
| Windows x64 PC         | `MeowSora-<version>-x64.exe`   | Double-click the installer and follow the prompts.     |

**On Windows**, look for a release with an `.exe` file. Windows installers are published separately after
signing. To let assistants run shell commands, install [Git for Windows](https://gitforwindows.org/) with Bash.

You don't need a MeowSora account. To start chatting, connect your preferred model service or run a model
locally with [Ollama](https://ollama.com/download) or [LM Studio](https://lmstudio.ai/download).

## Features

Ask MeowSora to explain an unfamiliar project, fix a bug, or add a feature. You can follow each assistant's
work and review the changes in the same conversation.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/group-chat-dark.png">
  <img src="docs/images/group-chat-light.png" width="100%" alt="A group chat where Nova adds an Escape shortcut, Pip reports three passing tests, and Sora explains how to try it.">
</picture>

<p align="center"><em>In this example, Nova makes Escape clear the search box, Pip tests that the cursor stays in place, and Sora summarizes the result.</em></p>

| What you can do                     | How it works                                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Work directly on a project**      | Choose a folder. Ask an assistant to find code, edit files, run commands, or test a change. Attach files and screenshots for context.           |
| **Give assistants different roles** | Give each assistant its own instructions, model, and tools. Mix online and local models in one group.                                           |
| **Split a task across a group**     | Let a coordinator assign work, let the app pick a specialist, or choose who replies with `@name`. Independent tasks can run in parallel.        |
| **Review and control the work**     | Inspect commands, test output, and file changes in chat. Open **Tasks** to pause, resume, stop, or retry unfinished steps.                      |
| **Keep chats separate**             | Start several chats with the same assistant. Use **Memory** to save preferences for one assistant, a group, a project, or everyone.             |
| **Add tools and instructions**      | Use **Skills** for reusable instructions and **MCP** to connect tools. Website browsing requires a Playwright MCP server you set up and assign. |
| **Track model usage**               | See token usage by day and model in **Usage**, with cost estimates when pricing is available.                                                   |

## Quick start

> [!IMPORTANT]
> Assistants can read and change files, run commands, and use connected services with your system account's
> permissions, without asking before each action. The working folder sets where work starts. It does not
> restrict access. Try a copy of a project first.

1. Open MeowSora and click **Connect model**. Choose a provider, an OpenAI-compatible
   API, Ollama, or LM Studio. For a local model, start its server first.
2. Sign in or enter an API key if prompted. Select or enter a model ID and click **Test connection**.
   Once the test succeeds, click **Save connection**.
3. Press **Esc** to return to Sora, your first assistant. Choose **Chat menu (⋯) → Change folder**
   and select your project. Try this request.

> What does this project do? Show me the three files I should read first and explain why. Leave the files unchanged.

To try a group, use **Create (+) → New bot** to add a reviewer named Nova. Choose **Create (+) → New group**,
select Sora and Nova, and set the group's working folder. Type `@Nova` to ask Nova directly or `@everyone`
to hear from both.

## Data and privacy

MeowSora keeps chats, attachments, tasks, memories, and settings on your computer. Connected models and
tools can receive your messages, relevant memories, and file contents. Review Skills and MCP servers before
enabling them.

<details>
<summary>What can I export or restore?</summary>

**Settings → Data → Export chat data** saves contacts, chat text, and memories. The file can contain
instructions and local paths. It excludes credentials, attachments, tasks, usage, tool logs, connections,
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
If a model stops responding, check its connection in **Settings → Providers**.
To [report a problem](https://github.com/meow2149/MeowSora/issues/new),
include your operating system, app version, and steps to reproduce it. Remove private information first.

## Build from source

Use Git, Node.js 24.23 or newer, and the pnpm version in [package.json](package.json).

```sh
git clone https://github.com/meow2149/MeowSora.git
cd MeowSora
pnpm install --frozen-lockfile
pnpm dev
```

[Build and test guide](docs/BUILDING.md) · [Product requirements](docs/PRD.md) · [Engineering guidelines](AGENTS.md)

## Credits and license

MeowSora uses [Pi](https://github.com/earendil-works/pi) to run coding assistants and
[Bloub](https://github.com/NorbertBodziony/bloub) for animated avatars.

MeowSora is licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own
licenses, including [Pi](resources/Pi-LICENSE.txt), [Bloub](resources/Bloub-LICENSE.txt), and
[Lobe Icons](resources/LobeIcons-LICENSE.txt). Please label unofficial builds clearly and avoid implying
project endorsement.
