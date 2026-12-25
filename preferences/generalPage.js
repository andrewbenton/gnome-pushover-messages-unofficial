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

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import GObject from 'gi://GObject';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {PushoverAPI} from '../lib/api.js';

const GeneralPage = GObject.registerClass(
    class PushoverMessages_GeneralPage extends Adw.PreferencesPage {
        _init(settings, wnd, appearance) {
            super._init({
                title: _('Settings'),
                icon_name: 'preferences-system-symbolic',
                name: 'GeneralPage',
            });

            this._settings = settings;

            const _pushoverAPI = new PushoverAPI(this._settings);

            // Pushover account settings
            const pushoverGroup = new Adw.PreferencesGroup({
                title: _('Pushover account'),
            });

            // Pushover email        
            const emailEntry = new Gtk.Entry({
                max_length: 500,
                width_chars: 50,
                vexpand: false,
                valign: Gtk.Align.CENTER,
                buffer: new Gtk.EntryBuffer(),
            });
            const emailRow = new Adw.ActionRow({
                title: _('E-mail address'),
                activatable_widget: emailEntry,
            });
            const poEmail = this._settings.get_string('email');
            if (poEmail !== '') {
                emailEntry.set_text(poEmail);
            } else {
                emailEntry.set_text('');
            }
            emailRow.add_suffix(emailEntry);
            pushoverGroup.add(emailRow);

            // Pushover Password        
            const passwordEntry = new Gtk.Entry({
                max_length: 500,
                width_chars: 50,
                vexpand: false,
                valign: Gtk.Align.CENTER,
                visibility: false,
                buffer: new Gtk.EntryBuffer(),
            });
            const passwordRow = new Adw.ActionRow({
                title: _('Password'),
                activatable_widget: passwordEntry,
            });
            const poPassword = this._settings.get_string('password');
            if (poPassword !== '') {
                passwordEntry.set_text(poPassword);
            } else {
                passwordEntry.set_text('');
            }
            passwordRow.add_suffix(passwordEntry);
            pushoverGroup.add(passwordRow);

            // Pushover device        
            const deviceEntry = new Gtk.Entry({
                max_length: 500,
                width_chars: 50,
                vexpand: false,
                valign: Gtk.Align.CENTER,
                buffer: new Gtk.EntryBuffer(),
            });
            const deviceRow = new Adw.ActionRow({
                title: _('Device name'),
                activatable_widget: emailEntry,
            });
            const poDeviceName = this._settings.get_string('devicename');
            if (poDeviceName !== '') {
                deviceEntry.set_text(poDeviceName);
            } else {
                deviceEntry.set_text('');
            }
            deviceRow.add_suffix(deviceEntry);
            pushoverGroup.add(deviceRow);

            // Test button        
            const testRow = new Adw.ActionRow({
                title: _(''),
                margin_top: 2,
                margin_bottom: 2,
            });

            // Login button
            const loginButton = new Gtk.Button({
                child: new Adw.ButtonContent({
                    icon_name: 'avatar-default-symbolic',
                    label: _('Login'),
                }),
            });

            // Link to register on Pushover
            const registerLink = new Gtk.Label({
                label: _('%s').format("<a href='https://pushover.net/'>I don't have an account yet</a>"),
                use_markup: true,
                hexpand: false,
                vexpand: false,
            });

            testRow.add_suffix(registerLink);
            testRow.add_suffix(loginButton);
            pushoverGroup.add(testRow);

            this.add(pushoverGroup);

            // bind signals
            loginButton.connect('clicked', () => {
                const connectResult = this.testConnectivity(_pushoverAPI, wnd, deviceEntry, emailEntry,
                    passwordEntry, connectedSwitch);
                connectedSwitch.set_active(connectResult);
            });

            const isConnected = _pushoverAPI.settings.get_boolean('connected');

            // Service
            const serviceGroup = new Adw.PreferencesGroup({
                title: _('Service'),
                visible: true, // isConnected
            });

            const connectedSwitch = new Gtk.Switch({
                valign: Gtk.Align.CENTER,
                active: isConnected,
            });
            const connectedRow = new Adw.ActionRow({
                title: _('Enabled'),
                subtitle: _('Pushover notifications'),
                activatable_widget: connectedSwitch,
            });
            connectedRow.add_suffix(connectedSwitch);
            connectedSwitch.connect('notify::active', widget => {
                if (widget.get_active()) {
                    const test = this.testConnectivity(_pushoverAPI, wnd, deviceEntry, emailEntry,
                        passwordEntry, connectedSwitch);
                    widget.set_active(test);

                    // TODO: enable Extension also - not sure how to do this yet
                } else {
                    // TODO: disable Extension also - not sure how to do this yet
                }
                _pushoverAPI.settings.set_boolean('connected', widget.get_active());
            });

            serviceGroup.add(connectedRow);

            const behaviorGroup = new Adw.PreferencesGroup({
                title: _('Behavior'),
                visible: true,
            });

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

            const isDebug = _pushoverAPI.settings.get_boolean('debug');
            const debugSwitch = new Gtk.Switch({
                valign: Gtk.Align.CENTER,
                active: isDebug,
            });
            const debugRow = new Adw.ActionRow({
                title: _('Debug mode'),
                subtitle: _('Show frequent details in system log'),
                activatable_widget: debugSwitch,
            });
            debugRow.add_suffix(debugSwitch);
            debugSwitch.connect('notify::active', widget => {
                _pushoverAPI.settings.set_boolean('debug', widget.get_active());
            });

            behaviorGroup.add(appearanceRow);
            behaviorGroup.add(debugRow);

            this.add(serviceGroup);
            this.add(behaviorGroup);
        }

        testConnectivity(poAPI, wnd, deviceEntry, emailEntry, passwordEntry, connectedSwitch,
            forceRegistration = false) {
            let isConnected = false;

            const newDeviceName = deviceEntry.get_buffer().text;
            const newEmail = emailEntry.get_buffer().text;
            const newPassword = passwordEntry.get_buffer().text;

            const currentDeviceID = poAPI.settings.get_string('deviceid');
            const currentDeviceName = poAPI.settings.get_string('devicename');
            const isDebug = poAPI.settings.get_boolean('debug');

            // do some validations first
            if (newEmail === '' || newPassword === '' || newDeviceName === '') {
                if (isDebug) {
                    console.log('Incomplete login attempt');
                }

                const toaster = new Adw.Toast({
                    title: _('Please specify your Pushover Account and Device Name first'),
                });
                wnd.add_toast(toaster);

                return false;
            }

            // now attempt logon
            if (poAPI.login(newEmail, newPassword)) {
                if (isDebug) {
                    console.log('Success!');
                }

                poAPI.settings.set_string('email', newEmail);
                poAPI.settings.set_string('password', newPassword);

                let deviceID = null;
                let createNewDevice = false;

                // check if we need to re-register device (perhaps saved DeviceID is still relevant)            
                if (currentDeviceName === newDeviceName) {
                    deviceID = currentDeviceID;
                } else {
                    createNewDevice = true;

                    // Device name is not matching, so let's create a new one
                    // now attempt device creation
                    deviceID = poAPI.createDeviceID(newDeviceName, forceRegistration);
                }

                if (typeof deviceID === 'string') {
                    // well done, save deviceid and devicename

                    if (createNewDevice) {
                        const _toast2 = new Adw.Toast({
                            title: _("Device '" + newDeviceName + "' has been added to your account."),
                        });
                        wnd.add_toast(_toast2);
                    }

                    const _toast = new Adw.Toast({
                        title: _("Yay! Connected to Pushover. You're all set."),
                    });
                    wnd.add_toast(_toast);

                    poAPI.settings.set_string('deviceid', deviceID);
                    poAPI.settings.set_string('devicename', newDeviceName);

                    isConnected = true;
                    poAPI.settings.set_boolean('connected', isConnected);
                    connectedSwitch.set_active(true);
                } else {
                    const name = deviceID?.name;
                    const detail = Array.isArray(name) && name.every(item => typeof item === 'string')
                        ? name.join(', ') : name;
                    if (typeof detail !== 'string' || !detail.trim()) {
                        wnd.add_toast(new Adw.Toast({title: _('Failed to register device.')}));
                        return false;
                    }

                    const _toast = new Adw.Toast({
                        title: _("Failed to add Device Name '" + newDeviceName + "':\n" + detail),
                    });
                    wnd.add_toast(_toast);

                    if (detail.includes('already been taken')) {
                        // device seems to already exist, ask user if he wants to overwrite.                    

                        const dialog = new Gtk.MessageDialog({
                            title: 'Device with name "' + newDeviceName + '" already exists',
                            text: 'Do you want to re-register and take over this device?',
                            buttons: [Gtk.ButtonsType.NONE],
                            transient_for: wnd,
                        });
                        dialog.add_button('Cancel', Gtk.ResponseType.CANCEL);
                        dialog.add_button('OK', Gtk.ResponseType.OK);

                        dialog.connect('response', (dlg, resp) => {
                            dlg.hide();

                            if (resp === Gtk.ResponseType.OK) {
                                // user is OK to overwrite, rerun.
                                return this.testConnectivity(poAPI, wnd, deviceEntry, emailEntry,
                                    passwordEntry, connectedSwitch, true);
                            }
                        });

                        dialog.show();
                    }
                }
            } else {
                const _toast = new Adw.Toast({
                    title: _('Failed, wrong e-mail and/or password?'),
                });
                wnd.add_toast(_toast);
            }

            return isConnected;
        }
    });

export default GeneralPage;
