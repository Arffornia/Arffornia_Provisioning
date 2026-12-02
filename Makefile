# Thin wrappers over npm scripts. `make check` is what CI runs (offline-safe).
.PHONY: install check lint typecheck test build indexes locks docker clean

install:
	npm ci

check: lint test build

# No linter is configured yet; the TypeScript compiler is the lint gate.
lint: typecheck

typecheck:
	npm run typecheck

test:
	npm test

build:
	npm run build

# Assemble config/{server,launcher}/storage from shared + overlay and regenerate config/*/index.json (CI does the indexes on main; run it locally before a content PR).
indexes:
	npm run indexes

# Regenerate config/{launcher,server}/modList.lock.json (CI does this on main; only new mods hit the APIs).
locks:
	npm run locks

docker:
	docker build -t config-updater:dev .

clean:
	rm -rf dist
