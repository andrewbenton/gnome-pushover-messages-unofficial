import Gio from 'gi://Gio';

function migrate(settings) {
    if (settings.get_boolean('icon-appearance-migrated'))
        return;

    if (settings.get_user_value('icon-appearance') === null) {
        // The old default was true, but only an explicit choice is an override.
        const legacy = settings.get_user_value('darkmode');
        if (legacy !== null && !settings.set_string('icon-appearance', legacy.unpack() ? 'dark' : 'light'))
            return;
    }
    settings.set_boolean('icon-appearance-migrated', true);
}

export class IconAppearance {
    constructor(settings, path) {
        migrate(settings);
        this._path = path;
        this._settings = settings;
        this._desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._modeId = settings.connect('changed::icon-appearance', () => this._update());
        this._schemeId = this._desktop.connect('changed::color-scheme', () => this._update());
        this._update();
    }

    _update() {
        const mode = this._settings.get_string('icon-appearance');
        const scheme = this._desktop.get_string('color-scheme');
        const dark = mode === 'dark' || (mode === 'system' && scheme === 'prefer-dark');
        if (this.mode !== mode) {
            this.mode = mode;
            this.onModeChanged?.(mode);
        }
        if (this._dark !== dark) {
            this._dark = dark;
            this.onLogoChanged?.();
        }
    }

    getLogo(asPNG = false) {
        return `${this._path}/img/logo-bar${this._dark ? '-dark' : ''}${asPNG ? '.png' : '-symbolic.svg'}`;
    }

    destroy() {
        if (!this._modeId)
            return;
        this._settings.disconnect(this._modeId);
        this._desktop.disconnect(this._schemeId);
        this._modeId = this._schemeId = 0;
        this.onLogoChanged = this.onModeChanged = null;
    }
}
