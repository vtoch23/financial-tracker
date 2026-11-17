#!/usr/bin/env bash
set -euo pipefail
repo_root="$(git rev-parse --show-toplevel)"
chmod +x "$repo_root/.githooks/pre-commit"
git config core.hooksPath .githooks
printf 'Git hooks installed from %s\n' "$repo_root/.githooks"
