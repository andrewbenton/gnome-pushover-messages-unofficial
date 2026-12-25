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
import GObject from 'gi://GObject';
import Soup from 'gi://Soup?version=3.0';

export const PushoverAPI = GObject.registerClass(
    class PushoverAPI extends GObject.Object {
        _init(settings) {
            super._init();

            this.settings = settings;

            this.poSecret = null;
            this.poUserKey = null;

            this.lastDeletedID = null;
            this.lastID = null;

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

            const resp = this.httpRequest('https://api.pushover.net/1/users/login.json', 'POST', requestData);

            if (typeof resp === 'object') {
                try {
                    if ('secret' in resp) {
                        this.poSecret = resp.secret;
                        this.poUserKey = resp.id;

                        return true;
                    }
                } catch (e) {
                    return false;
                }
            }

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

            const resp = this.httpRequest('https://api.pushover.net/1/devices.json', 'POST', devParams);

            if (resp != null) {
                if (resp.status == 1) {
                    this.lg('Yes, successfully created ' + deviceName + ' with device ID: ' + resp.id);
                    return resp.id;
                } else {
                    this.lg('Error occured: ' + resp.errors);
                    return resp.errors;
                }
            }

            return null;
        }

        // Perform a synchronous HTTP request against the Pushover API.
        // formData must be a plain object (it is percent-encoded via
        // Soup.form_encode_hash); hdrs is an optional plain object of extra
        // request headers. Returns the parsed JSON body, or null if the response
        // could not be read/parsed.
        httpRequest(url, type = 'GET', formData = null, hdrs = null) {
            const session = new Soup.Session();

            let message;
            if (type === 'POST' && formData != null) {
                // form_encode_hash percent-encodes the plain object, which the
                // old hand-rolled Map-to-string joiner did not do
                const encoded = Soup.form_encode_hash(formData);
                message = Soup.Message.new_from_encoded_form(type, url, encoded);
            } else {
                message = Soup.Message.new(type, url);
            }

            this.lg('sending request');
            if (hdrs != null) {
                for (const [key, value] of Object.entries(hdrs))
                    message.request_headers.append(key, value);
            }

            // send_and_read is synchronous (blocking), preserving the previous
            // blocking-request behavior
            const bytes = session.send_and_read(message, null);
            const body = bytes != null ? new TextDecoder().decode(bytes.get_data()) : null;

            if (message.status_code !== Soup.Status.OK) {
                this.lg('Request failed');
                this.lg(String(message.status_code));
                this.lg(body);
            }

            try {
                return JSON.parse(body);
            } catch (error) {
                this.lg('Request failed');
                this.lg(String(error));
                return null;
            }
        }

        poll() {
            if (!this.login()) {
                this.lg('Login did not succesfully complete');
                return null;
            }

            const result = [];

            let msgs = null;
            const deviceID = this.settings.get_string('deviceid');
            const resp = this.httpRequest('https://api.pushover.net/1/messages.json?secret=' +
                this.poSecret + '&device_id=' + deviceID);

            if (resp != null) {
                msgs = resp.messages;
            }

            if (msgs != null) {
                this.lg(msgs.length + ' Pushover Messages received');

                msgs.forEach((msg) => {
                    // bugfix: use msg.id_str iso. msg.id to avoid dealing with 64-bit integers
                    // Many thanks a lot to @jcs and the Pushover team for the PR and fix.
                    const msgID = msg.id_str;

                    if (this.lastID !== msgID) {
                        this.lg('Message: ' + msg.title + ': ' + msg.message);
                        this.lg('Message ID: ' + msg.id_str);

                        result.push(msg);

                        this.lastID = msgID;
                    } else {
                        this.lg('Duplicate message with ID:' + msgID);
                        this.lg('priority:' + msg.priority);
                        this.lg('acked:' + msg.acked);
                        this.lg('receipt:' + msg.receipt);
                    }
                });

                if (msgs.length > 0 && this.lastID !== '' && this.lastID !== this.lastDeletedID) {
                    // Delete messages until last processed latest ID
                    const deleteParams = {
                        'message': this.lastID,
                        'secret': this.poSecret,
                    };

                    this.lg('Delete Message ID: ' + this.lastID);
                    this.httpRequest('https://api.pushover.net/1/devices/' + deviceID +
                        '/update_highest_message.json', 'POST', deleteParams);

                    this.lastDeletedID = this.lastID;
                }
            }

            return result;
        }
    });