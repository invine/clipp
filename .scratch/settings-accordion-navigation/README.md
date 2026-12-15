# Settings accordion and responsive workspace navigation

**Owning repository:** Clipp client. The shared workspace and its Electron, extension and Android hosts belong to this repository.
**Canonical feature directory:** client `.scratch/settings-accordion-navigation/`.

Start with the [specification](spec.md), [decision record](decisions.md) and [reviewed Sections design](https://clipp-settings-layout-review.attentivemarmot.chatgpt.site/#sections/settings/general). Implement against the real shared workspace and its existing settings and navigation behavior tests. The reference uses simulated device data.

1. [Navigate and edit Settings through one accordion](issues/01-settings-accordion.md)
2. [Navigate from the portrait bottom bar and landscape sidebar](issues/02-responsive-workspace-navigation.md)

Both tickets can start independently. Coordinate shared workspace edits. After integration, exercise rotation with the production accordion mounted.

## Implementation and verification

Both tickets were resolved on the Clipp client branch `codex/settings-accordion-navigation-integration`. The verified production revision is `04da765bc3a6e1152bb185a145b067fe8f384656`. Spec and standards reviews approved that revision. Routine verification passed, including the Electron, Android web and Chrome production builds.

- **Browser.** All 150 shared-workspace Playwright scenarios passed. The integrated host-geometry fixture passed at six viewport sizes. Screenshots compare the reviewed Sections design with the production workspace at phone and desktop widths. The primary client checkout holds the results in `.local/settings-accordion-navigation/browser-evidence.md`.
- **Android.** On an Android 15 Pixel 2 emulator, the integrated APK preserved the current destination, section and theme through rotation. Both navigation modes kept the last control clear of the system bars. Measurements and screenshots are in the primary client checkout at `.local/settings-accordion-navigation/android-evidence.md`.
- **Coverage limits.** A supplemental Electron renderer test still fails when the entire preload bridge is absent. This also reproduces on the starting revision, before Settings mounts. Installed Electron and Chrome, physical Android hardware and native identity reset were outside this run.
