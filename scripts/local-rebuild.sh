#!/opt/homebrew/bin/bash
set -euo pipefail

export PATH="/opt/homebrew/bin:$PATH"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
REQUESTED_IDENTITY="${T3_LOCAL_SIGN_IDENTITY:-}"
FALLBACK_SELF_SIGNED_CERT="T3 Custom Local"
APP_NAME="T3.app"
LEGACY_STOCK_APP="T3 Code (Beta).app"
INSTALL_PATH="/Applications/${APP_NAME}"
BACKUP_ROOT="${HOME}/.t3/local-backups"
STAMP="$(date +%Y%m%d-%H%M%S)"
MODE="full"
FORCE_DB_BACKUP=0
AUTO_OPEN=1

for arg in "$@"; do
  case "${arg}" in
    --build-only)
      MODE="build-only"
      ;;
    --install-built)
      MODE="install-built"
      ;;
    --backup-db)
      FORCE_DB_BACKUP=1
      ;;
    --no-open)
      AUTO_OPEN=0
      ;;
    -h|--help)
      cat <<'EOF'
Usage: ./scripts/local-rebuild.sh [--build-only | --install-built] [--backup-db] [--no-open]

  (default)        Build, sign, swap into /Applications, clean release/, launch T3.app
  --build-only     Build, sign, and verify into release/ while T3 stays open
  --install-built  Instant APFS swap of release/mac-arm64/T3.app after quitting T3, then launch T3.app
  --backup-db      Force a pre-swap SQLite backup (otherwise automatic only on version bumps)
  --no-open        Skip launching /Applications/T3.app after install
EOF
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: ${arg} (expected --build-only, --install-built, --backup-db, or --no-open)" >&2
      exit 1
      ;;
  esac
done

app_version() {
  local plist="$1/Contents/Info.plist"
  if [[ -f "${plist}" ]]; then
    /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "${plist}" 2>/dev/null || true
  fi
}

if [[ "${MODE}" != "build-only" ]]; then
  if pgrep -f "/Applications/${APP_NAME}/Contents/MacOS/" >/dev/null 2>&1 || pgrep -f "/Applications/${LEGACY_STOCK_APP}/Contents/MacOS/" >/dev/null 2>&1; then
    echo "ERROR: T3 desktop app is currently running. Quit it first (Cmd+Q) so the database is never shared." >&2
    exit 1
  fi
fi

resolve_signing_identity() {
  local identities_output match_line
  identities_output="$(security find-identity -v -p codesigning 2>/dev/null || true)"

  if [[ -n "${REQUESTED_IDENTITY}" ]]; then
    match_line="$(printf '%s\n' "${identities_output}" | grep -F "\"${REQUESTED_IDENTITY}\"" | head -n 1 || true)"
    if [[ -z "${match_line}" && "${REQUESTED_IDENTITY}" =~ ^[0-9A-Fa-f]{40}$ ]]; then
      match_line="$(printf '%s\n' "${identities_output}" | grep -iE "^[[:space:]]*[0-9]+\)[[:space:]]+${REQUESTED_IDENTITY}[[:space:]]+\"" | head -n 1 || true)"
    fi
    if [[ -z "${match_line}" ]]; then
      echo "ERROR: Requested signing identity \"${REQUESTED_IDENTITY}\" not found as a valid codesigning identity in Keychain." >&2
      exit 1
    fi
  else
    # Prefer Apple-issued identities (Developer ID Application, then Apple Development)
    # so macOS Keychain binds "t3code Safe Storage" to a stable teamid: partition across rebuilds.
    match_line="$(printf '%s\n' "${identities_output}" | grep -E '"Developer ID Application: ' | head -n 1 || true)"
    if [[ -z "${match_line}" ]]; then
      match_line="$(printf '%s\n' "${identities_output}" | grep -E '"Apple Development: ' | head -n 1 || true)"
    fi
    if [[ -z "${match_line}" ]]; then
      match_line="$(printf '%s\n' "${identities_output}" | grep -F "\"${FALLBACK_SELF_SIGNED_CERT}\"" | head -n 1 || true)"
      if [[ -n "${match_line}" ]]; then
        echo "WARNING: No valid Apple Development or Developer ID identity found; falling back to self-signed \"${FALLBACK_SELF_SIGNED_CERT}\" (Keychain will prompt after each rebuild)." >&2
      fi
    fi
    if [[ -z "${match_line}" ]]; then
      echo "ERROR: No valid codesigning identity found in Keychain (expected Apple Development, Developer ID Application, or \"${FALLBACK_SELF_SIGNED_CERT}\")." >&2
      exit 1
    fi
  fi

  SIGN_HASH="$(printf '%s\n' "${match_line}" | sed -E 's/^[[:space:]]*[0-9]+\)[[:space:]]+([0-9A-Fa-f]{40})[[:space:]]+".*"$/\1/')"
  SIGN_LABEL="$(printf '%s\n' "${match_line}" | sed -E 's/^[^"]*"(.*)"$/\1/')"
  if [[ -z "${SIGN_HASH}" || -z "${SIGN_LABEL}" || "${SIGN_HASH}" == "${match_line}" ]]; then
    echo "ERROR: Failed to parse signing identity from Keychain output: ${match_line}" >&2
    exit 1
  fi
}

if [[ "${MODE}" != "install-built" ]]; then
  resolve_signing_identity
  echo "==> Using signing identity: ${SIGN_LABEL} (${SIGN_HASH})"

  echo "==> Building ARM64 macOS app bundle..."
  cd "${REPO_ROOT}"
  BASE_STABLE_TAG="$(git -C "${REPO_ROOT}" tag --merged HEAD --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)"
  BUILD_VERSION=""
  BUILD_VERSION_ARGS=()
  if [[ -n "${BASE_STABLE_TAG}" ]]; then
    BUILD_VERSION="${BASE_STABLE_TAG#v}"
    BUILD_VERSION_ARGS=(--build-version "${BUILD_VERSION}")
    echo "==> Resolved stable base version: ${BUILD_VERSION} (from ${BASE_STABLE_TAG})"
  fi
  vp run dist:desktop:artifact --platform mac --target dir --arch arm64 "${BUILD_VERSION_ARGS[@]}"

  BUILT_APP="$(find "${REPO_ROOT}/release" -maxdepth 3 -type d -name "${APP_NAME}" | head -n 1)"
  if [[ -z "${BUILT_APP}" || ! -d "${BUILT_APP}" ]]; then
    echo "ERROR: Could not locate built ${APP_NAME} under ${REPO_ROOT}/release" >&2
    exit 1
  fi
  if [[ -n "${BUILD_VERSION}" ]]; then
    BUILT_VERSION="$(app_version "${BUILT_APP}")"
    if [[ "${BUILT_VERSION}" != "${BUILD_VERSION}" ]]; then
      echo "ERROR: Built ${APP_NAME} reports version '${BUILT_VERSION:-empty}' instead of '${BUILD_VERSION}'." >&2
      exit 1
    fi
  fi

  echo "==> Signing ${BUILT_APP} with ${SIGN_LABEL}..."
  (
    cd "${REPO_ROOT}/scripts"
    node -e '
import { sign } from "@electron/osx-sign";
await sign({
  app: process.argv[1],
  identity: process.argv[2],
  identityValidation: false,
  optionsForFile: () => ({ hardenedRuntime: false }),
  batchCodesignCalls: true,
});
' "${BUILT_APP}" "${SIGN_HASH}"
  )

  echo "==> Verifying signature..."
  codesign --verify --deep --strict --verbose=1 "${BUILT_APP}"
  TEAM_ID="$(codesign -dvvv "${BUILT_APP}" 2>&1 | sed -n 's/^TeamIdentifier=//p' | head -n 1 || true)"
  echo "==> Signature TeamIdentifier: ${TEAM_ID:-unknown}"

  if [[ "${MODE}" == "build-only" ]]; then
    echo "==> Build-only complete: ${BUILT_APP}"
    echo "==> When ready to swap: quit T3 (Cmd+Q) and run ./scripts/local-rebuild.sh --install-built"
    exit 0
  fi
else
  BUILT_APP=""
  if [[ -d "${REPO_ROOT}/release" ]]; then
    BUILT_APP="$(find "${REPO_ROOT}/release" -maxdepth 3 -type d -name "${APP_NAME}" | head -n 1)"
  fi
  if [[ -z "${BUILT_APP}" || ! -f "${BUILT_APP}/Contents/Info.plist" ]]; then
    echo "ERROR: No pre-built ${APP_NAME} found under ${REPO_ROOT}/release. Run --build-only first." >&2
    exit 1
  fi
fi

CURRENT_VERSION="$(app_version "${INSTALL_PATH}")"
NEXT_VERSION="$(app_version "${BUILT_APP}")"
LIVE_DB="${HOME}/.t3/userdata/statev2.sqlite"

if [[ -f "${LIVE_DB}" && ( "${FORCE_DB_BACKUP}" -eq 1 || ( -n "${CURRENT_VERSION}" && -n "${NEXT_VERSION}" && "${CURRENT_VERSION}" != "${NEXT_VERSION}" ) ) ]]; then
  mkdir -p "${BACKUP_ROOT}"
  chmod 700 "${BACKUP_ROOT}"
  DB_BACKUP="${BACKUP_ROOT}/statev2-${CURRENT_VERSION:-unknown}-to-${NEXT_VERSION:-unknown}-${STAMP}.sqlite"
  echo "==> Backing up SQLite database (${CURRENT_VERSION:-unknown} -> ${NEXT_VERSION:-unknown}) to ${DB_BACKUP}..."
  sqlite3 "${LIVE_DB}" ".backup '${DB_BACKUP}'"
  chmod 600 "${DB_BACKUP}"
  ls -1t "${BACKUP_ROOT}"/statev2-*.sqlite 2>/dev/null | tail -n +3 | while IFS= read -r old_backup; do
    rm -f "${old_backup}"
  done
fi

echo "==> Swapping ${APP_NAME} into ${INSTALL_PATH}..."
TMP_INSTALL="/Applications/.${APP_NAME}.new-${STAMP}"
OLD_INSTALL="/Applications/.${APP_NAME}.old-${STAMP}"
rm -rf "${TMP_INSTALL}" "${OLD_INSTALL}"
mv "${BUILT_APP}" "${TMP_INSTALL}"
if [[ -d "${INSTALL_PATH}" ]]; then
  mv "${INSTALL_PATH}" "${OLD_INSTALL}"
fi
if mv "${TMP_INSTALL}" "${INSTALL_PATH}"; then
  rm -rf "${OLD_INSTALL}"
else
  [[ -d "${OLD_INSTALL}" ]] && mv "${OLD_INSTALL}" "${INSTALL_PATH}"
  echo "ERROR: Swap failed; restored previous ${INSTALL_PATH}." >&2
  exit 1
fi

rm -rf "${REPO_ROOT}/release"
if [[ "${AUTO_OPEN}" -eq 1 ]]; then
  echo "==> Launching ${INSTALL_PATH}..."
  open "${INSTALL_PATH}"
else
  echo "==> Done! Launch ${APP_NAME} from your Dock (--no-open set)."
fi
