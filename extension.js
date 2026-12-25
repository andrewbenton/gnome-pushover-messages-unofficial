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

// Be friendly, refresh every 7 secs
const POLL_TIMEOUT = 7;

const Indicator = GObject.registerClass(
    class Indicator extends PanelMenu.Button {
        _init(extension) {
            super._init(0.0, _(extension.metadata['name']));

            this._extension = extension;

            const file = Gio.File.new_for_path(extension.getLogo(true));

            const logoIcon = new St.Icon({
                gicon: new Gio.FileIcon({file}),
            });
            this.add_child(logoIcon);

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
        this._api = null;
        this._indicator = null;
        this._sourceLoopID = null;
        this._source = null;
        this._previousEnablementStatus = false;
    }

    log(s) {
        if (this._settings?.get_boolean('debug'))
            console.log('===gnome-pushover-messages-unofficial===>' + s);
    }

    // Path of the extension's logo, optionally as PNG.
    // Dark variant is used when the darkmode setting is enabled.
    getLogo(asPNG = false, file = 'logo-bar') {
        const darkmode = this._settings?.get_boolean('darkmode') ?? true;
        return this.path + '/img/' + file + (darkmode ? '-dark' : '') + (asPNG ? '.png' : '-symbolic.svg');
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
            const session = new Soup.Session();
            const message = Soup.Message.new('GET', url);
            const bytes = session.send_and_read(message, null);

            if (bytes != null && message.status_code === Soup.Status.OK) {
                try {
                    newFile.replace_contents(GLib.Bytes.new(bytes.get_data()), null, false,
                        Gio.FileCreateFlags.REPLACE_DESTINATION, null);
                } catch (e) {
                    this.log('Error in cached icon');
                    this.log(String(e));
                }
            }
        }

        return iconFileDestination;
    }

    // Create GNOME Notification
    // Modern (GNOME 46+) MessageTray pattern: one lazily created, reusable
    // source per extension; notifications are added via source.addNotification().
    // NORMAL urgency keeps the notification in the tray/history, matching the
    // non-transient behavior of previous releases.
    notify(title, msg, iconName = null) {
        let file = null;
        if (iconName == null) {
            // use default extension's logo if no Pushover icon specified
            const logoFile = this.getLogo(true);
            this.log(logoFile);
            file = Gio.File.new_for_path(logoFile);
        } else {
            const cachedIcon = this.getCachedIcon(iconName);
            file = Gio.File.new_for_path(cachedIcon);
        }

        const gicon = new Gio.FileIcon({file});

        if (!this._source) {
            this._source = new MessageTray.Source({
                title: 'Pushover',
                icon: gicon,
            });
            this._source.connect('destroy', () => {
                this._source = null;
            });
            // ensure notification is added to GNOME message tray
            Main.messageTray.add(this._source);
        }

        const notification = new MessageTray.Notification({
            source: this._source,
            title,
            body: msg,
            gicon,
            urgency: MessageTray.Urgency.NORMAL,
        });

        this._source.addNotification(notification);
    }

    // Poll the Pushover API once; re-arm the timer afterwards.
    async _poll() {
        const isEnabled = this._settings.get_boolean('connected');

        // if in Prefs the loop is disabled - dont engage Pushover processing
        if (this._previousEnablementStatus !== isEnabled) {
            if (this._previousEnablementStatus) {
                this.notify('Pushover notifications', 'Disabled');
            } else {
                this.notify('Pushover notifications', 'Enabled');
            }

            this._previousEnablementStatus = isEnabled;
        }

        if (!isEnabled)
            return;

        let msgs = null;
        try {
            msgs = this._api.poll();
        } catch (e) {
            this.log('Error occured while polling the Pushover API');
            this.log(String(e));
            return;
        }

        if (msgs != null) {
            // show notifications for each
            msgs.forEach(msg => {
                this.notify(msg.title, msg.message, msg.icon);
            });
        } else {
            this.log('Poll failed, login failed?');
        }
    }

    // Wait until time elapsed before polling Pushover API again, do this async.
    _schedulePoll() {
        this._sourceLoopID = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_TIMEOUT, () => {
            // reinvoke itself once the current poll has settled
            this._poll().catch(e => {
                this.log('Error occured in Timer');
                this.log(String(e));
            }).finally(() => {
                this._schedulePoll();
            });

            return GLib.SOURCE_REMOVE;
        });
    }

    enable() {
        // Retrieve settings from schema
        this._settings = this.getSettings();

        this._api = new PushoverAPI(this._settings);

        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this.log('Started');

        // Start
        this._schedulePoll();
    }

    disable() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }

        this._api?.disable();
        this._api = null;

        // Remove timer loop altogether
        if (this._sourceLoopID) {
            GLib.Source.remove(this._sourceLoopID);
            this._sourceLoopID = null;
        }

        this._source = null;

        this.log('Stopped');
    }
}