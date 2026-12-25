#!/bin/sh
# The local, deterministic half of patuh's rules, as commands hk calls.
#
#     sh ci/local-checks.sh <identity|guards|pins|files>
#
# Each one exits non-zero with one line saying what is wrong. This is the pilot:
# the rules are patuh's, the running of them is hk's.
set -eu
root=$(git rev-parse --show-toplevel)
cd "$root"
maintainer_email=$(sed -n 's/^M:[[:space:]]*[^<]*<\([^>]*\)>.*/\1/p' MAINTAINERS | head -n 1)

fail() { echo "local-checks: $1" >&2; exit 1; }

identity() {
    [ -n "$maintainer_email" ] || fail "MAINTAINERS names no address"
    # the identity git would write now
    for field in GIT_AUTHOR_IDENT GIT_COMMITTER_IDENT; do
        got=$(git var "$field" | sed -n 's/.*<\(.*\)>.*/\1/p')
        [ "$got" = "$maintainer_email" ] || fail "$field would be $got, and the repository's address is $maintainer_email"
    done
    # and the commit at the tip
    tip=$(git log -1 --format='%ae %ce' 2>/dev/null || echo "")
    if [ -n "$tip" ]; then
        set -- $tip
        [ "$1" = "$maintainer_email" ] || fail "the tip commit's author is $1, not $maintainer_email"
        [ "$2" = "$maintainer_email" ] || fail "the tip commit's committer is $2, not $maintainer_email"
    fi
    echo "identity: author and committer are $maintainer_email"
}

guards() {
    for f in ci/git-identity.sh ci/push.sh ci/record-contributor.py; do
        [ -f "$f" ] || fail "$f is missing, so the guard copies are not here"
    done
    base=https://raw.githubusercontent.com/irvan-putra/patuh/main
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    for f in ci/git-identity.sh ci/push.sh; do
        curl -fsSL "$base/$f" -o "$tmp/$(basename "$f")" || fail "could not fetch patuh's $f"
        cmp -s "$f" "$tmp/$(basename "$f")" || fail "$f differs from patuh's copy"
    done
    echo "guards: git-identity.sh and push.sh match patuh's"
}

pins() {
    [ -f ci/hooks.pin ] || fail "ci/hooks.pin is missing"
    line=$(head -n 1 ci/hooks.pin)
    printf '%s' "$line" | grep -q 'REF=[0-9a-f]\{40\} PRE_COMMIT=[0-9a-f]\{64\} PRE_PUSH=[0-9a-f]\{64\}' \
        || fail "ci/hooks.pin is not REF=<40 hex> PRE_COMMIT=<64 hex> PRE_PUSH=<64 hex>"
    source_line=$(curl -fsSL https://raw.githubusercontent.com/irvan-putra/cetakan/main/ci/hooks.pin) \
        || fail "could not fetch cetakan's pin"
    [ "$line" = "$(printf '%s' "$source_line" | head -n 1)" ] \
        || fail "this repository's pin is not cetakan's: the installer here would fetch a different hook"
    echo "pins: ci/hooks.pin is cetakan's line, field for field"
}

files() {
    for f in AI-DECLARATION.md README.md LICENSE MAINTAINERS CONTRIBUTORS; do
        [ -f "$f" ] || fail "$f is missing"
    done
    grep -qi 'ai' AI-DECLARATION.md || fail "AI-DECLARATION.md does not mention AI"
    echo "files: the disclosure, licence and maintainer files are here"
}

case "${1:-}" in
    identity|guards|pins|files) "$1" ;;
    *) fail "usage: sh ci/local-checks.sh <identity|guards|pins|files>" ;;
esac
