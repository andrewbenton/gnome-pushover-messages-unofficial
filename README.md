# Pushover Messages GNOME extension (unofficial)
This extension is a privacy respecting Pushover notification client for GNOME.

Requires GNOME Shell 46 or newer (46–51 supported). Older GNOME Shell versions
(40–45) are no longer supported: they cannot load the modern extension format
this release uses.

GNOME notifications:

![image](https://user-images.githubusercontent.com/4825211/193239910-3fab4768-9640-4831-9790-fce06d29ba52.png)

Settings screen and how notifications look like in the GNOME Message tray:

![image](https://user-images.githubusercontent.com/4825211/193471194-8eb0eab3-d68f-4135-b41f-4e8aaddbbf02.png)
![image](https://user-images.githubusercontent.com/4825211/193472141-fb3ef9e7-2e1d-409b-b27a-fac2fbd08b15.png)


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

# License
The gnome extension is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation; either version 3 of the License, or (at your option) any later version.

# Author
Developed by Christian Wittenberg.
Questions: gnome@ipcan.cyou
