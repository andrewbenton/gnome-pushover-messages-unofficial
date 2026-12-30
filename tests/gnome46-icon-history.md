# GNOME Shell 46 notification history — pass

2026-12-30, checkout `080068d24c7278d18134e32e1aa4f86decc7515f`.
On the build host, `make build` and the in-memory `gjs -m tests/iconAppearance.js`
check from [Development checks](../README.md#development-checks) passed.

## Live run

I staged `make install` with `INSTALL_ROOT` and copied the UUID directory
into a fresh user's `~/.local/share/gnome-shell/extensions/` before starting
Shell. The disposable Ubuntu 24.04.5 Podman container ran GNOME Shell **46.0**
(confirmed by `org.gnome.Shell.ShellVersion` over session D-Bus), Mutter
46.2, X11 on Xvfb at 1280×800. The minimal session lacked the Extensions
D-Bus service, so I enabled the UUID through `org.gnome.shell enabled-extensions`.
Initial appearance was `system`, desktop scheme `default`. Pushover stayed
signed out.

I used the [README fixture](../README.md#gnome-shell-46-notification-history)
in the installed copy, selected Light and ran this once in Looking Glass:

```js
((e) => { e.notify('Fallback', 'Logo test'); e.notify('Custom', 'Cache test', 'history-test'); })(Main.extensionManager.lookup('gnome-pushover-messages-unofficial@iwont.cyou').stateObj)
```

After banners expired, I opened the clock and changed settings from a
second process on the same session bus. Each capture shows the two history
rows one second after the step. The large icons beside the titles are the
ones under test. Blue and black refer to `img/logo-bar.png` and
`img/logo-bar-dark.png`; Custom should always show the magenta square.

| Frame | Action | Fallback expected / seen | Custom expected / seen | Result |
| --- | --- | --- | --- | --- |
| 01 | Open in Light, default | Blue / blue | Magenta / magenta | Pass |
| 02 | Select Dark | Black / black | Magenta / magenta | Pass |
| 03 | Select Light | Blue / blue | Magenta / magenta | Pass |
| 04 | Set prefer-dark in Light | Blue / blue | Magenta / magenta | Pass |
| 05 | Restore default in Light | Blue / blue | Magenta / magenta | Pass |
| 06 | Select System | Blue / blue | Magenta / magenta | Pass |
| 07 | Set prefer-dark in System | Black / black | Magenta / magenta | Pass |
| 08 | Restore default in System | Blue / blue | Magenta / magenta | Pass |
| 09 | Close and reopen clock | Blue / blue | Magenta / magenta | Pass |

Frames 01–09, left to right across each row. Individual crops are in
`.forge/evidence/history/` in the review worktree.

![Nine history views showing both retained notifications](gnome46-icon-history.png)

Fallback moved above Custom at frame 02. Both titles and bodies remained
present, with no visible duplicates or replacements. The small Pushover
header icons changed together; the large Custom icon stayed magenta.
History remained open through frame 08 without resending or reloading.
Reopening showed the same result. Shell logged theme `toggle-off.svg`
format warnings in this minimal session; no extension errors or missing
notification PNGs were observed. I cleared both entries, confirmed empty
history, restored System/default and removed the fixture.

## Independent check of the initial view

In a second fresh X11 session on the same Shell 46.0 installation, I
compared the installed extension with the build payload. Only the magenta
fixture differed. Starting from System/default, I repeated the Light setup
and Looking Glass invocation above. After the banners expired, the
[open clock menu](gnome46-history-open.png) showed both expected icons.
The nine transition frames above come from the first session.
