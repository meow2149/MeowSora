# MeowSora Code Signing Policy

Download public installers from [GitHub Releases](https://github.com/meow2149/MeowSora/releases).
Each release lists the available platforms and the SHA-256 checksum of each published file. Windows files
can appear after the macOS release. Use the release entry to confirm which installers are available.

## Release Approval

[meow2149](https://github.com/meow2149) maintains the repository, reviews external contributions, and
approves signing requests. Before granting a job access to signing credentials, the maintainer reviews
the tagged commit, workflow, release scripts, dependencies, and lockfile.

The [signed release workflow](../.github/workflows/release.yaml) requires a tag that matches the package
version and points to a commit on `main`. Each platform must pass its own checks before publication.

## Platform Checks

### macOS on Apple Silicon

The release job signs the app with a Developer ID Application certificate and submits it to Apple for
[notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).
It verifies the app signature, validates the stapled notarization ticket, checks that Gatekeeper accepts
the app, and verifies the disk image before publication.

### Windows x64

A separate run on the published tag submits two SignPath requests. The first covers the app and uninstaller.
The second covers the installer containing those verified components. For each executable, the workflow
checks the product name and version, a valid Authenticode signature, the expected publisher, and a timestamp.

For releases signed through the SignPath Foundation open-source program, the following attribution applies.

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Test Builds

The [Desktop builds workflow](../.github/workflows/desktop.yaml) produces an ad hoc signed, unnotarized
macOS app and an unsigned Windows installer for manual testing. These artifacts have automatic updates
disabled. Do not distribute them as public releases.

See the [build and release guide](BUILDING.md#configure-release-signing) for signing configuration and
[Data and privacy](../README.md#data-and-privacy) for how the app uses local data and external services.
