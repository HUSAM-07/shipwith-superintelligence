#!/usr/bin/env bash
# Runs .github/workflows/ci.yml's jobs on this machine, one after another, for when Actions can't
# (no minutes left) or before merging without waiting for it. Each job's output goes to its own log;
# a failing job prints its tail, and the rest still run, as in CI.
#
# When every job passes on a clean checkout, it stamps the commit (node_modules/.cache/ci-local/<sha>),
# and scripts/release.sh deploys that commit without running them again.
#
# .github/workflows/ci.yml runs this same script, so the two can't drift.
#
# Usage: scripts/ci-local.sh                 # every job
#        scripts/ci-local.sh server web      # only these
#        scripts/ci-local.sh --skip e2e      # all but these (comma-separated)
# Jobs: typecheck core server web web-build cli desktop migrations e2e
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

ALL=(typecheck core server web web-build cli desktop migrations e2e)
# Fall back to the pinned pnpm when it isn't installed globally.
if command -v pnpm >/dev/null; then PNPM=(pnpm); else PNPM=(npx -y pnpm@10.28.0); fi

job_typecheck() { "${PNPM[@]}" typecheck; }
job_core() { "${PNPM[@]}" --filter @shipwith/core test; }
job_server() { "${PNPM[@]}" --filter @shipwith/server test; }
job_web() {
  # The component tests run in Chromium; this is a no-op once it's installed. A fresh Linux CI
  # runner also needs its system libraries.
  local deps=()
  [ -n "${CI:-}" ] && deps=(--with-deps)
  (cd apps/web && "${PNPM[@]}" exec playwright install ${deps[@]+"${deps[@]}"} chromium) && "${PNPM[@]}" --filter @shipwith/web test
}
job_web_build() { "${PNPM[@]}" --filter @shipwith/web build; }
job_cli() {
  # Pack the CLI and run it from the tarball, as a user's `npm install` would.
  local tmp
  tmp="$(mktemp -d)"
  (cd apps/cli && "${PNPM[@]}" pack --pack-destination "$tmp") &&
    (cd "$tmp" && npm init -y >/dev/null && npm install --no-audit --no-fund "$tmp"/shipwith-*.tgz && npx shipwith --version && npx shipwith --help >/dev/null)
}
job_desktop() {
  "${PNPM[@]}" --filter @shipwith/desktop test && "${PNPM[@]}" --filter shipwith build && "${PNPM[@]}" --filter @shipwith/desktop build
}
job_migrations() {
  node --test scripts/check-migrations.test.mjs || return 1
  # Migrations this branch adds (committed or not): warn about one the deploy would refuse.
  local base added
  base="$(git merge-base HEAD origin/main 2>/dev/null || echo HEAD)"
  added="$( { git diff --name-only --diff-filter=A "$base" -- 'apps/server/migrations/*.sql'; git ls-files --others --exclude-standard -- 'apps/server/migrations/*.sql'; } | xargs -n1 basename 2>/dev/null | sort -u)"
  if [ -z "$added" ]; then echo "No new migrations."; return 0; fi
  # shellcheck disable=SC2086 # one file name per word
  if ! node scripts/check-migrations.mjs $added; then
    echo "WARNING: a new migration changes existing data. release.sh stops at it: apply it by hand first (cd apps/server && npx wrangler d1 migrations apply DB --remote --env=\"\")."
  fi
}
job_e2e() {
  # The coding, subscription and pipeline-v2 suites run the CLI's runner.
  "${PNPM[@]}" --filter shipwith build && E2E_SUITES=providers,coding,subscription,social,pipeline-v2 node scripts/e2e-ci.mjs
}

usage() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
known() { local j; for j in "${ALL[@]}"; do [ "$j" = "$1" ] && return 0; done; echo "Unknown job: $1" >&2; usage; }

jobs=()
skip=","
while [ $# -gt 0 ]; do
  case "$1" in
    --skip) [ $# -ge 2 ] || usage; skip=",$2,"; shift 2 ;;
    -h|--help) usage ;;
    *) known "$1"; jobs+=("$1"); shift ;;
  esac
done
[ ${#jobs[@]} -gt 0 ] || jobs=("${ALL[@]}")
selected=()
for j in "${jobs[@]}"; do
  case "$skip" in *",$j,"*) ;; *) selected+=("$j") ;; esac
done
for j in ${skip//,/ }; do known "$j"; done

LOGS="$(mktemp -d "${TMPDIR:-/tmp}/ci-local.XXXXXX")"
SHA="$(git rev-parse HEAD)"
echo "ci-local on ${SHA:0:7}: ${selected[*]} (logs in $LOGS)"

failed=()
for j in "${selected[@]}"; do
  start=$SECONDS
  printf '  %-11s ' "$j"
  if "job_${j//-/_}" >"$LOGS/$j.log" 2>&1; then
    echo "ok    $((SECONDS - start))s"
  else
    echo "FAIL  $((SECONDS - start))s"
    # The whole log in CI (it's gone with the runner); the tail on a laptop, where it's kept.
    if [ -n "${CI:-}" ]; then sed 's/^/      | /' "$LOGS/$j.log"; else tail -30 "$LOGS/$j.log" | sed 's/^/      | /'; fi
    failed+=("$j")
  fi
done

if [ ${#failed[@]} -gt 0 ]; then
  echo "Failed: ${failed[*]}. Full logs: $LOGS"
  exit 1
fi

# A stamp only means something for a full run of a committed tree: no tracked changes and no new
# files where the build or the tests would pick them up.
dirty="$(git status --porcelain --untracked-files=no; git ls-files --others --exclude-standard -- apps packages scripts .github)"
if [ ${#selected[@]} -eq ${#ALL[@]} ] && [ -z "$dirty" ]; then
  mkdir -p node_modules/.cache/ci-local && touch "node_modules/.cache/ci-local/$SHA"
  echo "All passed. Stamped ${SHA:0:7} for release.sh."
else
  echo "All passed (not stamped: $([ -n "$dirty" ] && echo "uncommitted changes" || echo "not every job ran"))."
fi
