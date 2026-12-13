# OMH docs

These docs follow [Diátaxis](https://diataxis.fr). Each page is one of four kinds and lives in that kind's folder, which appears with its first page.

| Kind          | Folder         | A page here                                                                 | Pages                                                                                                                                                                                                         |
| ------------- | -------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tutorials     | `tutorials/`   | teaches a newcomer by walking through one success                           | none in v0                                                                                                                                                                                                    |
| How-to guides | `how-to/`      | gets one task done for someone who knows OMH                                | `smoke-test.md` (#9, #32)                                                                                                                                                                                     |
| Reference     | `reference/`   | states facts to look up, checked against the code by a test where it can be | [`glossary.md`](reference/glossary.md); `configuration.md`, `commands.md`, `files.md` (#32)                                                                                                                   |
| Explanation   | `explanation/` | says why OMH is built this way                                              | [`architecture.md`](explanation/architecture.md), [`spikes/tool-hooks.md`](explanation/spikes/tool-hooks.md), [`spikes/idle-and-gates.md`](explanation/spikes/idle-and-gates.md); `spikes/<name>.md` (#7, #8) |

A page that does two jobs becomes two pages. An entry with no link is planned, and names the issue that writes it. When it lands, its PR turns the entry into a link.
