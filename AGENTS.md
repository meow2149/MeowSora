# MeowSora Engineering Guidelines

Prioritize correctness, clarity, simplicity, and maintainability. Design for current requirements, fix problems
at their source, and make data ownership explicit. Write code that another contributor can understand and change.

These rules apply throughout the repository, including tests. Apply them to new and changed code even when
nearby code follows a different style. Keep unrelated files and the user's existing changes intact.

## Scope and Design

- MeowSora supports **macOS and Windows only**. Linux is unsupported. Do not add Linux-specific code,
  fallbacks, packaging targets, or test requirements.
- Read the relevant [product requirements](docs/PRD.md), implementation, callers, and tests before editing.
- Choose the simplest design that meets the actual requirements. If a data model, API, or control flow causes
  the problem, correct it at the source. Avoid special cases in callers that conceal the underlying defect.
- Keep the task focused. Refactor as deeply as necessary within that scope and update every affected caller.
  A smaller diff does not justify keeping two implementations or adding an adapter for an obsolete contract.
- Check the latest official documentation when choosing APIs or working with unfamiliar behavior. Use
  modern syntax and recommended stable APIs supported by the project's actual dependencies and runtimes.
- Remove obsolete code, unused dependencies, and temporary debugging output within the task's scope.
  Preserve the shared UI library as described under [React and Tailwind CSS](#react-and-tailwind-css).
- Keep temporary scripts and build output out of commits. Add tools, configuration, or documentation only
  when needed for the task. Do not create unsolicited reports or migration guides.
- Write this file and the guides in `docs/` in English. Make instructions understandable without the
  conversation that prompted them.

## Before 1.0

Until MeowSora releases `1.0.0`, breaking changes are allowed. Maintain one current data model and one
implementation of each behavior. This policy takes precedence over any conflicting migration or backward
compatibility requirement in project documentation. Revisit the policy when preparing `1.0.0`.

- Do not add backward compatibility for earlier MeowSora releases. This rule also applies to persistence,
  settings, IPC contracts, and update flows.
- Do not add migrations, version checks, legacy aliases, dual readers or writers, or fallback values solely
  to accept obsolete data. Do not make required fields optional for that purpose.
- Replace superseded definitions and implementations. Update producers, consumers, tests, fixtures, and
  documentation together. Remove tests that exist solely to exercise retired formats.
- Describe current behavior directly. Omit historical version comparisons, past limitations, and upgrade
  workarounds from code, comments, UI copy, and documentation.
- Preserve data across restarts of the current build. Keep crash recovery, external protocol support, input
  validation, and update discovery working. Never delete or reset real user data without explicit authorization.

## Architecture

Keep related code together. Split a module when it takes on independent responsibilities or when extracting
a cohesive unit makes the calling code easier to follow. Keep a short, continuous operation in one place.

- Give each module a clear purpose. Avoid catch-all utility files, deeply nested directories, and files that
  only forward calls or re-export other modules.
- Introduce abstractions for concrete needs. Avoid speculative extension points, single-use wrappers, and
  generic frameworks for one feature. A little duplication is acceptable when the cases change independently.
- Keep platform differences near the system APIs that require them. Share business logic across both platforms.

### Data Ownership

- Give each business fact one authoritative source. Derive values when possible. For example, derive
  `isRunning` from the task status instead of storing a separate flag that can disagree with it.
- Define shared contracts and validation rules once. If another process needs a copy, make it clear who
  owns the data and how consumers receive updates.

### Electron Boundaries

- `src/main` owns system access, persistence, application services, and worker coordination.
- `src/preload` exposes only the IPC operations the renderer needs through the existing bridge.
- `src/renderer` owns React views, user interactions, and UI state.
- `src/shared` holds cross-process contracts, schemas, and logic that can run in either process.

Validate data at trust boundaries, including IPC and external services. Keep credentials out of renderer
state, logs, and ordinary data exports.

## Dependencies

Use the pnpm version pinned in `package.json` for installs, scripts, and scaffolding.

- Run `pnpm install --frozen-lockfile` to reproduce the dependencies in a checkout.
- Use `pnpm add <package>`, `pnpm add -D <package>`, `pnpm remove <package>`, or `pnpm update <package>`
  to change dependencies. Use `pnpm exec` for local tools and `pnpm dlx` for one-off tools.
- Never edit dependency entries in `package.json` by hand. Let pnpm generate `pnpm-lock.yaml` and include
  any resulting lockfile changes with the dependency change.
- Check native APIs and existing dependencies first. When a new dependency is justified, choose the latest
  compatible stable release. Keep unrelated upgrades out of the change.

## TypeScript and JavaScript

### File Layout and Exports

- Put all imports at the top. Use `import type` for type-only imports. Leave exactly one blank line after
  the last import.
- Put all file-level type aliases, interfaces, and ambient type declarations in one section immediately
  after the imports. If the file has no imports, start with the types. This includes types inferred from
  schemas declared later in the file.
- Leave one blank line after the type section. Declare runtime values, functions, components, and classes
  below it. Group related variables by purpose and declare them near their first use.
- Put **all exports at the end of the file**. Declare functions, components, classes, variables, and types
  locally. Never attach `export` to their declarations.
- Prefer named exports. Export only the public members that callers need. The shared UI library keeps
  its full public API even when the application uses only a subset.
- When a module exports both values and types, use one `export { ... }` statement for values, followed by
  a separate `export type { ... }` statement for types. Never mix type specifiers into the value export.
- When a tool requires a default export, declare the value first and place `export default name` at the end.

```ts
import { z } from 'zod'

type Draft = z.infer<typeof draftSchema>

const draftSchema = z.object({
  text: z.string(),
  attachmentIds: z.array(z.string()),
})

function canSend(draft: Draft): boolean {
  // An attachment can be sent without a caption.
  if (draft.attachmentIds.length > 0) {
    return true
  }

  return draft.text.trim().length > 0
}

export { canSend, draftSchema }
export type { Draft }
```

### Function Declarations

- Use named `function` or `async function` declarations for ordinary functions, including helpers, standalone
  event handlers, and custom hooks. Do not assign arrow functions to variables for these definitions.
- Reserve arrows for cases that require lexical `this` or where a short callback is clearly easier to read
  inline. Examples include `messages.map((message) => message.id)` and `onClick={() => setOpen(true)}`.
- Extract callbacks with multiple responsibilities, complex branches, or substantial business logic into
  named function declarations.
- Always declare React components with a named `function`, even for a single JSX element. Never use an
  arrow function to define a component, including inside a wrapper such as `memo`.

### Readability and Control Flow

- Follow the repository's Oxfmt and Oxlint settings. Use two-space indentation, single quotes, no trailing
  semicolons, and the configured print width of 108.
- Use descriptive English names. Use `camelCase` for functions and variables, `PascalCase` for types and
  components, and `kebab-case` for new files and directories where the framework allows it.
- Name values that express business rules, limits, timeouts, or configuration. Keep obvious literals inline
  when a constant would add no useful context.
- Separate distinct steps with a blank line. Group related declarations, then separate validation, data
  preparation, side effects, and the final result where those steps are distinct.
- Leave exactly one blank line between consecutive functions, including nested functions, React components,
  and class methods. If a function has a leading comment, put the blank line before the comment and keep
  the comment directly above the function.
- Always use braces and multiline bodies for `if`, `else`, and loops, even for a single statement.
  Put each `return`, `throw`, `break`, or `continue` on its own line inside the block.
- Prefer early returns to deep nesting. Name complex conditions and avoid nested ternaries.
- Expand business objects, configuration, nested structures, and complex type definitions across multiple
  lines. Put one property per line. Short, obvious groups such as `{ x, y }` may stay inline.
- Break long argument lists, arrays, and JSX props across lines when doing so makes them easier to scan.

Group declarations by purpose. Identify the chat and its owner before loading the chat's history.

```ts
const thread = db.get('thread', threadId)
const owner = db.get('profile', thread.owner)

const messages = db.all('message', thread.id)
const tasks = db.all('task', thread.id)
```

### Comments

- Write code comments **only in English**. Chinese and mixed-language comments are prohibited.
- In JavaScript and TypeScript, use `//` exclusively. For longer comments, use consecutive `//` lines.
  Do not use JSDoc, TSDoc, or block comments.
- Make each comment self-explanatory. Name the behavior or constraint, explain why it matters, and include
  the consequence when it would otherwise be easy to miss.
- Explain non-obvious business rules, lifecycle ordering, concurrency, platform behavior, and API constraints.
  Place the explanation next to the code it applies to.
- Keep comments concise. Avoid restating obvious operations, narrating edits, or leaving disabled code behind.
  Update or remove comments when the logic changes.

### Types and Errors

- Use precise types and let TypeScript infer obvious ones. Derive types from schemas when both describe
  the same data. Represent mutually exclusive states with discriminated unions where useful.
- Use `unknown` for untrusted input and narrow it before use. Avoid `any`, unchecked assertions, non-null
  assertions, and suppression directives that conceal type errors.
- Validate input once at the appropriate boundary. Let internal code rely on the validated contract.
  Fix incorrect assumptions at their source instead of adding chains of optional access and fallback values.
- Handle expected failures where the code can recover, add useful context, or inform the user. Never swallow
  errors silently or return fabricated success values.

### Asynchronous Work

- Prefer `async` and `await`. Run independent operations concurrently when useful and preserve ordering
  when one step depends on another or shares a mutable resource.
- Await a promise, return it to the caller, or pass it to code that handles it. Keep the promise intact
  when storing it for later or passing it to helpers such as `Promise.all` or `run`.
- Prefix every standalone call that intentionally discards a promise with `void`. This includes calls
  to async functions, static methods, and promise chains ending in `.then()`, `.catch()`, or `.finally()`.
  For example, write `void refresh().catch(reportError)`.
- When a timer or event listener ignores the callback's return value, use a synchronous callback and
  start the background work with `void`. Return the promise when the API waits for it.
- `void` only discards the result. Handle rejections inside the operation or attach an error handler
  at the call site. Propagate cancellation, clean up resources, and ignore stale results.
- Wait for an event or observable condition when work must finish first. Use timers for real timing
  requirements such as timeouts or debouncing. Never add arbitrary delays to hide a race.

## React and Tailwind CSS

- Treat `src/renderer/src/components/ui/` as a reusable component library. You may reformat its code.
  During cleanup and refactoring, keep all files, components, subcomponents, props, variants, hooks,
  and exports, even if the app does not currently use them. Remove an item only when the user explicitly
  requests its removal.
- The UI runs in the Electron renderer. Do not add `'use client'` or `'use server'` directives, even when
  adapting third-party components.
- The project uses the automatic JSX runtime. JSX alone requires no React import.
- Use named imports from `react`. Never use a default or namespace import. Import hooks directly and
  call them by name. For example, use `import { useEffect } from 'react'` and call `useEffect(...)`.
  Do not use `React.useEffect(...)` or other namespace-qualified calls.
  Import types separately, for example `import type { ReactNode } from 'react'`.
- Preserve the existing visual language and interaction patterns. Reuse UI primitives and their variants.
  Extract components and hooks when they isolate meaningful behavior or make the view easier to read.
- Keep state local unless multiple consumers need it. Derive values during rendering when possible.
  Handle user actions in event handlers and use effects to synchronize with external systems.
- Clean up listeners, timers, subscriptions, and pending work. Add memoization only for a concrete need.
- Write Tailwind CSS utilities directly in JSX `className` attributes. Reuse theme tokens for colors, spacing,
  and typography. Use `cn()` for conditional classes and `cva()` for distinct component variants.
- Keep complete utility names visible to Tailwind. Map dynamic choices to full class strings instead of
  constructing class names from fragments.
- Provide accessible names, keyboard navigation, and visible focus states. Respect reduced motion.
- Avoid separate component stylesheets. Reserve `src/renderer/src/index.css` for imports, theme variables,
  global defaults, shared animations, platform rules, and necessary third-party overrides.
- Use inline `style` or CSS variables for dynamic values that utilities cannot express cleanly.
- Route user-facing text through the existing localization system. Keep English strings and Simplified
  Chinese translations in sync. Use placeholders for dynamic values.

## Testing

Start with the failure a test should catch. Choose the simplest test that can reproduce it reliably.
A refactor that preserves observable behavior should normally leave the tests unchanged.

### What to Cover

- Test changed behavior, especially decisions and failures that affect users. Prioritize risks such as
  duplicate task execution, leaked private context, or a restore overwriting an external edit.
- Add a regression case for a bug when practical. Confirm that it exposes the original failure and passes
  with the fix. Extend an existing scenario when it already exercises the relevant path.
- Skip tests for trivial accessors, framework behavior, and private helpers already covered through their
  callers. Do not export internal functions solely for testing or add cases just to raise coverage.
- For a cancelled queued message, verify that it never reaches the model or a later prompt. Avoid assertions
  about the queue's internal representation or the order of private calls.

### Where Tests Belong

- Use Vitest in `tests/*.test.ts` for business rules and module integration. Reserve Playwright in
  `e2e/*.e2e.ts` for workflows that depend on Electron, the UI, or an app restart.
- Cover each risk once unless a second layer can fail independently. For example, test mention parsing
  with a table of inputs in Vitest. Use one representative desktop flow to verify that highlighted
  recipients match the bots that actually reply.
- Group related scenarios by feature or workflow. Avoid creating a test file per helper or combining
  unrelated workflows into one long test. Split a file when its scenarios need substantially different setup.
- Name each test in English with the condition and expected result. Keep assertions about one outcome
  together. Split scenarios when they can fail for unrelated reasons.

### Reliable Fixtures and Assertions

- Reuse [temporary stores](tests/fixtures.ts), the [Codex test server](e2e/codex-fixture.mjs), and the
  [Electron fixture](e2e/fixtures.ts). Use isolated data and test projects. Never depend on personal accounts,
  real credentials, a live model, or another test's execution order.
- Keep fixture data small. Exercise real application logic and simulate external services at their boundaries.
  Close servers, databases, workers, and app instances before removing temporary files, including on failure.
- In Playwright, prefer roles, accessible names, and labels. Wait for visible outcomes or explicit events.
  Avoid fixed sleeps, broad snapshots, and assertions about CSS classes, DOM structure, or exact pixels
  unless the specific visual detail is itself a requirement.

## Verification

- Review the final diff for unintended behavior, unrelated edits, obsolete code, and missing callers.
- Check the changed code against these rules. The automated checks cover only part of the style guide.
- Run `pnpm verify` after code changes. It checks formatting, linting, types, and unit tests.
- Run `pnpm test:e2e` for changes to desktop interactions or end-to-end workflows. Run `pnpm build` when
  changing entry points or build configuration. Verify platform-specific changes on the affected platforms.
- For documentation-only changes, run `pnpm exec oxfmt --check <file>` on Markdown files covered by
  [Oxfmt](.oxfmtrc.json). Check links, commands, and references against the repository.
- Do not weaken assertions, disable checks, or skip failing tests to obtain a passing result.
- Report what changed, which checks ran, and any failures or checks that could not run.

## Git Operations

- Create, switch, merge, or delete branches only when explicitly requested.
- Commit, push, tag, or publish changes only when explicitly requested.
- Review the staged diff before committing. Include only changes related to the requested task.
- Preserve unrelated work. Never discard local changes, rewrite shared history, or force-push without
  explicit authorization.

## Git Branch

Use the following branch naming format:

```text
<type>/<short-description>
```

Allowed types:

- `feat`: Introduces a new feature to the codebase.
- `fix`: Patches a bug in the codebase.
- `refactor`: Refactors code without fixing a bug or adding a feature.
- `perf`: Improves code performance.
- `docs`: Changes documentation.
- `test`: Adds, removes, or modifies tests.
- `style`: Changes code style without affecting its meaning, such as formatting or whitespace.
- `build`: Changes the build system, dependencies, or external dependencies.
- `chore`: Performs maintenance tasks that do not modify application behavior.
- `ci`: Changes continuous integration configuration, scripts, or workflows.

Requirements:

- Write branch names in English.
- Format the short description in lowercase kebab-case.
- Keep the short description concise and specific.

## Git Commit

Use Conventional Commits:

```text
<type>[optional scope][!]: <description>

[optional body]
```

Allowed types:

- `feat`: Introduces a new feature to the codebase.
- `fix`: Patches a bug in the codebase.
- `refactor`: Refactors code without fixing a bug or adding a feature.
- `perf`: Improves code performance.
- `docs`: Changes documentation.
- `test`: Adds, removes, or modifies tests.
- `style`: Changes code style without affecting its meaning, such as formatting or whitespace.
- `build`: Changes the build system, dependencies, or external dependencies.
- `chore`: Performs maintenance tasks that do not modify application behavior.
- `ci`: Changes continuous integration configuration, scripts, or workflows.

Requirements:

- Write commit messages in English.
- Make the subject self-explanatory. Name the affected behavior or component and state what changed so a
  reader can understand the commit without opening the diff. Avoid vague descriptions such as `fix issues`.
- The optional `!` indicates a breaking change and must appear immediately before `:`.
- The commit body is optional and may provide additional context about the changes. Use `- ` bullets for multiple items.
- Do not add `Co-Authored-By`, AI attribution, generated-by notices, or other attribution trailers.
