#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
remote="$(git remote get-url origin)"
pnpm build
cd dist
cleanup() { rm -rf .git; }
trap cleanup EXIT
rm -rf .git
git init -q -b gh-pages
git add -A
git commit -q -m "publish: static build $(date -u +%Y-%m-%dT%H:%M:%SZ)"
git remote add origin "$remote"
git push -f origin gh-pages
echo "Published. GitHub Pages will refresh shortly:"
echo "  https://subhranshu28-tech.github.io/spice-route-os/"
