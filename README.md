# DiscordMusic

A self-hosted Discord music bot with a Windows desktop app (Tauri 2 + Rust) to manage it.

## Install and first run

1. Run `DiscordMusic-Setup.exe`. It is not code-signed, so Windows SmartScreen may warn: choose **More info**, then **Run anyway**.
2. Open DiscordMusic. It starts on **Settings**.
3. Get a bot token:
   - In the [Discord Developer Portal](https://discord.com/developers/applications), press **New Application**.
   - On the **Bot** page, turn on **Message Content Intent** and save. Without it the bot cannot read `!` commands.
   - Press **Reset Token** and copy the token. Treat it like a password.
4. Paste it and press **Save and start**.
5. On the dashboard, follow **Invite it to your server**.
6. Join a voice channel in Discord and type `!play Aurora`.

Closing the window keeps the bot running in the system tray. **Exit completely**, in the tray menu, stops everything.

## Commands

| Command | What it does |
|---|---|
| `!play NAME` or `!search NAME` | Shows 10 YouTube results to choose from |
| `!play LINK` | YouTube video or playlist; Spotify track, album or playlist |
| `!pause` `!resume` `!skip` `!stop` | Playback. `!stop` also clears the queue |
| `!queue` `!nowplaying` `!shuffle` | Queue |
| `!repeat off/song/queue` `!volume 0-100` | Repeat and volume |
| `!join` `!leave` `!help` | |
| `!playlists` | Saved playlists, with a menu to open and play them |
| `!playlist create/show/play/delete NAME` | |
| `!playlist add NAME LINK` | Adds a track or a whole playlist, skipping duplicates |
| `!playlist remove NAME SONG` | SONG is its number or title |
| `!playlist save NAME` | Saves what is playing and queued |
| `!playnext NAME or LINK` | Like `!play`, but plays right after the current song |
| `!remove 3` `!move 5 1` | Edit the queue |
| `!stats` | What the server listens to |

Playback controls only work for people in the bot's voice channel. Playlists are shared. **Settings** decides who may play, edit and delete them from Discord; at first, everyone may play and edit, and only the creator and administrators may remove songs or delete. The bot leaves after 5 minutes with nothing to play or nobody listening.

## Limitations

- **YouTube** has no official audio API for bots. Playback uses yt-dlp, which YouTube may break at any time and which its terms of service do not permit. yt-dlp updates itself daily; if songs stop playing, press **Settings > Update now**.
- YouTube makes each download wait a few seconds, so the first song takes about 5 to 15 seconds to start. Later songs are preloaded.
- **Spotify** provides titles only; the audio is the official recording on YouTube Music when title and length agree, otherwise the closest YouTube result. When a single song has no convincing match, the bot shows a list. Public playlists are read from Spotify's embed page, which lists about 100 tracks at most and is not a guaranteed interface. Your own API credentials may lift the limit, but Spotify restricts playlist access for new apps.
- If YouTube blocks the connection, the bot stops asking for 30 minutes (longer if it happens again), keeps the queue and plays saved songs meanwhile.
- An interrupted queue comes back, from the start of the current song, when somebody is in that voice channel within 12 hours.
- Live streams need FFmpeg, an optional download in **Settings**.

## Where data lives

`%APPDATA%\com.discordmusic.desktop`: `playlists.json`, `settings.json`, `preferences.json`, `stats.json`, `queue.json`, `logs`, `songs` (only if **Keep songs on this computer** is on), and `credentials` (encrypted with Windows DPAPI, readable only by your Windows account). Updating or uninstalling keeps this folder unless you tick **Delete the application data** in the uninstaller.

## How it works

```
DiscordMusic.exe (Rust/Tauri)  window, tray, autostart, credentials, process supervision
      |  JSON lines over private stdin/stdout pipes; no network port
node.exe bot.mjs               discord.js, queue, playlists (only writer of playlists.json)
      |
yt-dlp.exe                     download; Opus is decoded in-process (FFmpeg only for live streams)
```

The bot never depends on the window, which is destroyed, not hidden, when closed to the tray: that frees about 200 MB. A Windows job object guarantees that no process outlives the app.

- `bot/src`: backend. `bot/test`: tests and a simulated Discord server.
- `desktop/src`: React interface. `desktop/src-tauri/src`: Rust.
- `scripts`: dependency download (SHA-256 verified) and release.

## Build

Needs Node.js 24+, Rust and the Visual Studio C++ build tools. Use a short folder such as `C:\src\discordmusic`: the Windows linker and NSIS fail on paths over 260 characters.

```powershell
node scripts/release.mjs
```

Tests: `npm test` in `bot`, `npm run test:live` in `bot` (real YouTube and Spotify), `cargo test` in `desktop/src-tauri`.

To try the app without a token, make a debug build (`npx tauri build --debug --no-bundle`), set `DM_BOT_ENTRY` to the full path of `bot/test/fake-main.ts` and `DM_DATA_DIR` to an empty folder, then run it.
