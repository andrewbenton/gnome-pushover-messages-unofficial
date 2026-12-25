#!/bin/sh
# Run from the project root after make build.
set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -R build/payload/lib "$tmp/"
cat > "$tmp/check.js" <<'EOF'
import Gio from 'gi://Gio';
import {SignIn} from './lib/signIn.js';

const schema = {schema_id: 'org.gnome.shell.extensions.pushover'};
const settings = new Gio.Settings(schema);
const reader = new Gio.Settings(schema);
const states = [];
const controller = new SignIn(settings, null, null, state => states.push(state));
await controller.start('one@example.org', 'first', 'GNOME');
if (states.join() !== 'saveFailed' || reader.get_string('session-ref'))
    throw Error(`Unexpected sign-in states: ${states}`);
if (reader.get_boolean('connected') || reader.get_string('devicename') !== 'GNOME' ||
    ['email', 'password', 'deviceid'].some(key => reader.get_string(key) !== ''))
    throw Error('Read-only settings changed');
EOF
GSETTINGS_BACKEND=null GSETTINGS_SCHEMA_DIR="$PWD/build/payload/schemas" gjs -m "$tmp/check.js"
