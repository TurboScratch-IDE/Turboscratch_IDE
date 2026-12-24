#!/usr/bin/env bash
# Makes the signing key for the TurboScratch IDE Android app: one .p12 file,
# protected by a password you choose. Run it ONCE, ever. See android/README.md.
#
#   bash android/scripts/make-keystore.sh [where/to/save/it.p12]
#
# Every version of the app must be signed with this same key. If the key or
# its password is lost, nobody can update the installed app any more: everyone
# would have to uninstall it and install it again. So keep two backups.
#
# It needs only openssl (already on Macs and Linux; on Windows use Git Bash).
# The key is never saved inside a git folder, so it can't be committed.
set -euo pipefail

alias_name="turboscratch"
out="${1:-$HOME/TurboScratch-Android-key/turboscratch-android-release.p12}"

fail() {
    echo "Error: $*" >&2
    exit 1
}

command -v openssl >/dev/null 2>&1 || fail "openssl is not installed."
[ -e "$out" ] && fail "$out already exists. Never replace the app's key: keep using the one you have."

out_dir="$(dirname "$out")"
mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd -P)"
out="$out_dir/$(basename "$out")"
if git -C "$out_dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    fail "$out_dir is inside a git folder. Save the key somewhere else, so it can never be committed."
fi

echo "Making the TurboScratch IDE Android signing key in:"
echo "  $out"
echo
echo "Choose a strong password (at least 12 characters) and save it in a password manager."
read -r -s -p "Password: " password
echo
read -r -s -p "The same password again: " password_again
echo
[ "$password" = "$password_again" ] || fail "The two passwords are different."
[ "${#password}" -ge 12 ] || fail "The password must have at least 12 characters."

# openssl reads the password from this variable ("env:"), so it never shows
# up in the list of running programs or in your shell history.
export TSC_ANDROID_KEY_PASSWORD="$password"
unset password password_again
# Git Bash on Windows would otherwise turn "/CN=..." into a file path
export MSYS_NO_PATHCONV=1

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
umask 077

# A 4096-bit RSA key with a self-signed certificate for about 27 years
openssl req -x509 -newkey rsa:4096 -sha256 -days 10000 \
    -subj "/CN=TurboScratch IDE Android/O=TurboScratch IDE" \
    -keyout "$work/key.pem" -passout env:TSC_ANDROID_KEY_PASSWORD \
    -out "$work/cert.pem"

# One .p12 (PKCS12) file with the key and the certificate. The file and the
# key inside it use the same password. AES-256 and SHA-256 work with Java 17,
# which the Android build uses to read it.
openssl pkcs12 -export -name "$alias_name" \
    -inkey "$work/key.pem" -passin env:TSC_ANDROID_KEY_PASSWORD \
    -in "$work/cert.pem" \
    -keypbe AES-256-CBC -certpbe AES-256-CBC -macalg sha256 \
    -out "$out" -passout env:TSC_ANDROID_KEY_PASSWORD

# Check that the file opens with the password
openssl pkcs12 -in "$out" -passin env:TSC_ANDROID_KEY_PASSWORD -nokeys -out "$work/check.pem" >/dev/null 2>&1 \
    || fail "The new key file doesn't open with the password. Delete $out and try again."

fingerprint="$(openssl x509 -in "$work/cert.pem" -noout -fingerprint -sha256 | sed 's/^[^=]*=//')"
unset TSC_ANDROID_KEY_PASSWORD

cat <<EOF

Done. The key is in:
  $out

Key alias (ANDROID_KEY_ALIAS): $alias_name
SHA-256 fingerprint (for assetlinks.json):
  $fingerprint

Next (all explained in android/README.md):
  1. Make two backups of the file now (for example a USB stick and a
     password manager), and save the password in your password manager.
  2. Put the four GitHub secrets in the repository:
       base64 < "$out" | tr -d '\n' | gh secret set ANDROID_KEYSTORE_BASE64 --repo TurboScratch-IDE/Turboscratch_IDE
       gh secret set ANDROID_KEYSTORE_PASSWORD --repo TurboScratch-IDE/Turboscratch_IDE
       gh secret set ANDROID_KEY_ALIAS --repo TurboScratch-IDE/Turboscratch_IDE --body "$alias_name"
       gh secret set ANDROID_KEY_PASSWORD --repo TurboScratch-IDE/Turboscratch_IDE
     (the two password secrets ask you to type it: type the same password
     for both)
  3. Put the fingerprint above in org-site/.well-known/assetlinks.json.
Never commit this file, and never paste it or its password into a chat.
EOF
