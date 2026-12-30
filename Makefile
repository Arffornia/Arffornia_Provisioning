# Thin wrappers over npm scripts. `make check` is what CI runs (offline-safe).
.PHONY: install check lint typecheck test build indexes locks progression-check docker clean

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

DOCS ?= ../docs
WEBSITE ?= ../Arffornia_Website
# Name the goals, quests, contracts, kits and crates a mod change breaks (CI job `progression`). Needs up-to-date checkouts of docs and the website.
progression-check:
	DOCS=$(DOCS) python3 -B -m unittest discover -s scripts -p 'test_*.py'
	python3 -B scripts/pack_references.py --docs $(DOCS) --website $(WEBSITE)

docker:
	docker build -t config-updater:dev .

clean:
	rm -rf dist
