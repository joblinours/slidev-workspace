#!/bin/bash
# Fonctions partagées par entrypoint.sh et cron-pull.sh

# Aligne le clone sur la branche distante.
# Le clone est en lecture seule : pnpm y modifie package.json / pnpm-lock.yaml,
# un simple `git pull` refuserait alors de fusionner. On écrase donc les
# changements locaux sur les fichiers suivis (node_modules et les builds,
# non suivis, sont conservés).
sync_repo() {
  local repo="$1"
  local branch
  branch=$(git -C "${repo}" rev-parse --abbrev-ref HEAD)
  git -C "${repo}" fetch --quiet origin "${branch}" || return 1
  git -C "${repo}" reset --hard --quiet "origin/${branch}"
}

# Installe les dépendances d'un deck (sa propre version de Slidev).
install_deck_deps() {
  local dir="$1"
  [ -f "${dir}/package.json" ] || return 0
  echo "  pnpm install in ${dir}"
  CI=true pnpm install --dir "${dir}" --no-frozen-lockfile 2>&1 | tail -3
  echo "  installing playwright-chromium in ${dir}"
  # Pinned to match the Playwright version in the base Docker image (mcr.microsoft.com/playwright:v1.50.0-noble)
  # so that PLAYWRIGHT_BROWSERS_PATH=/ms-playwright resolves without downloading a new browser
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 pnpm add --dir "${dir}" playwright-chromium@1.50.0 2>&1 | tail -2 || true
}
