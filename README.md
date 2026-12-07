# PolyTrack AI Driver Lab

A local-practice mod for PolyTrack 0.6.3.

## Current status — 0.1.6

The mod includes:
- A keyboard practice recorder for WASD, arrow keys, and space.
- Local session storage, including compatibility with recordings saved by 0.1.4.
- JSON export of practice recordings.
- A diagnostic probe that lists candidate game-related global object names and their property keys, plus exposed PolyModLoader method names.
- Optional JSON export of the diagnostic scan.

The diagnostic probe evaluates Object.getOwnPropertyNames(globalThis) through both PolyModLoader access methods and lists names only; it does not read or change car-state values. It helps establish whether the game-bundle scope exposes useful globals before any autonomous driving is attempted.

This is not yet an autonomous driver. It does not control the car or submit leaderboard times.

## Install with PolyModLoader

Use this mod root URL:

`https://cdn.polymodloader.com/gh/s58vj74rjr-create/polytrack-ai-driver/main`

In PolyModLoader:
1. Choose **Add**.
2. Paste the URL above into **Mod URL**.
3. Keep **Mod Version** as `latest`.
4. Turn **Auto Update** on if you want future published versions to be picked up automatically.
5. Import the mod, return to the mod list, then choose **Apply** to reload.

No leaderboard submission functionality is included.
