# Design decisions

| ID | Source | Disposition | Implementation requirement |
| --- | --- | --- | --- |
| D1 | Initial request and Sections selection | Accepted | Match Clipp's interface. Use the reviewed accordion in production. Split view, Tabs and review controls are prototype alternatives. |
| D2 | Header and mobile navigation feedback | Accepted | Keep the existing destination headers, use persistent bottom navigation on small portrait screens, and use the wide workspace and sidebar on phone landscape. |
| D3 | Request to remove Appearance from General | Accepted | Put theme choices exclusively in Appearance. General starts with Auto Sync. |
| D4 | Final request to remove the top section selector | Accepted | The five accordion headings provide all Settings category navigation; omit the earlier pinned picker and desktop category index. |
| D5 | Existing shared workspace behavior and accepted Clipp domain decisions | Preserved | Reuse the production session, runtime capabilities, preference authority, action confirmations and recovery. The preview's fixtures describe presentation only. |
| D6 | Maintainer handoff approval, 2026-12-11 | Accepted | Two independent tickets. Exercise the production workspace in Playwright, check Android rotation and system insets on a device or emulator, then verify rotation with the integrated accordion open and collapsed. |
