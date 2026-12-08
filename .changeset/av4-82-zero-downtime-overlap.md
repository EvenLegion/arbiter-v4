---
"arbiter": patch
---

Internal: database tests prove that two instances running side by side during an upgrade hand back bulk runs, credit attendance once and record a member join once, and a tracking interval under 60 s now shortens the tracker's startup reload to match (AV4-82).
