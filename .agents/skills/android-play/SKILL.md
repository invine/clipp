---
name: android-play
description: Prepare, sign, verify or publish Clipp Android releases to Google Play internal testing in the embedded browser. Use when resuming an upload or locating the upload key from a linked worktree.
---

# Clipp Android internal testing

1. Run `npm run android:play` from the selected release checkout. It checks the primary checkout's upload identity and returns the local version and Play destination. For a missing prerequisite, use [Play Console setup](../../../docs/delivery.md#play-console). Keep the reported track URL private.
2. For Play access, use the **embedded browser**. Reuse the matching `iab` tab or open the returned URL with `await cua.createBrowserTab("iab", "<trackUrl>", { visible: true })`. Confirm Clipp (`com.clipp.app`), Internal testing, the latest version code and existing drafts before choosing a new code or resuming. If sign-in is needed, keep the handoff in that browser.
3. Use the selected release's checks and build evidence. For a new bundle, rebuild the web assets, sync Capacitor and run `:app:bundleRelease` with `-PclippServicePeerHost=<absolute production host>` for this source and normal relay fallback. Keep the source revision, release notes and artifact hashes together. Signing alone does not qualify a release.
4. For an unsigned bundle, run `npm run android:play -- sign /absolute/path/to/release-unsigned.aab`. For an existing signed bundle or a resumed upload, run `npm run android:play -- verify /absolute/path/to/release-upload.aab` and compare `aabSha256` with its saved receipt. Use only the verified `aab` path. A preparation-only request ends here.
5. With authorization to publish this build to internal testing, use the embedded tab's file chooser to attach that AAB. Check the processed version code and name, release notes, warnings and device support before publishing. After an interruption, inspect the track and reconcile the existing upload or draft with the saved evidence before any retry. Stop if ownership is unclear.
6. Read back the exact release on Internal testing. Record the release link and Play status alongside the source and hashes. Report pending processing as pending. Claim availability only when Play confirms it for internal testers.
