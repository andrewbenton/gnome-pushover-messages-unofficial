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
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import GObject from 'gi://GObject';

import * as Config from 'resource:///org/gnome/Shell/Extensions/js/misc/config.js';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const AboutPage = GObject.registerClass(
    class PushoverMessages_AboutPage extends Adw.PreferencesPage {
        _init(extension, appearance) {
            super._init({
                title: _('About'),
                icon_name: 'help-about-symbolic',
                name: 'AboutPage',
                margin_start: 10,
                margin_end: 10,
            });

            // Extension logo and description
            const aboutGroup = new Adw.PreferencesGroup();
            const aboutBox = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                hexpand: false,
                vexpand: false,
            });
            const logoImage = new Gtk.Image({
                margin_bottom: 5,
                pixel_size: 100,
            });
            // Preserve the artwork's colors despite the -symbolic.svg filenames.
            appearance.onLogoChanged = () => {
                logoImage.set_from_paintable(Gdk.Texture.new_from_filename(appearance.getLogo()));
            };
            appearance.onLogoChanged();

            const extensionLabel = new Gtk.Label({
                label: '<span size="larger"><b>GNOME Pushover Messages</b></span>\n                    (unofficial client)',
                use_markup: true,
                margin_bottom: 15,
                vexpand: true,
                valign: Gtk.Align.FILL,
            });
            const aboutDescription = new Gtk.Label({
                label: _('Shows Pushover Notifications within GNOME Shell.'),
                margin_bottom: 3,
                hexpand: false,
                vexpand: false,
            });

            aboutBox.append(logoImage);
            aboutBox.append(extensionLabel);
            aboutBox.append(aboutDescription);
            aboutGroup.add(aboutBox);
            this.add(aboutGroup);

            // Info group
            const infoGroup = new Adw.PreferencesGroup();
            const releaseVersion = (extension.metadata.version) ? extension.metadata.version : _('unknown');
            const windowingLabel = (extension.metadata.isWayland) ? 'Wayland' : 'X11';

            // Extension version
            const extensionVersionRow = new Adw.ActionRow({
                title: _('Extension Version'),
            });
            extensionVersionRow.add_suffix(new Gtk.Label({
                label: releaseVersion + '',
            }));
            // shell version
            const gnomeVersionRow = new Adw.ActionRow({
                title: _('GNOME Version'),
            });
            gnomeVersionRow.add_suffix(new Gtk.Label({
                label: Config.PACKAGE_VERSION + '',
            }));
            // session type
            const sessionTypeRow = new Adw.ActionRow({
                title: _('Session Type'),
            });
            sessionTypeRow.add_suffix(new Gtk.Label({
                label: windowingLabel,
            }));

            infoGroup.add(extensionVersionRow);
            infoGroup.add(gnomeVersionRow);
            infoGroup.add(sessionTypeRow);
            this.add(infoGroup);

            // Provider
            const providerGroup = new Adw.PreferencesGroup();
            const providerBox = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                margin_top: 2,
                hexpand: false,
                vexpand: false,
            });

            const authorAbout = new Gtk.Label({
                label: _('Original author: %s').format('Christian Wittenberg\n'),
                use_markup: true,
                hexpand: false,
                vexpand: false,
            });
            const providerAbout = new Gtk.Label({
                label: _('Powered by %s').format('<a href="https://pushover.net/">Pushover</a>\n'),
                use_markup: true,
                hexpand: false,
                vexpand: false,
            });
            const codeAbout = new Gtk.Label({
                label: _('This is an unofficial Pushover Open Client.') + '\n' +
                    _('Pushover does not release or support this extension.') + '\n' +
                    '<a href="https://github.com/andrewbenton/gnome-pushover-messages-unofficial">' +
                    _('Source code for this fork on GitHub') + '</a>\n\n' +
                    _('Pushover is a trademark of Pushover LLC.'),
                use_markup: true,
                justify: Gtk.Justification.CENTER,
                hexpand: false,
                vexpand: false,
            });
            providerBox.append(authorAbout);
            providerBox.append(providerAbout);
            providerBox.append(codeAbout);
            providerGroup.add(providerBox);
            this.add(providerGroup);

            // License
            const gnuLicense = '<span size="small">' +
                _('This program comes with ABSOLUTELY NO WARRANTY.') + '\n' +
                _('See the') + ' <a href="https://www.gnu.org/licenses/quick-guide-gplv3.html">' +
                _('GNU General Public License, version 3 or later') + '</a> ' + _('for details.') +
                '</span>\n';
            const gplGroup = new Adw.PreferencesGroup();
            const gplLabel = new Gtk.Label({
                label: gnuLicense,
                use_markup: true,
                justify: Gtk.Justification.CENTER,
            });
            const gplLabelBox = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                valign: Gtk.Align.END,
                vexpand: true,
            });
            gplLabelBox.append(gplLabel);
            gplGroup.add(gplLabelBox);
            this.add(gplGroup);
        }
    });

export default AboutPage;
