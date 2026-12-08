---
"arbiter": patch
---

Fixed: attendance is not credited while the gateway is down or from a stale channel list, and the tracker learns of a started event at its commit; finalizing a review no longer waits behind other bulk runs; Start waits for setup's thread, and a failed setup reports what it left; a review v3 left without attendance warns; a tracking interval under 10 seconds is refused; a missing feedback form URL is logged at startup (STE-2034, STE-2042, STE-2051, STE-2055, STE-2056, STE-2057, STE-2058, STE-2059).
