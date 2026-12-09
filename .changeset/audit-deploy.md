---
"arbiter": patch
---

Internal: production ignores `DISCORD_FAKE` in its env file, a deploy survives a dropped SSH session and keeps the bot's log lines on the server, a failed old-slot stop prints the command registration step too, and a release deploy skips a version older than the one serving (STE-2041, STE-2047, STE-2048, STE-2064, STE-2072).
