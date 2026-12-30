/*
 * Copyright (c) 2022 Christian Wittenberg
 *
 * GNOME Pushover Messages shell extension is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by the
 * Free Software Foundation; either version 3 of the License, or (at your
 * option) any later version. This extension is not owned or developed by Pushover itself. 
 * Pushover, its name and logo are registered trademarks of Pushover LLC.
 *
 * GNOME Pushover Messages shell extension is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY
 * or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU General Public License
 * for more details. 
 *
 * You should have received a copy of the GNU General Public License along
 * with Gnome Documents; if not, write to the Free Software Foundation,
 * Inc., 51 Franklin St, Fifth Floor, Boston, MA  02110-1301  USA
 *
 * Author:
 * Christian Wittenberg <dev@iwont.cyou>
 *
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Soup from 'gi://Soup?version=3.0';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {PushoverAPI} from './lib/api.js';
import {SessionStore} from './lib/sessionStore.js';
import {Poller} from './lib/poller.js';
import {IconAppearance} from './lib/iconAppearance.js';

const Indicator = GObject.registerClass(
    class Indicator extends PanelMenu.Button {
        _init(extension) {
            super._init(0.0, _(extension.metadata['name']));

            this._extension = extension;

            this.logoIcon = new St.Icon({gicon: extension.getLogoIcon()});
            this.add_child(this.logoIcon);

            // gjs does not auto-bind `this` for connected method references
            // (the handler would see this=null), so bind explicitly — the
            // same pattern gnome-shell's own panelMenu.js uses.
            this.connect('button-press-event', this._onButtonClicked.bind(this));

            const settingsItem = new PopupMenu.PopupMenuItem(_('Settings'));
            settingsItem.connect('activate', () => {
                extension.openPreferences();
            });
            this.menu.addMenuItem(settingsItem);

            extension.log('GLib version used: ' + GLib.MAJOR_VERSION + "." + GLib.MINOR_VERSION);
        }

        _onButtonClicked(obj, e) {
            this._extension.log('Extension clicked');
        }
    });

export default class PushoverExtension extends Extension {
    constructor(metadata) {
        super(metadata);

        this._settings = null;
        this._poller = null;
        this._indicator = null;
        this._source = null;
        this._fallbackHandlers = new Map();
    }

    log(s) {
        if (this._settings?.get_boolean('debug'))
            console.log('===gnome-pushover-messages-unofficial===>' + s);
    }

    getLogo(asPNG = false) {
        return this._appearance.getLogo(asPNG);
    }

    getLogoIcon() {
        return new Gio.FileIcon({file: Gio.File.new_for_path(this.getLogo(true))});
    }

    _refreshIcons() {
        const icon = this.getLogoIcon();
        this._indicator.logoIcon.gicon = icon;
        if (this._source)
            this._source.icon = icon;
        for (const notification of this._fallbackHandlers.keys())
            notification.gicon = icon;
    }

    _clearSource() {
        this._source?.disconnect(this._sourceDestroyId);
        this._source = null;
        this._sourceDestroyId = 0;
        for (const [notification, id] of this._fallbackHandlers)
            notification.disconnect(id);
        this._fallbackHandlers.clear();
    }

    // Download application specific icons from Pushover and cache locally
    // This to prevent unwanted load on Pushover.net
    // Note: the cache lives inside the extension directory; moving it to the
    // user cache dir is a possible follow-up.
    getCachedIcon(iconName) {
        const iconFileDestination = this.path + '/icons/' + iconName + '.png';

        const newFile = Gio.File.new_for_path(iconFileDestination);

        // detects if icon is cached (exists)
        const fileExists = newFile.query_exists(null);

        if (!fileExists) {
            // download and save in cache folder
            // do this synchronously to ensure notifications always get a logo
            const url = 'https://api.pushover.net/icons/' + iconName + '.png';
            const session = new Soup.Session({timeout: 5});
            const message = Soup.Message.new('GET', url);
            const bytes = session.send_and_read(message, null);

            if (bytes != null && message.status_code === Soup.Status.OK) {
                try {
                    newFile.replace_contents(GLib.Bytes.new(bytes.get_data()), null, false,
                        Gio.FileCreateFlags.REPLACE_DESTINATION, null);
                } catch {
                    this.log('Icon cache write failed');
                }
            }
        }

        return iconFileDestination;
    }

    // Create GNOME Notification
    // Modern (GNOME 46+) MessageTray pattern: one lazily created, reusable
    // source per extension; notifications are added via source.addNotification().
    // Keep history at every urgency and leave sound unset, including for LOW.
    notify(title, msg, iconName = null, urgency = 'NORMAL') {
        if (!this._source) {
            this._source = new MessageTray.Source({
                title: 'Pushover',
                icon: this.getLogoIcon(),
            });
            this._sourceDestroyId = this._source.connect('destroy', () => this._clearSource());
            // ensure notification is added to GNOME message tray
            Main.messageTray.add(this._source);
        }

        let appIcon = null;
        if (typeof iconName === 'string' && /^[\w-]+$/.test(iconName)) {
            try {
                const file = Gio.File.new_for_path(this.getCachedIcon(iconName));
                if (file.query_exists(null))
                    appIcon = new Gio.FileIcon({file});
            } catch {
                this.log('Application icon unavailable');
            }
        }
        const notification = new MessageTray.Notification({
            source: this._source,
            title,
            body: msg,
            gicon: appIcon ?? this._source.icon,
            urgency: MessageTray.Urgency[urgency],
        });

        if (!appIcon) {
            const id = notification.connect('destroy', () => {
                notification.disconnect(id);
                this._fallbackHandlers.delete(notification);
            });
            this._fallbackHandlers.set(notification, id);
        }
        this._source.addNotification(notification);
    }

    notifyEmergency(message, title) {
        // Show one normal notice until persistent alerts and receipt actions are supported.
        this.notify(title, message.message, message.icon);
    }

    enable() {
        // Retrieve settings from schema
        this._settings = this.getSettings();
        this._appearance = new IconAppearance(this._settings, this.path);

        this._indicator = new Indicator(this);
        this._appearance.onLogoChanged = () => this._refreshIcons();
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this.log('Started');

        this._poller = new Poller(this._settings, new SessionStore(this._settings),
            new PushoverAPI(this._settings), this.notify.bind(this), undefined,
            this.notifyEmergency.bind(this));
        this._poller.start();
    }

    disable() {
        this._poller?.stop();
        this._poller = null;
        this._appearance?.destroy();
        this._appearance = null;
        this._source?.destroy();
        this._clearSource();
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }

        this.log('Stopped');
        this._settings = null;
    }
}
