# Plane

[Русский](../README.md) · English · [Español](README.es.md) · [简体中文](README.zh-CN.md)

A local Windows app for managing your Telegram accounts.

[Download Plane for Windows](https://github.com/Hjgyhfyh/Plane/releases/latest)

![Plane for Windows with demo accounts](plane-desktop.png)

## Get started

1. Download `Plane-Setup-…-x64.exe` from the latest release and run it.
2. Enter your API ID and API Hash on first launch. Plane stores them on your computer. An existing Plane installation keeps its saved accounts and settings. [Get Telegram API keys](https://core.telegram.org/api/obtaining_api_id/)

The installer includes everything Plane needs to run. When a new GitHub release is ready, Plane downloads it in the background and applies the update when you close the app.

## Manage accounts

- Sign in with a Telegram login code, or drag `.session` files, `tdata` folders, and ZIP archives into the window. You can mix formats in one import.
- Search by name, username, or ID. Sort by name, import order, or Stars balance, and filter for Premium.
- View the phone number, two-step verification status, Stars balance, and Premium. Plane shows the current subscription period and any date Telegram provides. You can record an end date to see a countdown.
- Open the login codes tab to see recent codes with their timestamps. The list refreshes every 10 seconds while open. Click a code to copy it.
- Plane checks saved sessions by requesting the account profile from Telegram. Sessions confirmed inactive show the reason and can be removed individually or together. An unavailable connection leaves the status unverified.
- Export a Telethon `.session` or a ZIP containing Telegram Desktop `tdata` from the profile.

Settings and sessions are stored in `%LOCALAPPDATA%\Plane`. Session exports grant account access, so store them securely. Connect from one client at a time when clients use copies of the same session. [Telegram's guidance on parallel connections](https://core.telegram.org/api/errors#406-not-acceptable)

## Development

Run `npm ci` and `npm run dev` with Node.js 22.13+ and npm. To build the Windows x64 installer, run `npm ci --prefix desktop` and `npm run desktop:build`. The installer and update metadata are written to `release/`.
