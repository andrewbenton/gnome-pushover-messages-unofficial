// make schemas
// GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR="$PWD/build/payload/schemas" gjs -m tests/iconAppearance.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {IconAppearance} from '../lib/iconAppearance.js';

function equal(actual, expected, label) {
    if (actual !== expected)
        throw new Error(`${label}: expected ${expected}, got ${actual}`);
}

equal(GLib.getenv('GSETTINGS_BACKEND'), 'memory', 'isolated backend required');
const path = GLib.get_current_dir();
const settings = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.pushover'});
const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
const key = 'icon-appearance';
const migrated = 'icon-appearance-migrated';

for (const [legacy, existing, expected] of [
    [null, null, 'system'],
    [true, null, 'dark'],
    [false, null, 'light'],
    [true, 'system', 'system'],
    [false, 'dark', 'dark'],
]) {
    for (const name of [key, migrated, 'darkmode'])
        settings.reset(name);
    if (legacy !== null)
        settings.set_boolean('darkmode', legacy);
    if (existing)
        settings.set_string(key, existing);

    let appearance = new IconAppearance(settings, path);
    equal(appearance.mode, expected, `migration from ${legacy}, existing ${existing}`);
    equal(settings.get_boolean(migrated), true, 'migration complete');
    if (legacy === null)
        equal(settings.get_user_value(key), null, 'fresh default stays unset');
    appearance.destroy();

    settings.set_boolean('darkmode', !legacy);
    appearance = new IconAppearance(settings, path);
    equal(appearance.mode, expected, 'reopen');
    appearance.destroy();
    settings.set_string(key, 'system');
    appearance = new IconAppearance(settings, path);
    equal(appearance.mode, 'system', 'explicit System persists');
    appearance.destroy();
    settings.reset(key);
    appearance = new IconAppearance(settings, path);
    equal(appearance.mode, 'system', 'reset ignores legacy value');
    appearance.destroy();
}

desktop.set_string('color-scheme', 'default');
const appearance = new IconAppearance(settings, path);
let modeUpdates = 0;
let logoUpdates = 0;
appearance.onModeChanged = () => modeUpdates++;
appearance.onLogoChanged = () => logoUpdates++;
let previousDark = false;
let expectedUpdates = 0;
for (const mode of ['light', 'dark', 'system']) {
    settings.set_string(key, mode);
    equal(appearance.mode, mode, 'selected mode');
    for (const scheme of ['default', 'prefer-dark', 'prefer-light']) {
        desktop.set_string('color-scheme', scheme);
        const dark = mode === 'system' ? scheme === 'prefer-dark' : mode === 'dark';
        if (dark !== previousDark)
            expectedUpdates++;
        previousDark = dark;
        equal(logoUpdates, expectedUpdates, `logo updates for ${mode}/${scheme}`);
        for (const png of [true, false]) {
            const logo = appearance.getLogo(png);
            const base = dark ? 'logo-bar-dark' : 'logo-bar';
            equal(logo, `${path}/img/${base}${png ? '.png' : '-symbolic.svg'}`, 'logo');
            equal(Gio.File.new_for_path(logo).query_exists(null), true, logo);
        }
    }
}
appearance.destroy();
appearance.destroy();
desktop.set_string('color-scheme', 'prefer-dark');
settings.set_string(key, 'dark');
equal(modeUpdates, 3, 'mode callbacks including same-image changes');
equal(logoUpdates, expectedUpdates, 'no logo callback after cleanup');
equal(appearance.mode, 'system', 'no update after cleanup');
print('Icon appearance tests passed');
