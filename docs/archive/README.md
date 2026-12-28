# Development archive

These records describe earlier builds. Use the [current architecture](../ARCHITECTURE_AND_AI_DESIGN.md), [security note](../SECURITY_AND_PRIVACY.md) and [evaluation](../EVALUATION_REPORT.md) for the submission. The reports preserve the observations and limitations recorded at each stage. Their scores, setup advice, test totals and future plans are historical.

| Record | Reference revision | Context |
| --- | --- | --- |
| [Native tool calling progress](AI_OVERHAUL_PROGRESS.md) | `87e3fb6` | Implementation notes before the final report. |
| [Native tool calling and live journeys](AI_OVERHAUL_REPORT.md) | `87e3fb6` | Native function calls with session-local state. |
| [Conversation persistence progress](CONVERSATION_PERSISTENCE_PROGRESS.md) | `cd1aaa1` | Migration and integration notes. |
| [Persistence and browser checks](CONVERSATION_PERSISTENCE_REPORT.md) | `cd1aaa1` | User-owned conversations before later GPS changes. |
| [Earlier architecture review](AI_ARCHITECTURE_PRE_OVERHAUL.md) | `3dd0e13` | Superseded graph planner and session memory. |
| [Pre-overhaul assessment audit](ASSESSMENT_COMPLIANCE_AUDIT.md) | `daec724` | Earlier internal audit without the original PDF. |
| [Stage 13 benchmarks and recovery](STAGE_13_PERFORMANCE_RELIABILITY_REPORT.md) | `82e671a` | Earlier planner, controlled failures and timing comparisons. |
| [Implementation and reliability report](IMPLEMENTATION_REPORT.md) | `8daaccc` | Latest application checks and the earlier implementation history. |
| [Test coverage and simulated wrong turns](testing.md) | `8daaccc` | Navigation tests and live routing with simulated movement. |
| [Database design](database-design.md) | `8daaccc` | Schema and retention choices. |
| [Complete decision log](decisions.md) | `8daaccc` | Chronological decisions, including superseded designs. |
| [Original AI assistance log](ai-usage.md) | `8daaccc` | Development assistance and review notes. |

Source links point to the current checkout. For the original code, use `git show <revision>:<path>` with the revision above. The pre-overhaul review was written against a working tree based on `3dd0e13`. The original Stage 13 report was recovered from Git.
