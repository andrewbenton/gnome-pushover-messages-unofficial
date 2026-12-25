# Pushover Messages GNOME extension (unofficial)
This extension is a privacy respecting Pushover notification client for GNOME.

Requires GNOME Shell 46 or newer (46–51 supported). Older GNOME Shell versions
(40–45) are no longer supported: they cannot load the modern extension format
this release uses.

GNOME notifications:

![image](https://user-images.githubusercontent.com/4825211/193239910-3fab4768-9640-4831-9790-fce06d29ba52.png)

## Sign in and manage notifications

Install GJS, libsoup 3, GTK 4, libadwaita and libsecret (including their
introspection data). Configure a persistent default keyring with a Secret
Service provider such as GNOME Keyring.

Open **Pushover → Settings**, enter your case-sensitive email, password and a
device name, then choose **Sign in**. If prompted, submit the current two-factor
code, including any leading zeros. You can cancel or retry a rejected code.
Use 1–25 ASCII letters, digits, underscores or hyphens for the device name.
If it is taken, edit the name and choose **Use new name**, or cancel.

The [Pushover Open Client API](https://pushover.net/api/client#login) uses
interactive login to receive messages. An application token is for sending
messages. The extension discards your password and code and saves the user
key, session secret, device ID and name together in your keyring. Preferences
and Shell use an opaque reference in GSettings to share the active session.
On upgrade, either process clears legacy email, password and device ID settings
even when notifications are off. Sign in once to set up secure storage.

- Turn **Pushover notifications** off to pause and back on to resume.
  Restarting Shell reuses the saved session.
- **Change account** pauses delivery before sign-in. Cancelling leaves the
  previous session paused. **Sign out** stops delivery and deletes the local
  session. It does not unregister your device on pushover.net.
- If the keyring is locked, use **Unlock / Retry** in Settings. If deletion
  was incomplete, retry after unlocking to remove the retired entry. If
  Settings reports a permissions problem, restore write access to the
  extension settings and retry. Retired sessions stay disabled during recovery.
  The extension has no plaintext fallback.
- Temporary connection failures retry with increasing delays up to five
  minutes. If Pushover rejects the session, sign in again. For a disabled
  device, re-enable it on pushover.net and retry, or sign in to register a
  device again.


# Installation
After completing one of the installation methods below, restart GNOME Shell (Xorg: Alt+F2, r, Enter - Wayland: log out or reboot) and enable the extension through the gnome-extensions app.

## Using GNOME Extension Manager
Open up the Extension Manager app in GNOME and simply search for 'Pushover'
![image](https://user-images.githubusercontent.com/4825211/193472271-303e8cf9-3abe-4d31-a1f2-720c7386eb1b.png)

## From official GNOME Extensions site
Visit the official GNOME page to quickly Toggle enablement of the extension here:

[<img src="https://raw.githubusercontent.com/cwittenberg/thisipcan.cyou/main/img/get-it-on-ego.svg?sanitize=true" alt="Get it on GNOME Extensions" height="100" align="middle">](https://extensions.gnome.org/extension/5377/pushover-message-notifications/)

## From source
Clone the repository outside the GNOME Shell extensions directory. Run these
commands from the checkout root with GNU Make, Python 3, `glib-compile-schemas`
(GLib), `zip` and GNU coreutils installed.

- `make check` strictly validates the settings schema without compiling it to disk.
- `make schemas` resets `build/payload/` and compiles the validated schema
  into `build/payload/schemas/gschemas.compiled`.
- `make` (or `make build`) assembles the extension in `build/payload/`.
- `make package` creates `build/<uuid>.shell-extension.zip`.
- `make install` installs for the current user under
  `$XDG_DATA_HOME/gnome-shell/extensions/<uuid>/` (default:
  `~/.local/share/gnome-shell/extensions/<uuid>/`).
- `make clean` removes only `build/`, leaving installations intact.

Build, package and install automatically regenerate the schema and read the
UUID from `metadata.json`. Use a real directory for `build/`. Installation
refuses symbolic links at the UUID directory or any managed path inside it.
Reinstalling preserves unrelated files, including cached icons. After installing
for your user, follow the restart and enable instructions above.

To inspect a staged installation without changing your GNOME Shell setup,
replace the entire extensions directory with a temporary parent:

```sh
stage=$(mktemp -d)
make install INSTALL_ROOT="$stage"
ls "$stage"
```

## Development checks

From the repository root:

```sh
make schemas
node tests/diagnostics.js
tmp=$(mktemp -d)
glib-compile-schemas --strict --targetdir="$tmp" schemas
cmp "$tmp/gschemas.compiled" build/payload/schemas/gschemas.compiled
GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR="$PWD/build/payload/schemas" gjs -m tests/run.js
GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR="$PWD/build/payload/schemas" gjs -m tests/iconAppearance.js
```

Tests use synthetic credentials, an in-memory store, simulated HTTP responses
and a manual timer. For desktop smoke testing on GNOME Shell 46–51, use a
disposable account and keyring:

1. Start Preferences and Shell in either order after upgrading. Confirm legacy
   settings are empty and debug logs and keyring labels contain no account data.
2. Cancel a two-factor prompt, then sign in. Confirm one notification arrives
   for a test message. Pause, resume and restart Shell without signing in again.
3. Lock the keyring before restarting Shell. Check for a single pause notice
   and no background prompts. Unlock from Preferences and retry.
4. Disable the device remotely and check recovery in both processes. Switch
   accounts using the same device name and check that delivery follows the
   active account. Sign out and verify keyring deletion, including after a
   locked sign-out followed by unlock and retry.

# License
The gnome extension is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation; either version 3 of the License, or (at your option) any later version.

# Author
Developed by Christian Wittenberg.
Questions: gnome@ipcan.cyou
