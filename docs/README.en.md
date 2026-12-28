# Plane

[Русский](../README.md) · English · [Español](README.es.md) · [简体中文](README.zh-CN.md)

A local Windows app for managing your Telegram accounts.

[Download Plane for Windows](https://github.com/Hjgyhfyh/Plane/releases/latest)

![Plane for Windows with demo accounts](plane-desktop.png)

## Get started

1. Download `Plane-Setup-…-x64.exe` from the latest release and run it.
2. Create a master password of at least 12 characters. Plane migrates existing accounts and settings. On a new installation, enter your API ID and API Hash. [Get Telegram API keys](https://core.telegram.org/api/obtaining_api_id/)

The installer includes everything Plane needs to run. Open the updates dialog to check for a new version, see the last successful check, or read the release notes. To install an update, open the official GitHub Releases page from the dialog and run the installer after your current operations finish.

## Manage accounts

- Sign in with a Telegram login code, or drag `.session` files, `tdata` folders, and ZIP archives into the window. You can mix formats in one import.
- Search by name, username, or ID. Sort by name, import order, or Stars balance, and filter for Premium.
- View the phone number, two-step verification status, Stars balance, and Premium. Plane shows the current subscription period and any date Telegram provides. You can record an end date to see a countdown. Use the button next to the 2FA status to enable, change, or disable two-step verification (disabling requires the current password); passwords and hints are sent to Telegram and are not stored in Plane.
- Open Sign-in events and start checking your own account. Plane shows the event type and when it was received. Checking stops when the window is hidden, the tab closes, or Telegram returns an error or a wait. In Plane for Windows you can reveal the selected code for 15 seconds with window protection. Code copying to the clipboard and system sign-in notifications are off by default and can be enabled in the app settings. The notification appears only during an explicitly started check and contains no names, phone numbers, or codes. Optional local history stores just time and type for up to 100 events over 7 days per account. Turning history off or removing the account clears its entries. Updating removes older shared entries that have no account association.

The notification-area icon and Windows startup are off by default. At startup Plane opens with the vault locked and does not connect accounts. The icon menu includes Lock and Quit.
- Use the refresh controls to check saved sessions. Opening the catalogue and switching profiles use local data. Plane keeps Telegram's rate-limit pauses across restarts.
- Export a Telethon `.session` or a ZIP containing Telegram Desktop `tdata` from the profile.

Plane encrypts profiles, settings and sessions in `%LOCALAPPDATA%\Plane`. Unlocking requires the original Windows profile and master password. The Windows app locks on idle, sleep and screen lock. Session exports grant account access, so store them securely. [Telegram's guidance on parallel connections](https://core.telegram.org/api/errors#406-not-acceptable)

## Development

Run `npm ci` and `npm run dev` with Node.js 26 and npm. Development uses a separate `Plane-dev` directory. The Windows x64 build requires Git, Python, Visual Studio Build Tools with C++, and the Windows SDK. Run `npm ci --prefix desktop` and `npm run desktop:build` to build into `release/`.
