# MeowSora Desktop Product Requirements

MeowSora lets a developer give a coding task to one bot or a group of bots, follow their work, and inspect
the result in the same conversation. A user should be able to tell who acted, which project changed,
what was verified, and what still needs attention.

This document defines the behavior to build and the outcomes to verify. The [engineering guidelines](../AGENTS.md)
cover implementation and testing. The [build guide](BUILDING.md) and [code signing policy](CODE_SIGNING.md)
cover distribution.

## Product Scope

- **Desktop platforms.** Support macOS on Apple silicon and Windows x64. Linux is unsupported.
- **Local data.** Store contacts, chats, attachments, memories, tasks, settings, and usage on the user's
  computer. Connected models and tools may receive messages, relevant memories, and file contents.
- **Accounts.** Open directly into a chat with Sora, the default bot. Users can configure the app without
  creating a MeowSora account. A model provider may require its own account or API key.
- **Languages.** Offer English and Simplified Chinese. Follow the system by default. Use Simplified Chinese
  for Chinese system locales and English otherwise.
- **Execution.** Every bot has full access under the operating system account running MeowSora.
  The working folder sets the starting directory. It does not restrict file or network access.

MeowSora does not provide hosted execution, cloud sync, mobile clients, human team accounts, billing,
scheduled jobs, voice or video calls, chat-platform integrations, desktop automation, or a full IDE.
Do not reserve interfaces for those features.

### Data Policy Before 1.0

Use a single current format for local storage, chat transfers, settings, and communication between processes.
Before `1.0.0`, these formats may change without backward compatibility. Do not implement migrations, alternate
readers, or fallback fields for retired formats. Revisit this policy when preparing `1.0.0`.

A restart of the same build must retain saved work and recover interrupted tasks. A failed read or invalid
import must leave existing data intact. The app must never silently reset a user's workspace. Installing a
signed update and recovering from a crash are separate requirements from data migration.

## First Use

1. Start with one editable contact, **Sora**, and an empty conversation. Show **Connect model** when a model
   is required. Keep the workspace free of sample conversations and fabricated activity.
2. Let the user choose a provider, sign in if needed, select or enter a model ID, and save the connection.
   A connection failure must leave a clear way to correct the settings and retry.
3. Let the user select a project through **Chat menu → Change folder**. Show the active folder and explain
   what the bot can access before the user entrusts it with work.
4. Accept a request such as “Find the keyboard shortcut handler and suggest a regression test.” Stream
   the response and let the user inspect tool activity without leaving the conversation.

## Bots, Groups, and Chats

A **bot** is a contact with its own instructions and capabilities. A **group** brings bots together under
shared instructions and a working folder. A **chat** is an independent conversation belonging to one bot
or group. A **task** tracks the work started by a request, including any assignments to other bots.

### Contacts

- Let users create a bot through **Create → New bot** or by describing a role to Sora. A requested bot
  must appear as an editable contact. Recommendations for models and tools must reflect their actual
  connection and assignment status.
- Require unique contact and group names regardless of case. Reserve `everyone` and the `@` character for
  mentions. Let users configure each bot's description, instructions, avatar, model, thinking level, working
  folder, Skills, and Model Context Protocol (MCP) servers.
- Support search, pinning, reordering, editing, duplication, archiving, and deletion. A duplicate starts
  with its own chats and memories. Keep the main bot available even if the user renames it.
- Require at least two distinct bots and one coordinator drawn from the members of each group. The same
  bot may belong to several groups. Remove a bot from its groups before deleting it.
- Let the user search and page through members, filter to the current selection, and create a bot inside
  the group editor without losing the unfinished group. Keep membership and the group avatar in sync.

### Independent Conversations

Show one sidebar entry per contact or group. Let the user create, switch, search, rename, and delete chats
within it. Show unread activity, the latest message, and actual work status. Keep back and forward navigation
across contacts and groups.

Each chat owns its messages, attachments, tasks, and model context. While the window is open, preserve the
draft, quoted message, and pending attachments separately for each chat. Changing chats or opening settings
must leave background work running. Require active work to stop before deleting its chat.

### Messages

- Accept text, pasted images, and files selected or dropped into the composer. Allow attachments without
  a caption. Explain how to fix a missing file or a model that cannot accept an image.
- Show copy and reply actions to the left of the timestamp on user and bot messages. Keep quoted replies
  within the same chat. Distinguish queued messages from active work.
- Confirm message and code copies with a checkmark on the clicked button for two seconds. Show copy
  failures on the same button. Neither outcome displays a toast.
- Show a final request error after any automatic retries. Keep partial replies and tool output visible.
  Show only the error and timestamp when there is no content. Keep failed requests read-only in Tasks.
- Render streaming Markdown, highlighted code, copy controls, and expandable tool traces. Show a reasoning
  summary only when the model supplies a public one. Otherwise show the current activity.
- Summarize older context when a conversation approaches the model's limit. Keep the original messages
  readable. Reuse a summary only while the history it covers is unchanged.

## Group Collaboration

### Who Responds

Resolve recipients in order. Explicit mentions take priority over a quoted reply. A reply to a member
targets that member. Apply the group's mode when neither identifies a recipient.

| Mode                  | Behavior without an explicit recipient                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| Coordinator (default) | The coordinator answers directly or delegates work to other members.                                          |
| Auto                  | Select a member based on the request, roles, and tools. Use the coordinator if the selection is inconclusive. |
| Manual                | Ask the user to mention a member or reply to a member's message. Do not dispatch work.                        |

Highlight the same mentions that will receive the message. Match complete member names, including names
that share a prefix. Ignore partial names, email addresses, links, and code. Send `@everyone` to each member
once, even if the message also names individual members. Bot replies and progress notices must never start
an automatic broadcast loop. Manual mode gives the user control of each handoff.

### Delegation and Handoffs

Show the assignee, request, dependencies, and completion check for each step. Start independent work in
parallel. Wait for prerequisite results before starting dependent steps. A handoff carries the relevant
request, files, results, and unresolved issues. Prevent duplicate assignments and circular delegation.
Let users add instructions while work is in progress. Ask for clarification when missing information
prevents the next step.

For example, a developer asks a group to add a clear button that keeps focus in a search field. One bot
edits the component while another prepares a keyboard test. The test runs against the change. A reviewer
checks the result and returns any defect to the author. The coordinator reports the changed files, actual
test results, and remaining issues in the original chat.

### Task Controls and Recovery

| User action or event       | Required outcome                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Send while busy            | Queue the request in its chat. Other chats can continue independently.                                       |
| Cancel a queued request    | Never execute it or include it in future model context.                                                      |
| Pause and resume           | Hold new steps while paused. Show the actual state of in-flight tools. Continue from the next eligible step. |
| Stop one task or the group | Stop dispatching work and request cancellation of active operations. Identify anything that could not stop.  |
| Group assignment failure   | Keep completed results and report the failure. Skip dependent steps and let independent work finish.         |
| Unexpected exit            | Mark unfinished work as interrupted. Restore available output on launch without repeating completed actions. |

**Tasks** shows active, queued, paused, waiting, failed, and interrupted work, along with group assignments.
Link each entry to its conversation. Keep completed ordinary replies in chat history. Cancellation leaves
completed file edits and external actions in place.

## Project Work and File Recovery

Use the bot's folder for private chats and the group's folder for group work. Fall back to the app's default
workspace only when no folder was selected. If a selected folder disappears, ask for a replacement before
running commands. Preserve the working folder chosen when the request was submitted.

- Let bots read, search, create, edit, move, and delete files, run commands and tests, install dependencies,
  and use Git. The app adds no permission levels or per-operation approval prompts. Operating system and
  service permissions still apply.
- Give bots one shell tool per platform. Use PowerShell on Windows, preferring PowerShell 7 over Windows
  PowerShell, and Bash on macOS. Chat, file edits, command execution, and file recovery must work without
  Git. Require Git only for Git operations, including status, diffs, and cloning GitHub skill repositories.
- Let users browse files, preview text, open files externally, and inspect Git status and diffs. Show the
  command, working directory, output, exit status, and associated task when available.
- Serialize tracked edits to the same path. Recheck the observed file contents before writing. If another
  process changed the file, preserve its edit and report the conflict.
- **View changes** shows a tracked diff and its originating task. Restore file contents only if the current
  file still matches the recorded result. Never overwrite a later edit or follow a replacement symlink.
  Restoration cannot recover file metadata or reverse external actions.

Shell change tracking compares snapshots of eligible text files. Each scan covers up to 2,000 entries and
8 MiB, with a 256 KiB limit per file and up to 40 recorded changes per command. Exclude hidden paths, common
build directories, links, binary files, and sensitive files. Explain when a scan is incomplete or commands
overlap. Do not offer automatic restoration when the change cannot be attributed safely.

## Models and Extensions

### Provider Connections

**Settings → Providers** manages connections, credentials, model discovery, manual model IDs, connection
tests, and the default model. Show only authentication choices that the provider supports.

- Support API keys, custom base URLs, OpenAI-compatible endpoints, and providers such as OpenRouter.
  Connect to local models through user-managed services such as Ollama and LM Studio.
- For supported subscriptions, offer browser or device sign-in, cancellation, renewal, sign-out, and
  reconnection. Give users a way to continue when a browser callback cannot complete.
- Resolve an explicit bot model first and otherwise use the global default. Group members retain their own
  selections. Record the model used for a response and keep queued requests bound to the model selected
  at submission.
- If a selected model becomes unavailable, retain the selection and ask for a replacement. Never silently
  switch providers. Explain when changing providers may send conversation context to a new service.

### Skills and MCP Servers

A **Skill** supplies instructions from a folder containing `SKILL.md`. Support installation from a local
folder, a GitHub folder, or a public skill URL. Show the source, content, and status. Allow updates,
assignment, disabling, and removal. Bots can select an enabled, assigned Skill or the user can invoke it
from the `/` menu.

An **MCP server** supplies tools or resources. Accept individual configurations
and JSON imports. Support local stdio and remote Streamable HTTP, environment variables, headers, and OAuth.
Let users edit, test, enable, disable, reconnect, assign, and remove servers. Show connection state, tools,
resources, and invocation results. Keep saved secrets hidden when editing a configuration. Release connections
and child processes when their work ends.

Browser tasks require a Playwright MCP server installed, connected, and assigned by the user. Do not bundle
a browser panel or silently install a service. If it is unavailable, explain how to configure it and continue
independent work. The project's own Playwright tests run separately.

## Memory, Data, and Usage

### Memory Boundaries

| Scope   | Eligible conversations                                   | Example                     |
| ------- | -------------------------------------------------------- | --------------------------- |
| Global  | All bots and groups, only when explicitly saved globally | A preference for pnpm       |
| Bot     | Private chats with the same bot                          | A reviewer's report format  |
| Group   | Chats belonging to the same group                        | An agreed division of work  |
| Project | Bots and groups linked to the same project folder        | A repository's test command |

Recall relevant facts and pinned preferences only within their scope. Support explicit saves, automatic
capture of durable decisions, corrections, and deduplication. Keep private messages and bot-specific memory
out of group context. Never store credentials as memories.

**Memory** lets users search by scope, inspect the source, add or edit a fact, delete it, or clear a scope.
Remove deleted facts from retrieval immediately. A project command must stop influencing the bot when it
moves to an unrelated project.

### Local Storage and Transfer

Protect saved provider credentials and MCP secrets. Keep them out of logs, model-visible diagnostics, and
ordinary exports. Never send stored values back to the settings form. Tell users what a provider or tool
can receive. Update requests to GitHub must exclude chats, project files, and model credentials.

**Settings → Data** exports contacts, chat text, and memories as JSON. Exclude credentials, attachments,
tasks, tool traces, usage, provider connections, Skills, and MCP servers. Warn that contact instructions
and local paths can travel with the file. Validate references before import, preview additions and skipped
records, and require confirmation. Skip IDs that already exist. Imported contacts start with no Skills or
MCP servers assigned.

### Usage and Subscription Limits

- Count each model call once, including routing, summaries, delegation, and retries. Attribute calls to the
  correct connection and model. Report input, output, cache reads, cache writes, and total tokens.
- Show totals and model subtotals in **Usage**. Default to the past year. Offer today, the last 7 days,
  the last 30 days, and all time. Keep per-call accounting out of message bubbles.
- Keep the activity calendar fixed to the past year through today, including leap days. Use local dates.
  Let users inspect days with a pointer or keyboard. Distinguish missing usage from a day with no calls.
- Show known totals and the number of calls reporting usage. Display **Unavailable** for missing values.
  Show an estimated USD cost only when pricing and usage data cover the selected calls.
- For a connected Codex subscription, show the lowest remaining percentage above Settings. Reveal each
  window and reset time on hover or focus. Allow manual refresh. Show an exhausted limit as 0% and hide
  the indicator when there is no valid reading.

## Desktop Experience

### Layout and Interaction

- Keep the navigation rail visible. **Agents** returns to the current chat. **Tasks**, **Skills**, **MCP**,
  **Memory**, **Usage**, and **Settings** open their respective pages. Selecting the active destination
  preserves its state.
- Let the sidebar scroll, resize, and collapse independently. Keep back and forward controls accessible.
  On macOS, place the sidebar toggle near the native window controls. Align header controls across panes.
- Show members, tasks, tools, files, and diffs on demand. On narrow windows, open details as a drawer
  and keep the composer usable. Settings occupies the conversation area, with searchable categories and
  independent scrolling. Closing it or pressing Escape restores the chat, draft, and sidebar state.
- Use a neutral light or dark palette with distinct window chrome and content surfaces. Retain brand and
  avatar colors. Reveal timestamps and message actions on hover or keyboard focus without moving the text.
  Use the creation time for empty chats. Show transient notifications at the lower right.
- Align bot messages left and user messages right. In groups, align the top of the avatar with the name
  line and center activity dots below the avatar. Align names, tool records, errors, and bubble edges.
- Group consecutive prose into a single bubble. Give each top-level table and code block its own bubble
  in reading order. Preserve nested lists and quotations. Allow wide tables and unwrapped code to scroll
  independently. Share one set of message actions and one timestamp across the reply.
- Expand the composer for wrapped lines and attachments. Put file attachment on the left and send or stop
  on the right. Keep model and working folder selection in settings. Highlight valid mentions in blue.

### Visual Measurements

Use these dimensions at the default interface scale. Preserve keyboard focus and legibility as the window
changes size.

| Element              | Target                                                                       |
| -------------------- | ---------------------------------------------------------------------------- |
| Navigation rail      | 52 px wide with 20 px icons                                                  |
| Title bar            | 38 px high with 16 px icons and 28 px hit areas                              |
| Sidebar              | 8 px outer gutters, search and create controls on one row, 1 px pane divider |
| Contact rows         | 62 px high with 46 px avatars and 4 px between rows                          |
| Message list         | 8 px top, 12 px sides, 24 px bottom, 12 px before each independent message   |
| Group message avatar | 36 px with an 8 px gap to the bubble                                         |
| Group member name    | Regular 12 px type on a 16 px line, 2 px above the first block               |
| Chat bubbles         | 12 px corner radius for users and bots, 6 px between bubbles in one reply    |
| Composer             | 48 px high for a single line without attachments                             |

### Avatars and Motion

Support uploaded photos and animated Bloub avatars with Flat and Plush styles, shapes, colors, expressions,
and randomization. Save the selected appearance. Compose group avatars from current members, using a pair,
an inverted triangle, or a two-row arrangement for up to four members. Show the remaining count in larger groups.

Reflect real activity, including connecting, thinking, reading, editing, running tools, delegating, waiting,
and failure. Keep status understandable with motion disabled. Pause offscreen animation, respect reduced
motion, and avoid replaying history or animating every token. Aim for 100–150 ms for small interactions and
150–250 ms for panels. Keep the [Bloub license](../resources/Bloub-LICENSE.txt) with distributed assets.

### System Integration and Updates

- Apply language and theme changes immediately and retain them across restarts. Preserve the original text
  of messages, user names, code, and paths. Offer system, light, and dark appearance modes.
- Support native window controls, keyboard shortcuts, context menus, launch at login, unread indicators,
  task notifications, the macOS menu bar, and the Windows tray. Use the
  [brand artwork](../resources/branding/logo.svg) in About and the [platform icons](BUILDING.md#app-icons)
  for packaged builds.
- When background work is enabled, closing the window hides it and keeps tasks running. Quitting ends
  the application. Reopening the window returns to the workspace.
- Signed stable builds check GitHub Releases at startup when automatic checks are enabled. Let users turn
  off automatic checks in **General** and check manually in **About**. Show download progress, verification
  failures, and a retry action. Offer restart when the update is ready or install on quit. Never install a
  failed download. Preview and test builds require manual installation.

## Technical Boundaries

Use one TypeScript codebase for both platforms. Keep platform-specific behavior at the desktop boundary.

- **Desktop and tools.** Electron manages windows, system integration, and updates. Run Pi sessions, tools,
  and task coordination in a separate worker so the interface stays responsive during long requests.
- **Interface.** Use React, Zustand, Tailwind CSS, and the project's shadcn/ui components built on Base UI.
  Keep streaming updates scoped to the correct chat. Use Motion for transitions and Bloub for avatars.
- **Communication.** Expose only the required operations through the preload bridge. Validate incoming
  requests with Zod. Preserve stable identifiers across chats, tasks, tool events, and file changes.
- **Persistence.** Store records in SQLite, index searchable text with FTS5, and associate local attachments
  with stable IDs. Use Electron's `safeStorage` to protect the key for the credential vault. If the system
  keychain is unavailable, explain how to recover access without writing secrets in plain text.

## Release Acceptance

Check each platform's installer on its target system using an isolated profile, a disposable project, and
controlled model and tool responses. Record the platform, result, and any unverified scenario. The following
checks define observable outcomes for release review.

| Scenario                   | Pass condition                                                                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install and launch         | The installer passes its platform checks. Sora opens without registration. A project path containing spaces and non-ASCII characters works.          |
| Configure and restart      | A saved model choice, avatar, language, and theme survive a restart of the same build. A missing provider gives a recovery action.                   |
| Switch chats               | Two chats with one bot keep separate history and drafts. A running task continues when the user opens another chat.                                  |
| Route group messages       | All three modes resolve the intended recipients. Mentions match highlighting. Quoted replies and broadcasts never cause duplicate dispatch.          |
| Delegate work              | Independent assignments can overlap. A dependent step waits for its inputs. A failed assignment leaves completed work untouched.                     |
| Pause, cancel, and recover | Pausing holds new work. A cancelled queued request never reaches a model. An interrupted command stays visible without running again.                |
| Edit and restore           | A tracked edit shows a diff and can be restored. A later external change survives a restore attempt.                                                 |
| Connect tools              | An assigned Skill and MCP tool work. Disconnecting releases the service. Missing browser tools leave other tasks usable.                             |
| Protect data               | Private memory stays private. A transfer omits secrets, previews duplicates, and preserves existing records.                                         |
| Account for usage          | Routing and retries count once each. A missing reading and a genuine zero produce visibly different results.                                         |
| Navigate the desktop       | Keyboard focus, narrow layouts, long conversations, reduced motion, tray behavior, and window close versus quit remain usable.                       |
| Update and uninstall       | A stable build reports progress and handles a failed check. A preview skips automatic updates. The platform's normal uninstall flow removes the app. |
