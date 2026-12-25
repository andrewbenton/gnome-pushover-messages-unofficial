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

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import GeneralPage from './preferences/generalPage.js';
import AboutPage from './preferences/aboutPage.js';
import {IconAppearance} from './lib/iconAppearance.js';

export default class PushoverPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const appearance = new IconAppearance(settings, this.path);
        const generalPage = new GeneralPage(settings, appearance);
        const aboutPage = new AboutPage(this, appearance);

        const prefsWidth = 700;
        const prefsHeight = 700;

        window.set_default_size(prefsWidth, prefsHeight);
        window.set_search_enabled(true);

        window.add(generalPage);
        window.add(aboutPage);

        window.connect('close-request', () => {
            generalPage.close();
            appearance.destroy();
            return false;
        });
        window.connect('destroy', () => appearance.destroy());
    }
}
