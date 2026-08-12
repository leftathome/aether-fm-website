#!/bin/sh
# Verify every local asset referenced by the HTML actually exists.
#
# This is the cheapest real test a static site can have. There is no build step
# here, so nothing catches a renamed or deleted file: index.html keeps pointing
# at js/app.js, the browser 404s, and the player is silently dead. A human
# noticing is the only other detection mechanism.
#
# Only local references are checked. Absolute URLs (https://, //cdn...) and
# anchors are out of scope - reaching the network from CI would make this job
# fail for reasons that have nothing to do with the commit.
#
# Usage: scripts/check-asset-refs.sh [html-file ...]   (defaults to *.html)

set -eu

cd "$(dirname "$0")/.."

files="$*"
if [ -z "$files" ]; then
    files=$(find . -maxdepth 1 -name '*.html' | sort)
fi

missing=0
checked=0

for html in $files; do
    # Pull the value of every src="..." and href="..." attribute.
    refs=$(grep -oE '(src|href)="[^"]+"' "$html" | sed -E 's/^(src|href)="//; s/"$//' || true)

    for ref in $refs; do
        case "$ref" in
            http://*|https://*|//*|'#'*|mailto:*|data:*|'')
                continue
                ;;
        esac

        # Strip any query string or fragment before hitting the filesystem.
        path=$(printf '%s' "$ref" | sed -E 's/[?#].*$//')
        [ -z "$path" ] && continue

        checked=$((checked + 1))
        if [ ! -e "$path" ]; then
            echo "MISSING: $html references '$ref' which does not exist"
            missing=$((missing + 1))
        fi
    done
done

echo "checked $checked local asset reference(s)"

if [ "$missing" -gt 0 ]; then
    echo "FAIL: $missing missing asset reference(s)"
    exit 1
fi

echo "OK: every referenced asset exists"
