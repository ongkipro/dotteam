#!/bin/sh
# `pnpm test`: without arguments it runs the CLI suite, then the apps/web
# suites. Any argument is a Vitest filter for apps/web, so the CLI suite is
# skipped; run that one with `pnpm --dir packages/cli test`.
set -e
cd "$(dirname "$0")/.."
if [ "$#" -eq 0 ]; then
  pnpm --dir packages/cli run test
fi
exec pnpm --dir apps/web exec vitest run "$@"
