# PolyTrack AI Driver Lab

A local-practice mod for PolyTrack 0.6.3.

## Current status — 0.1.7

The mod includes:
- A keyboard practice recorder for WASD, arrow keys, and space.
- Local session storage, including compatibility with recordings saved by 0.1.4.
- JSON export of practice recordings.
- A diagnostic probe for exposed game-object names, plus simulation-worker message and car-state samples written to the browser console.
- Optional JSON export of the diagnostic scan.

The worker probe uses PolyModLoader's simulation-worker mixin API to log incoming/outgoing message types and a small sample of car-state buffers. It is diagnostic only; it does not alter simulation controls.

This is not yet an autonomous driver. It does not control the car or submit leaderboard times. To inspect worker logs, open the browser console with Ctrl+Shift+J, drive briefly, then copy the lines beginning `[AI Driver Lab worker]` into the chat.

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
