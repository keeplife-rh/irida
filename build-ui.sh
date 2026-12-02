#!/usr/bin/env bash
# Builds the landing page (ui/, Next static export) into web/, next to web/docs.
set -euo pipefail
cd "$(dirname "$0")"
(cd ui && npx next build >/dev/null)
rm -rf web/_next web/index.html web/index.txt web/404.html web/404 web/_not-found web/_not-found.txt
rsync -a ui/out/ web/
ls web
