// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2022 Christian Wittenberg
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import GObject from 'gi://GObject';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {PushoverAPI} from '../lib/api.js';
import {SessionStore, activeRef, migrate, validName} from '../lib/sessionStore.js';
import {SignIn} from '../lib/signIn.js';

function feedback(state) {
    const messages = {
        busy: _('Working…'),
        challenge: _('Enter your current two-factor code.'),
        wrongCode: _('Code rejected. Try a new code or cancel.'),
        credentials: _('Sign-in failed. Check your email and password.'),
        incomplete: _('Enter your email and password.'),
        name: _('Use 1–25 letters (A–Z, a–z), digits, underscores or hyphens for the device name.'),
        conflict: _('Name taken. Enter a different device name or cancel.'),
        cancelled: _('Cancelled.'),
        switching: _('Notifications paused. Sign in to replace the current account.'),
        pauseFailed: _('Cannot pause notifications to change accounts. Check settings permissions and try again.'),
        saveFailed: _('Could not enable notifications. Check settings permissions and reopen Settings.'),
        offline: _('Connection failed or timed out. Check your network and try again.'),
        temporary: _('Pushover is busy or unavailable. Try again later.'),
        malformed: _('Unexpected Pushover response. Check the service and try again.'),
        device: _('Re-enable this device on pushover.net and retry, or sign in to register again.'),
        rejected: _('Request rejected. Check your device on pushover.net and retry or sign in again.'),
        expired: _('Session rejected. Sign in again.'),
        deleting: _('Deletion incomplete. Check settings permissions and retry.'),
        locked: _('Unlock the keyring to access your session.'),
        unavailable: _('Cannot access secure storage. Check your default keyring and retry.'),
        missing: _('Saved session missing. Sign in again.'),
        corrupt: _('Saved session unreadable. Sign in again.'),
        migration: _('Could not clear old credentials. Check settings permissions and reopen Settings.'),
        signin: _('Sign in once to store your session in the keyring.'),
        empty: _('Sign in to receive notifications.'),
        ok: _('Signed in.'),
    };
    return messages[state] ?? messages.signin;
}

export default GObject.registerClass(
    class PushoverMessages_GeneralPage extends Adw.PreferencesPage {
        _init(settings, appearance) {
            super._init({title: _('Settings'), icon_name: 'preferences-system-symbolic'});
            this.settings = settings;
            this.switching = false;
            this.clean = migrate(settings);
            this.store = new SessionStore(settings);
            this.controller = new SignIn(settings, this.store, new PushoverAPI(settings), state => {
                if (state === 'pauseFailed') {
                    this.switching = false;
                    this.email.text = '';
                    this.render(state);
                } else if (state === 'ok' || (state === 'cancelled' && this.switching)) {
                    this.switching = false;
                    this.email.text = '';
                    if (!this.closed)
                        this.refresh();
                } else {
                    this.render(state);
                }
            });

            const account = new Adw.PreferencesGroup({title: _('Pushover account')});
            this.add(account);
            this.status = new Adw.ActionRow({title: _('Session'), use_markup: false});
            this.email = new Adw.EntryRow({title: _('Email address')});
            this.password = new Adw.PasswordEntryRow({title: _('Password')});
            this.device = new Adw.EntryRow({title: _('Device name'),
                text: settings.get_string('devicename') || 'GNOME'});
            this.code = new Adw.PasswordEntryRow({title: _('Two-factor code')});
            for (const row of [this.status, this.email, this.password, this.device, this.code])
                account.add(row);

            const actions = new Gtk.Box({spacing: 6, margin_top: 8, halign: Gtk.Align.END});
            account.add(actions);
            const button = (label, callback) => {
                const widget = new Gtk.Button({label});
                widget.connect('clicked', callback);
                actions.append(widget);
                return widget;
            };
            this.cancel = button(_('Cancel'), () => this.controller.cancel());
            this.retry = button(_('Unlock / Retry'), () => this.refresh(true));
            this.switchAccount = button(_('Change account'), () => {
                if (!this.controller.pauseDelivery())
                    return this.render('pauseFailed');
                this.switching = true;
                this.render('switching');
            });
            this.logout = button(_('Sign out'), () => this.signOut());
            this.login = button(_('Sign in'), () =>
                this.controller.start(this.email.text, this.password.text, this.device.text));
            this.submit = button(_('Submit'), () => this.controller.submit(this.code.text));
            this.rename = button(_('Use new name'), () =>
                this.controller.resolveConflict(this.device.text));
            this.device.connect('changed', () => this.syncConflict());

            const service = new Adw.PreferencesGroup({title: _('Service')});
            this.add(service);
            this.enabled = new Adw.SwitchRow({title: _('Pushover notifications')});
            service.add(this.enabled);
            this.enabled.connect('notify::active', () => {
                if (!this.updating && this.enabled.sensitive &&
                    (!settings.set_boolean('connected', this.enabled.active) ||
                    settings.get_boolean('connected') !== this.enabled.active))
                    this.render('saveFailed');
            });
            const behavior = new Adw.PreferencesGroup({title: _('Behavior')});
            this.add(behavior);
            const modes = ['system', 'light', 'dark'];
            const appearanceRow = new Adw.ComboRow({
                title: _('Icon appearance'),
                model: Gtk.StringList.new([_('System'), _('Light'), _('Dark')]),
                selected: modes.indexOf(appearance.mode),
            });
            appearance.onModeChanged = mode => {
                appearanceRow.selected = modes.indexOf(mode);
            };
            appearanceRow.connect('notify::selected', row => {
                const mode = modes[row.selected];
                if (mode && mode !== appearance.mode && !settings.set_string('icon-appearance', mode))
                    row.selected = modes.indexOf(appearance.mode);
            });
            behavior.add(appearanceRow);
            const debug = new Adw.SwitchRow({
                title: _('Debug mode'), subtitle: _('Log request outcomes to the system log'),
            });
            behavior.add(debug);
            settings.bind('debug', debug, 'active', Gio.SettingsBindFlags.DEFAULT);

            this.handler = settings.connect('changed', (_, key) => {
                if (this.controller.attempt || this.removing ||
                    (this.cleaning && (key === 'pending-deletions' || this.retryingDeletion)))
                    return;
                if (key === 'connected')
                    this.syncSwitch();
                else if (['session-ref', 'pending-deletions', 'recovery'].includes(key))
                    this.refresh();
            });
            this.refresh();
        }

        syncConflict() {
            this.rename.sensitive = validName(this.device.text) &&
                this.device.text !== this.controller.attempt?.name;
        }

        syncSwitch() {
            this.updating = true;
            this.enabled.active = this.settings.get_boolean('connected');
            this.updating = false;
        }

        async refresh(unlock = false) {
            this.loading?.cancel();
            const cancel = new Gio.Cancellable();
            this.loading = cancel;
            this.render('loading');
            if (!this.clean)
                return this.render('migration');
            const result = await this.store.load(unlock, cancel);
            if (cancel.is_cancelled())
                return;
            if (unlock && !['locked', 'unavailable'].includes(result.kind)) {
                this.cleaning = true;
                this.retryingDeletion = this.settings.get_string('recovery') === 'deleting';
                await this.store.retry(result, cancel);
                this.cleaning = false;
                this.retryingDeletion = false;
            }
            if (cancel.is_cancelled())
                return;
            this.usable = result.kind === 'ok';
            if (this.usable)
                this.device.text = result.record.name;
            const recovery = this.settings.get_string('recovery');
            const state = this.usable || result.kind === 'empty'
                ? recovery || result.kind : result.kind;
            this.render(state);
        }

        render(state) {
            this.password.text = '';
            this.code.text = '';
            if (this.closed)
                return;
            const active = Boolean(activeRef(this.settings));
            const pending = this.settings.get_strv('pending-deletions').length > 0;
            const challenge = ['challenge', 'wrongCode'].includes(state);
            const conflict = state === 'conflict';
            const busy = state === 'busy' || state === 'loading';
            const idle = !busy && !challenge && !conflict && this.clean;
            const recovery = this.settings.get_string('recovery');
            const blocked = ['locked', 'unavailable'].includes(state) || recovery === 'deleting';
            const form = idle && !blocked && (!active || !this.usable || !!recovery || this.switching);
            let hint = pending ? '\n' + _('Deletion incomplete. Unlock and retry.') : '';
            if (recovery === 'deleting')
                hint = state === 'deleting' ? '' : '\n' + feedback('deleting');
            this.status.subtitle = feedback(busy ? 'busy' : state) + hint;
            this.email.visible = this.password.visible = this.login.visible = form;
            this.device.visible = form || conflict || (active && this.usable && idle);
            this.device.sensitive = form || conflict;
            this.submit.visible = this.code.visible = challenge;
            this.rename.visible = conflict;
            if (conflict)
                this.syncConflict();
            this.cancel.visible = !!this.controller.attempt || (idle && !!this.switching);
            this.logout.visible = idle && active && !this.switching;
            this.switchAccount.visible = idle && active && !form && !blocked;
            this.retry.visible = idle && (blocked || pending || (active && !!recovery));
            this.enabled.sensitive = idle && active && !!this.usable && !recovery && !blocked && !this.switching;
            this.syncSwitch();
            if (conflict || state === 'name') {
                this.device.grab_focus();
                this.device.select_region(0, -1);
            }
        }

        async signOut() {
            this.removing = true;
            this.render('loading');
            this.email.text = '';
            this.device.text = 'GNOME';
            await this.store.signOut();
            this.removing = false;
            if (!this.closed)
                this.refresh();
        }

        close() {
            this.closed = true;
            this.password.text = '';
            this.code.text = '';
            this.settings.disconnect(this.handler);
            this.loading?.cancel();
            this.controller.cancel();
        }
    });
