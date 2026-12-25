.DEFAULT_GOAL := build
.PHONY: check schemas build package install clean

# Keep cleanup available even with broken metadata.
ifneq ($(strip $(MAKECMDGOALS)),clean)
override UUID := $(shell python3 -c 'import json, re, sys; \
	uuid = json.load(sys.stdin)["uuid"]; \
	print(uuid if re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.@-]*", uuid) else "")' < metadata.json)
ifeq ($(UUID),)
$(error Missing or unsafe uuid in metadata.json)
endif
endif

INSTALL_ROOT ?= $(if $(XDG_DATA_HOME),$(XDG_DATA_HOME),$(HOME)/.local/share)/gnome-shell/extensions
export INSTALL_ROOT

SCHEMA := schemas/org.gnome.shell.extensions.pushover.gschema.xml
# Only ship the bundled icon; the extension caches downloaded icons alongside it.
FILES := metadata.json extension.js prefs.js stylesheet.css LICENSE \
	lib/api.js lib/iconAppearance.js lib/poller.js lib/sessionStore.js lib/signIn.js \
	preferences/generalPage.js preferences/aboutPage.js \
	img/logo-bar.png img/logo-bar-dark.png \
	img/logo-bar-symbolic.svg img/logo-bar-dark-symbolic.svg \
	icons/pushover.png $(SCHEMA)
PAYLOAD := $(FILES) schemas/gschemas.compiled
PAYLOAD_DIRS := $(patsubst %/,%,$(sort $(dir $(PAYLOAD))))

check:
	glib-compile-schemas --strict --dry-run --schema-file=$(SCHEMA)

schemas: check
	@test ! -L build || { echo "Refusing symlinked build directory" >&2; exit 1; }
	rm -rf build/payload
	mkdir -p build/payload/schemas
	glib-compile-schemas --strict --schema-file=$(SCHEMA) --targetdir=build/payload/schemas
	test -s build/payload/schemas/gschemas.compiled

build: schemas
	cp --parents $(FILES) build/payload/

package: build
	rm -f "build/$(UUID).shell-extension.zip"
	cd build/payload && zip -q "../$(UUID).shell-extension.zip" $(PAYLOAD)

install: build
	@test -n "$$INSTALL_ROOT" || { echo "INSTALL_ROOT must not be empty" >&2; exit 1; }
	# Check the UUID directory and all managed paths before copying any files.
	# Replace files so hard-linked backups and cached icons keep their contents.
	@dest="$$INSTALL_ROOT/$(UUID)"; \
	for suffix in '' $(addprefix /,$(PAYLOAD_DIRS) $(PAYLOAD)); do \
		if test -L "$$dest$$suffix"; then \
			echo "Refusing to install through symlink: $$dest$$suffix" >&2; exit 1; \
		fi; \
	done; \
	mkdir -p -- "$$dest" && cp -R --remove-destination -- build/payload/. "$$dest/"

clean:
	rm -rf build
