# Build and Release MeowSora

Use a local build for development, a [Desktop builds](../.github/workflows/desktop.yaml) artifact for
installer testing, or the [Signed release](../.github/workflows/release.yaml) workflow for public distribution.
Only the signed release workflow publishes to [GitHub Releases](https://github.com/meow2149/MeowSora/releases).

| Target                 | Build host  | Release installer              |
| ---------------------- | ----------- | ------------------------------ |
| macOS on Apple silicon | macOS       | `MeowSora-<version>-arm64.dmg` |
| Windows x64            | Windows x64 | `MeowSora-<version>-x64.exe`   |

MeowSora does not ship a Linux client. Local and CI test installers do not receive automatic updates.

## Set Up a Checkout

Install Node.js 24.23 or newer and the pnpm version in the `packageManager` field of
[package.json](../package.json). Use a graphical desktop for Electron and end-to-end tests.

Bots run commands with PowerShell on Windows and Bash on macOS. Windows uses PowerShell 7 when available
and falls back to Windows PowerShell. Git is only required for Git operations, including cloning the
repository, viewing Git changes, and installing or updating skills from GitHub repositories.

Run these commands from the repository root. See [Build from source](../README.md#build-from-source)
if you still need to clone the repository.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Development uses a separate **MeowSora Development** data directory. Bots still have your account's file
and command access. Use a disposable project when trying edits or shell tools.

## Check a Change

| Command          | What it checks                                                               |
| ---------------- | ---------------------------------------------------------------------------- |
| `pnpm fmt:check` | Formatting with Oxfmt. Use `pnpm fmt` only when you intend to rewrite files. |
| `pnpm lint`      | Static analysis with Oxlint.                                                 |
| `pnpm check`     | TypeScript types in the app, tests, and build configuration.                 |
| `pnpm test`      | Vitest unit and integration tests.                                           |
| `pnpm verify`    | Formatting, lint, types, and Vitest, in that order.                          |
| `pnpm test:e2e`  | A fresh application build followed by the Playwright desktop suite.          |

Run `pnpm verify` for code changes. Run `pnpm test:e2e` separately for desktop workflows. The Electron
fixture uses temporary app data. Model-driven tests use a local test endpoint. No provider account or
user-installed Playwright MCP server is required.

For a focused check, pass a test file to the matching runner. Rebuild before running Playwright directly
so Electron loads the current code.

```sh
pnpm exec vitest run tests/updates.test.ts
pnpm build
pnpm exec playwright test e2e/updates.e2e.ts
```

## Package a Local Installer

`pnpm build` bundles the main process, worker, preload script, and renderer in `out/`. Each packaging
command runs that build first, then runs electron-builder with `--publish never` and writes to `dist/`.
Run the command for the target platform on its native host.

| Target                                         | Command                                             | Output                                  |
| ---------------------------------------------- | --------------------------------------------------- | --------------------------------------- |
| macOS                                          | `pnpm run dist:mac`                                 | A disk image for the host architecture  |
| macOS release architecture with ad hoc signing | `pnpm run dist:mac --arm64 --config.mac.identity=-` | An Apple silicon disk image for testing |
| Windows x64                                    | `pnpm run dist:win`                                 | An NSIS installer                       |

The [packaging configuration](../electron-builder.yaml) defines the app ID, file names, resources, and
license files. Install the package and exercise the [release acceptance scenarios](PRD.md#release-acceptance)
on the target desktop. Check launch, file access, the tray or menu bar, quitting, and uninstallation.

## Test a CI Installer

[Desktop builds](https://github.com/meow2149/MeowSora/actions/workflows/desktop.yaml) runs on pushes to
`main`. To test a branch, choose **Run workflow** and select the branch.

Each native runner uses Node.js 26, requires the lockfile, runs `pnpm verify`, and packages its installer.
The macOS job verifies the disk image and ad hoc app signature. The app is unnotarized. The Windows installer
is unsigned. Download the installers from the run's **Artifacts** section within 14 days. These jobs do
not run the Playwright suite or publish a release.

## Configure Release Signing

The following steps are for maintainers. Review the [code signing policy](CODE_SIGNING.md) before granting
a build access to credentials.

Create the GitHub Actions [deployment environment](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
named `release`. Restrict deployments to `v*` tags, require review, and disable administrator bypass. Store
secrets in that environment. Keep private keys outside the checkout and out of build logs.

### macOS Credentials

| Environment secret         | Required value                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `MAC_CERTIFICATE`          | Single-line base64 of a password-protected PKCS#12 export containing the Developer ID Application certificate and private key |
| `MAC_CERTIFICATE_PASSWORD` | Password for the PKCS#12 export                                                                                               |
| `APPLE_API_KEY`            | Single-line base64 of the App Store Connect team API key file (`.p8`)                                                         |
| `APPLE_API_KEY_ID`         | Key ID for that API key                                                                                                       |
| `APPLE_API_ISSUER`         | Issuer ID for that team                                                                                                       |

The workflow decodes the API key into a temporary file for Apple notarization and removes it when the
signing step exits. The job checks the signed app and disk image before collecting release files.

### Windows Credentials and Artifacts

Connect the repository through [SignPath's GitHub integration](https://docs.signpath.io/trusted-build-systems/github).
Configure the following values in the `release` environment.

| Name                       | Kind     | Required value                               |
| -------------------------- | -------- | -------------------------------------------- |
| `SIGNPATH_API_TOKEN`       | Secret   | Submitter token for signing requests         |
| `SIGNPATH_ORGANIZATION_ID` | Variable | SignPath organization ID                     |
| `SIGNPATH_PROJECT_SLUG`    | Variable | Project slug                                 |
| `SIGNPATH_SIGNING_POLICY`  | Variable | Signing policy slug                          |
| `WINDOWS_PUBLISHER`        | Variable | Exact common name on the signing certificate |

Create two ZIP artifact configurations with the following slugs. Apply
[file metadata restrictions](https://docs.signpath.io/artifact-configuration/reference#file-metadata-restrictions)
to require the product name `MeowSora` and a product version matching the release across all three binaries.

1. `windows-components` signs `MeowSora.exe` and `uninstaller.exe`. The workflow verifies both files and
   embeds them in the installer.
2. `windows-installer` signs the assembled `MeowSora-<version>-x64.exe`. The workflow verifies the installer
   and regenerates its blockmap and SHA-512 digest because signing changes the file contents.

The [Windows packaging script](../.github/release/windows.mjs) handles assembly and update metadata.
The [signature checks](../.github/release/verify-windows.ps1) run after each signing request.

## Publish a Release

A version tag starts the macOS release. A separate manual run on the same tag adds Windows after the macOS
release is public. A Windows signing delay does not block macOS publication.

### 1. Prepare the Version

Commit the intended version in [package.json](../package.json) on `main`. Use `MAJOR.MINOR.PATCH` for
a stable release or add a suffix such as `-beta.1` for a preview. Review the source, dependencies, release
scripts, and test results. Check that the local `main` branch points to the reviewed commit.

### 2. Publish macOS

Run the following in a POSIX shell from the repository root on `main`. **The push starts publication.**
The tag must equal `v` followed by the package version, and its commit must belong to `origin/main`.

```sh
tag="v$(node -p "require('./package.json').version")"
git tag -a "$tag" -m "MeowSora $tag"
git push --atomic origin main "refs/tags/$tag"
```

For custom release notes, add a second `-m` argument with the user-facing changes when creating the tag.
Without a tag body, the workflow generates the change list from commit subjects.

Review the tagged commit before approving the `release` deployment. The build runs verification, packages
and signs the app, and validates the release files. The publish job uploads the files to a draft, adds
SHA-256 checksums to the notes, and makes the release public. Confirm that the expected DMG is available
before starting Windows signing.

### 3. Add Windows to the Published Tag

Once SignPath is configured, use an authenticated GitHub CLI from a checkout of the exact release tag.
The following command submits a new Windows build for that version.

```sh
tag="v$(node -p "require('./package.json').version")"
gh workflow run release.yaml --ref "$tag"
```

Review the deployment and both SignPath requests. The job requires a published release containing the
matching macOS DMG. It appends Windows checksums to the notes and preserves the macOS files. For stable
builds it uploads the installer and blockmap before `latest.yml`, so the update feed points to available files.

### 4. Check the Published Files

| Channel | macOS assets                                        | Windows assets after the manual run |
| ------- | --------------------------------------------------- | ----------------------------------- |
| Stable  | DMG, ZIP, their two blockmaps, and `latest-mac.yml` | EXE, its blockmap, and `latest.yml` |
| Preview | DMG only                                            | EXE only                            |

For stable builds, [the collection script](../.github/release/collect.mjs) checks the feed version, file
names, sizes, SHA-512 digests, and blockmap coverage. Public release notes separately list SHA-256 checksums
for the uploaded assets. Preview releases leave the stable update feeds unchanged.

Compare the published files and checksums with the intended channel. Verify update discovery, download,
and restart on each stable platform using isolated test data. Never move a published tag or replace an
installer already distributed to users.

## App Icons

The [shared SVG](../resources/icons/logo.svg) is the source artwork. See the
[icon guidelines](images/icon-guidelines.png) for dimensions, colors, and platform examples.
Local and CI builds use the checked-in files under [resources/icons](../resources/icons/).

| Asset                                         | Purpose                                                                          |
| --------------------------------------------- | -------------------------------------------------------------------------------- |
| `logo.svg`                                    | About page and source artwork                                                    |
| `app-icon.png`                                | README files and the macOS development Dock icon                                 |
| [`macos.icon`](../resources/icons/macos.icon) | Editable Apple Icon Composer document                                            |
| `Assets.car`                                  | Packaged macOS asset catalog with the `macos` icon                               |
| `macos.icns`                                  | macOS fallback icon                                                              |
| `trayTemplate.png` and `trayTemplate@2x.png`  | Monochrome macOS menu bar images at 1× and 2×                                    |
| `windows.ico`                                 | Windows executable, installer, window, and tray, with 15 sizes from 16 to 256 px |

When updating the artwork, copy `logo.svg` into `macos.icon/Assets/` and edit positioning, colors, and
effects in Icon Composer. Compile with Xcode's `actool` using `--app-icon macos` and
`--minimum-deployment-target 13.0` for `Assets.car`. Export `macos.icns` separately with
`--minimum-deployment-target 10.12` for all ten 1× and 2× representations. This flag controls the icon
export only. Refresh `app-icon.png` from the packaged app's default 512 pt icon at 2× to retain the system
margins and shadow.

For the menu bar, center the SVG path by its bounds on an 18 pt square. Use a black fill, a 0.18 pt black
stroke with round joins, and a total width of 16 pt on a transparent background. Render at 18 × 18 px
(72 dpi) and 36 × 36 px (144 dpi). Preserve both template filenames. Keep the menu bar images and Windows
ICO outside `app.asar` in their respective platform packages.
