#!/bin/sh
# The local, deterministic half of patuh's rules, as commands hk calls.
#
#     sh ci/local-checks.sh <identity|guards|pins|files>
#
# Each one exits non-zero with one line saying what is wrong. Nothing here reads
# the network: the references the guards and the pin are checked against live in
# ci/guards.pin, written when the sync tool last ran, so a slow or broken server
# can never turn a green repository red. A real mismatch still fails.
set -eu
root=$(git rev-parse --show-toplevel)
cd "$root"
maintainer_email=$(sed -n 's/^M:[[:space:]]*[^<]*<\([^>]*\)>.*/\1/p' MAINTAINERS | head -n 1)

fail() { echo "local-checks: $1" >&2; exit 1; }

pinned() {  # name
    sed -n "s/^$1=//p" ci/guards.pin | head -n 1
}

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
    [ -f ci/guards.pin ] || fail "ci/guards.pin is missing, so there is nothing to compare the guard copies against"
    for pair in git-identity.sh:IDENTITY push.sh:PUSH; do
        file="ci/${pair%%:*}"
        want=$(pinned "${pair##*:}")
        printf '%s' "$want" | grep -q '^[0-9a-f]\{64\}$' \
            || fail "ci/guards.pin has no ${pair##*:}=<64 hex> line"
        got=$(sha256sum "$file" | cut -d' ' -f1)
        [ "$got" = "$want" ] \
            || fail "$file does not match the hash pinned in ci/guards.pin, so it has drifted from patuh's copy"
    done
    echo "guards: git-identity.sh and push.sh match the hashes pinned in ci/guards.pin"
}

pins() {
    [ -f ci/hooks.pin ] || fail "ci/hooks.pin is missing"
    line=$(head -n 1 ci/hooks.pin)
    printf '%s' "$line" | grep -q 'REF=[0-9a-f]\{40\} PRE_COMMIT=[0-9a-f]\{64\} PRE_PUSH=[0-9a-f]\{64\}' \
        || fail "ci/hooks.pin is not REF=<40 hex> PRE_COMMIT=<64 hex> PRE_PUSH=<64 hex>"
    want=$(pinned HOOKS)
    [ -n "$want" ] || fail "ci/guards.pin has no HOOKS= line"
    [ "$line" = "$want" ] \
        || fail "this repository's pin is not the one ci/guards.pin records: the installer here would fetch a different hook"
    echo "pins: ci/hooks.pin is the line ci/guards.pin records, field for field"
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
