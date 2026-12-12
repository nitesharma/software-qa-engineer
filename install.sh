#!/usr/bin/env bash
# Installs the /qa skill: links this repo into ~/.claude/skills/qa and installs the CLI's dependencies.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
skills="${HOME}/.claude/skills"
target="${skills}/qa"

mkdir -p "$skills"
if [ -L "$target" ]; then
  ln -sfn "$repo" "$target"
elif [ -e "$target" ]; then
  echo "Refusing to install: $target already exists and is not a symlink. Move it away and run this again." >&2
  exit 1
else
  ln -s "$repo" "$target"
fi
echo "Linked $target -> $repo"

(cd "$repo/scripts" && npm install --no-fund --no-audit)
(cd "$repo/scripts" && npx playwright install chromium)

cat <<'USAGE'

/qa is installed. In Claude Code, inside the project you want to test:
  /qa                 full run (asks before changing any data)
  /qa auth            login, sign-up, reset, access by role
  /qa a11y            accessibility and contrast
  /qa security        headers, cookies, CORS, access matrix, Supabase RLS
  /qa personas        propose personas and scenarios for review
  /qa scenarios       run the approved scenarios
USAGE
