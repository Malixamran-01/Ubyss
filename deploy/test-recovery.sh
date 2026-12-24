#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p e2e/.auth
node --import tsx --input-type=module -e "import {migrations} from './packages/db/src/migrations.ts';import {writeFileSync} from 'node:fs';writeFileSync('e2e/.auth/95-schema.sql',migrations.map(m=>m.sql).join('\n'))"
drill() { docker compose -p "ubyss-drill-$$" -f compose.recovery-test.yaml "$@"; }
trap 'drill down -v' EXIT
drill up --build --abort-on-container-exit --exit-code-from drill
