# Pushover Messages GNOME extension (unofficial)

[This fork](https://github.com/andrewbenton/gnome-pushover-messages-unofficial)
displays Pushover messages as desktop notifications on GNOME Shell 46–51.
It is an unofficial Pushover Open Client. Pushover does not release or support it.

## Install from source

- **Runtime:** Install GJS, libsoup 3, GTK 4, libadwaita and libsecret,
  including their introspection data. Configure a persistent default keyring
  with a Secret Service provider such as GNOME Keyring.
- **Build:** Install Git, GNU Make, Python 3, GNU coreutils and GLib’s
  `glib-compile-schemas`. Packaging also requires `zip`.

Clone outside the GNOME Shell extensions directory. Run the build and
installation commands as your desktop user:

```sh
git clone https://github.com/andrewbenton/gnome-pushover-messages-unofficial
cd gnome-pushover-messages-unofficial
make check
make
make install
```

`make check` validates the settings schema without writing it to disk.
`make` assembles the extension in `build/payload/`. `make install` rebuilds
and copies it to `$XDG_DATA_HOME/gnome-shell/extensions/` under its UUID,
`gnome-pushover-messages-unofficial@iwont.cyou`. The default location is
`~/.local/share/gnome-shell/extensions/gnome-pushover-messages-unofficial@iwont.cyou/`.

Use a real directory for `build/`. Installation refuses symbolic links at
the UUID directory or any managed path inside it. Reinstalling replaces
managed files and preserves unrelated files, including cached icons.

### Activate the extension

1. On Wayland, log out and back in. On Xorg, you can also press **Alt+F2**,
   type `r` and press **Enter** to restart GNOME Shell.
2. Enable **Pushover Message Notifications** in the Extensions app or run:

   ```sh
   gnome-extensions enable gnome-pushover-messages-unofficial@iwont.cyou
   ```

3. Open **Pushover → Settings** from the top bar.

## Sign in and register a device

[Create a Pushover account](https://pushover.net/signup) if needed. Under the
[Open Client API](https://pushover.net/api/client) rules, this extension counts
as a Desktop device. To continue using it, you must already have a
[Pushover for Desktop license](https://pushover.net/clients/desktop) or buy
one within 30 days of device activation. This service license is separate
from the extension’s GPL license.

1. In **Pushover account**, enter your email address and password. Both are
   case-sensitive. An application token can send messages but cannot start
   the user session required to receive them.
2. Choose a unique device name for this account (1–25 ASCII letters, digits,
   `_` or `-`) and select **Sign in**.
3. If prompted, enter the current two-factor code, including leading zeros,
   and select **Submit**. You can cancel or retry a rejected code.
4. If the device name is taken, edit it and select **Use new name**, or cancel.
5. Send a test message to the newly registered device from your Pushover
   dashboard and check for a GNOME notification.

### Session storage and recovery

The extension sends your login details to Pushover and discards the email,
password and two-factor code after login. It stores the user key, session
secret, device ID and device name together in your keyring. Preferences and
Shell share the session through an opaque reference in GSettings. There is
no plaintext fallback.

On upgrade, opening Preferences or starting the extension clears legacy email,
password and device ID settings even when notifications are off. Sign in once
to migrate from those settings to keyring storage.

- Turn **Pushover notifications** off to pause and back on to resume.
  Restarting Shell reuses the saved session.
- **Change account** pauses delivery before sign-in. Cancelling leaves the
  previous session paused. **Sign out** stops delivery and deletes the local
  session. It does not unregister your device on pushover.net.
- If the keyring is locked, use **Unlock / Retry** in Settings. If deletion
  was incomplete, retry after unlocking to remove the retired entry. If
  Settings reports a permissions problem, restore write access to the
  extension settings and retry. Retired sessions stay disabled during recovery.
- If Pushover rejects the session, sign in again. For a disabled
  device, re-enable it on pushover.net and retry, or sign in to register a
  device again.

## Delivery and emergency alerts

The extension polls Pushover, normally waiting seven seconds between cycles.
Messages can arrive late, especially after temporary failures, when the retry
delay increases up to five minutes.

Notifications use the message title. If it is missing, empty or all whitespace,
the heading uses the sending app’s name, falling back to **Pushover**.

| Pushover priority | GNOME behavior |
| --- | --- |
| -2 | Clear from this device’s queue without a notification or history entry. |
| -1 | Silent, low urgency. The message may appear only in history. |
| 0, missing or invalid | Normal urgency. |
| 1 | High urgency. GNOME still controls banners and sound. |
| 2 or higher | Emergency message, currently shown once per delivery at normal urgency. |

High urgency does not bypass Do Not Disturb or guarantee a banner or sound.

**For critical alerts, use a client that supports emergency acknowledgment.**
This extension shows [emergency messages](https://pushover.net/api/client#p2)
as ordinary GNOME notifications, without a persistent alert or a way to
acknowledge the receipt. Reporting the highest processed message ID clears
the device’s queue through that ID. Neither clearing the queue nor dismissing
the notification stops Pushover’s emergency retries.

### Image attachments

The extension shows eligible notifications as text and may include the sending
app’s icon. It does not fetch or display attached images. Previews are deferred
because Open Client support remains unconfirmed.

Pushover’s documentation and support pages (checked December 30, 2026):

- [Message Downloading](https://pushover.net/api/client#download) defines `icon`
  as the app icon and allows additional fields. It does not specify how to tell
  whether an attachment is present or how to authenticate and download one.
  Pushover marked the [Open Client image download request](https://support.pushover.net/i117-open-client-api-download-image-message)
  **Declined**.
- [Attachments](https://pushover.net/api#attachments) describes official apps
  and limits uploads to one image of up to 5,242,880 bytes per message.
  Open Client download formats, size limits and other restrictions remain unknown.
- [Notification storage and delivery](https://support.pushover.net/i39-notification-storage-and-delivery)
  describes automatic deletion of unacknowledged images after three days.
  Neither that policy nor [Message Deleting](https://pushover.net/api/client#delete)
  establishes how long an Open Client could retrieve an image or whether
  clearing the device queue would end access.

## Optional build and staging commands

Run individual targets from the checkout root:

```sh
make schemas  # Reset build/payload/ and compile schemas/gschemas.compiled there
make build    # Same as make (the default)
make package  # Create build/gnome-pushover-messages-unofficial@iwont.cyou.shell-extension.zip
make clean    # Remove only build/, leaving installations intact
```

To inspect the files without installing into GNOME Shell, use a temporary
`INSTALL_ROOT` instead of the normal `make install` step. Make appends the
UUID to this directory. Staging alone does not activate the extension.

```sh
stage=$(mktemp -d)
make install INSTALL_ROOT="$stage"
ls "$stage"
```

## Development checks

Install Node.js for the diagnostics test and run from the repository root:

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
3. With banners enabled, send priorities -2 through 1 with and without titles.
   Check headings and history against the table, including silence at -1 and
   no entry at -2. Repeat with Do Not Disturb on and check that high urgency
   respects it.
4. Lock the keyring before restarting Shell. Check for a single pause notice
   and no background prompts. Unlock from Preferences and retry.
5. Disable the device remotely and check recovery in both processes. Switch
   accounts using the same device name and check that delivery follows the
   active account. Sign out and verify keyring deletion, including after a
   locked sign-out followed by unlock and retry.

### GNOME Shell 46 notification history

Install and activate the checkout in a fresh, disposable Shell 46.x session
as above. Stay signed out. In Bash on that session’s bus, save the
initial settings and create a magenta test icon with ImageMagick:

```bash
uuid=gnome-pushover-messages-unofficial@iwont.cyou
ext=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid
appearance() { gsettings --schemadir "$ext/schemas" "$1" org.gnome.shell.extensions.pushover icon-appearance "${@:2}"; }
scheme() { gsettings "$1" org.gnome.desktop.interface color-scheme "${@:2}"; }
old_mode=$(appearance get)
old_scheme=$(scheme get)
convert -size 75x75 xc:magenta "$ext/icons/history-test.png"
appearance set light
scheme set default
```

Open Looking Glass (**Alt+F2**, `lg`, **Enter**) and evaluate this once:

```js
((e) => { e.notify('Fallback', 'Logo test'); e.notify('Custom', 'Cache test', 'history-test'); })(Main.extensionManager.lookup('gnome-pushover-messages-unofficial@iwont.cyou').stateObj)
```

Close Looking Glass, let banners expire and open the clock. Check the icons
beside **Fallback** (blue `img/logo-bar.png`) and **Custom** (magenta).
Keep history open and run each command separately from the same terminal
via remote access or a timed script. Capture both rows after each change.

```bash
appearance set dark      # Black img/logo-bar-dark.png
appearance set light     # Blue
scheme set prefer-dark   # Still blue
scheme set default       # Still blue
appearance set system    # Blue
scheme set prefer-dark   # Black
scheme set default       # Blue
```

Track the rows by title: Fallback may move above Custom when its icon changes.
Custom must stay magenta. Compare both rows again after closing and reopening
history. Do not resend, reload or judge by the panel or source icon. See the
[run record](tests/gnome46-icon-history.md). Dismiss the entries, then clean up:

```bash
appearance set "$old_mode"
scheme set "$old_scheme"
rm "$ext/icons/history-test.png"
```

## License and credit

Christian Wittenberg is the original author. You may redistribute or modify
this extension under the [GNU General Public License](LICENSE), version 3
or (at your option) any later version.
