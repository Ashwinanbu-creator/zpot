#!/bin/bash
# Publish landing/ (as committed on the current branch) to the gh-pages branch that GitHub Pages serves.
# Usage, from the project root after committing your landing changes:  bash landing/publish-pages.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git fetch -q origin gh-pages 2>/dev/null || true
tree=$(git rev-parse HEAD:landing)
if git rev-parse -q --verify origin/gh-pages >/dev/null; then
  [ "$(git rev-parse origin/gh-pages^{tree})" = "$tree" ] && { echo "gh-pages is already up to date."; exit 0; }
  commit=$(git commit-tree "$tree" -p origin/gh-pages -m "Publish landing page from $(git rev-parse --short HEAD)")
else
  commit=$(git commit-tree "$tree" -m "Publish landing page from $(git rev-parse --short HEAD)")
fi
git push origin "$commit:refs/heads/gh-pages"
echo "Published. GitHub Pages updates in about a minute."
