#!/usr/bin/env bash
#
# Builds Ripgrade.app signed, notarized and stapled — the one command that
# stands between a build and something another person can double-click.
#
# Everything here has been proved except the certificate. A self-signed identity
# takes the app all the way through: the bundle seals, the hardened runtime goes
# on, the three entitlements apply, and it runs. Gatekeeper still says `rejected`
# — it trusts exactly one issuer, and that is the part $99 a year buys. See
# docs/TauriPort.md.
#
# What it needs in the environment:
#
#   APPLE_SIGNING_IDENTITY   "Developer ID Application: Name (TEAMID)"
#                            `security find-identity -v -p codesigning` lists them.
#
# And, for notarization, either a stored notarytool profile:
#
#   APPLE_KEYCHAIN_PROFILE   the name given to `notarytool store-credentials`
#
# or the three pieces it would have stored:
#
#   APPLE_ID                 the Apple ID the account belongs to
#   APPLE_PASSWORD           an app-specific password, not the account password
#   APPLE_TEAM_ID            the ten characters in brackets in the identity
#
# Tauri does the signing and the notarizing itself when these are set; this
# script is the checking either side of it, because a build that quietly did not
# notarize looks exactly like one that did until somebody else opens it.
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/src-tauri/target/release/bundle/macos/Ripgrade.app"

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
ok()   { printf '  \033[32mok\033[0m    %s\n' "$1"; }
bad()  { printf '  \033[31mFAIL\033[0m  %s\n' "$1"; FAILED=1; }
warn() { printf '  \033[33m--\033[0m    %s\n' "$1"; }
FAILED=0

say "before building"

if [ -z "${APPLE_SIGNING_IDENTITY:-}" ]; then
  bad "APPLE_SIGNING_IDENTITY is not set — the build would be ad-hoc signed and Gatekeeper would refuse it"
  echo
  echo "  Identities on this machine:"
  security find-identity -v -p codesigning | sed 's/^/  /'
  exit 1
fi

case "$APPLE_SIGNING_IDENTITY" in
  "Developer ID Application:"*) ok "identity is a Developer ID" ;;
  *) warn "identity \"$APPLE_SIGNING_IDENTITY\" is not a Developer ID Application certificate."
     warn "The build will complete and the app will run, but Gatekeeper will reject it"
     warn "on any machine that did not build it. Useful for testing the pipeline; not for release." ;;
esac

if [ -n "${APPLE_KEYCHAIN_PROFILE:-}" ]; then
  ok "notarizing with keychain profile \"$APPLE_KEYCHAIN_PROFILE\""
elif [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
  ok "notarizing as $APPLE_ID"
else
  warn "no notarization credentials — the app will be signed but not notarized,"
  warn "which Gatekeeper treats much the same as unsigned."
fi

say "building"
(cd "$ROOT" && npm run app)

say "checking what came out"
[ -d "$APP" ] || { bad "no app at $APP"; exit 1; }

codesign --verify --deep --strict "$APP" 2>/dev/null \
  && ok "bundle seal is valid, all the way down" \
  || bad "bundle seal is broken"

# Captured before grepping rather than piped into it. `grep -q` exits on the
# first match, the writer takes a SIGPIPE, and `set -o pipefail` reports the
# whole pipeline as failed — so this check said the hardened runtime was off
# while `codesign -dv` was printing flags=0x10000(runtime) right next to it.
signature="$(codesign -dv "$APP" 2>&1 || true)"
case "$signature" in
  *"flags="*"runtime"*) ok "hardened runtime is on" ;;
  *) bad "hardened runtime is off — notarization will refuse this" ;;
esac

# Without the first two of these, V8 cannot compile a function and the sidecar
# never starts. It is worth checking rather than trusting, because the failure
# arrives as a blank window rather than as an error about entitlements.
entitlements="$(codesign -d --entitlements - --xml "$APP" 2>/dev/null || true)"
for entitlement in allow-jit allow-unsigned-executable-memory disable-library-validation; do
  case "$entitlements" in
    *"$entitlement"*) ok "entitlement: $entitlement" ;;
    *) bad "entitlement missing: $entitlement" ;;
  esac
done

xcrun stapler validate "$APP" >/dev/null 2>&1 \
  && ok "notarization ticket is stapled — this opens offline" \
  || warn "no stapled ticket: not notarized, or notarization did not finish"

say "the only test that speaks for other people's machines"
verdict="$(spctl -a -vvv -t exec "$APP" 2>&1 || true)"
case "$verdict" in
  *accepted*)
  ok "Gatekeeper accepts it — this double-clicks on a Mac that has never seen it"
  ;;
  *)
  origin="$(printf '%s' "$verdict" | grep -o 'origin=.*' || true)"
  bad "Gatekeeper rejects it. ${origin:-no origin reported}"
  echo "        A person opening this gets a blocked dialog, and on Sequoia and later"
  echo "        the only way through is System Settings > Privacy & Security > Open Anyway."
  ;;
esac

echo
[ "$FAILED" = 0 ] && { printf '\033[32mReady to hand to somebody.\033[0m\n\n'; exit 0; }
printf '\033[31mNot ready.\033[0m\n\n'; exit 1
