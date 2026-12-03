# Client troubleshooting logs and managed relay sign-in recovery

Clipp owns the [specification](spec.md) and [decision record](decisions.md). Electron, Chrome and Android own their respective credential stores and the platform operations behind a common Settings export. The shared controller decides when a configured relay requires sign-in. The companion relay owns secure recovery of an interrupted refresh against the same Login Grant.

The client planning branch is `codex/relay-sign-in-diagnostics-integration`, based on client main at `8137889c4e3e7a9e0d80c11dea25db3dae195ff3`.
The relay planning branch has the same name and starts at relay main `8022528f1d257ed5b1279c01891c2507020e2cac`.
