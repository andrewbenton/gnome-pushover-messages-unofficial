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

import GObject from 'gi://GObject';
import Soup from 'gi://Soup?version=3.0';

const operations = new Set(['Login', 'Device registration', 'Message retrieval', 'Highest message update']);

export const PushoverAPI = GObject.registerClass(
    class PushoverAPI extends GObject.Object {
        _init(settings) {
            super._init();

            this.settings = settings;

            this.poSecret = null;
            this.poUserKey = null;

            this.lastDeletedID = null;
            this.lastID = null;
            this.pendingMessageIDs = new Set();

            this.lg('Loaded Soup version: ' + Soup.MAJOR_VERSION + '.' + Soup.MINOR_VERSION);
        }

        disable() {
            this.settings = null;
        }

        lg(s) {
            if (this.settings?.get_boolean('debug'))
                console.log('===gnome-pushover-messages-unofficial===>' + s);
        }

        // Login to Pushover with your credentials. Keep secret and user key for retrieving messages.
        login(email = null, password = null) {
            if (email == null || password == null) {
                email = this.settings.get_string('email');
                password = this.settings.get_string('password');
            }

            const requestData = {
                'email': email,
                'password': password,
            };

            const resp = this.httpRequest('https://api.pushover.net/1/users/login.json',
                'POST', requestData, null, 'Login');

            if (resp !== null && typeof resp === 'object' && 'secret' in resp) {
                this.poSecret = resp.secret;
                this.poUserKey = resp.id;
                this.lg('Login: succeeded');
                return true;
            }

            this.lg('Login: failed');
            return false;
        }

        createDeviceID(deviceName, forceRegistration = false) {
            const devParams = {
                'name': deviceName,
                'secret': this.poSecret,
                'os': 'O',
            };

            if (forceRegistration) {
                // ignores 'devicename already exists' error, 
                // overwrite and retrieve (new) deviceID
                devParams['force'] = 1;
            }

            const resp = this.httpRequest('https://api.pushover.net/1/devices.json',
                'POST', devParams, null, 'Device registration');

            if ((resp?.status === 1 || resp?.status === '1') &&
                typeof resp.id === 'string' && resp.id.length > 0) {
                this.lg('Device registration: succeeded');
                return resp.id;
            }

            this.lg('Device registration: failed');
            // A string error would be mistaken for a device ID by preferences.
            return typeof resp?.errors === 'object' ? resp.errors : null;
        }

        // Perform a synchronous HTTP request against the Pushover API.
        // formData must be a plain object (it is percent-encoded via
        // Soup.form_encode_hash); hdrs is an optional plain object of extra
        // request headers. Returns the parsed JSON body, or null if the response
        // could not be read/parsed.
        httpRequest(url, type = 'GET', formData = null, hdrs = null, operation = null) {
            // Only fixed labels and valid HTTP codes may reach diagnostics.
            const label = operations.has(operation) ? operation : 'Request';
            let body, status;
            try {
                const session = new Soup.Session();
                let message;
                if (type === 'POST' && formData != null) {
                    const encoded = Soup.form_encode_hash(formData);
                    message = Soup.Message.new_from_encoded_form(type, url, encoded);
                } else {
                    message = Soup.Message.new(type, url);
                }

                if (hdrs != null) {
                    for (const [key, value] of Object.entries(hdrs))
                        message.request_headers.append(key, value);
                }

                const bytes = session.send_and_read(message, null);
                status = message.status_code;
                body = bytes != null ? new TextDecoder().decode(bytes.get_data()) : '';
            } catch {
                this.lg(label + ': transport failure');
                return null;
            }

            const code = Number.isInteger(status) && status >= 100 && status <= 599 ? ` ${status}` : '';
            this.lg(label + (status === Soup.Status.OK ? ': HTTP' : ': HTTP failure') + code);

            // Non-OK JSON can still carry a device name conflict for preferences.
            try {
                return JSON.parse(body);
            } catch {
                this.lg(label + ': invalid response');
                return null;
            }
        }

        poll() {
            if (!this.login())
                return null;

            const result = [];

            let msgs = null;
            const deviceID = this.settings.get_string('deviceid');
            const resp = this.httpRequest('https://api.pushover.net/1/messages.json?secret=' +
                this.poSecret + '&device_id=' + deviceID, 'GET', null, null, 'Message retrieval');

            if (resp != null) {
                msgs = resp.messages;
            }

            if (msgs != null) {
                // An aborted batch delivers nothing, so validate every ID before tracking any.
                if (!Array.isArray(msgs) || msgs.some(msg =>
                    typeof msg?.id_str !== 'string' || msg.id_str.length === 0)) {
                    this.lg('Message retrieval: invalid response');
                    return null;
                }

                msgs.forEach((msg) => {
                    // bugfix: use msg.id_str iso. msg.id to avoid dealing with 64-bit integers
                    // Many thanks a lot to @jcs and the Pushover team for the PR and fix.
                    const msgID = msg.id_str;

                    // A failed update can replay the whole batch, including earlier IDs.
                    if (this.lastDeletedID !== msgID && !this.pendingMessageIDs.has(msgID)) {
                        this.lg('Message retrieval: received');

                        result.push(msg);
                        this.pendingMessageIDs.add(msgID);
                        this.lastID = msgID;
                    } else {
                        this.lg('Message retrieval: duplicate');
                    }
                });

                if (msgs.length > 0 && this.lastID !== '' && this.lastID !== this.lastDeletedID) {
                    // Delete messages until last processed latest ID
                    const deleteParams = {
                        'message': this.lastID,
                        'secret': this.poSecret,
                    };

                    const update = this.httpRequest('https://api.pushover.net/1/devices/' + deviceID +
                        '/update_highest_message.json', 'POST', deleteParams, null, 'Highest message update');

                    // Retry unconfirmed updates without delivering the notification again.
                    if (update?.status === 1 || update?.status === '1') {
                        this.lastDeletedID = this.lastID;
                        this.pendingMessageIDs.clear();
                    }
                }
            }

            return result;
        }
    });
