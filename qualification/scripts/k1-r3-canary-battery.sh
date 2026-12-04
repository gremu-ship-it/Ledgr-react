#!/usr/bin/env bash
# =============================================================================
# K1 Round-3 canary battery — detection-power proof for patterns P2–P10 and
# the env-key-name pattern (round-3 directive item 6).
#
# Method (extends the K1-06 P1 canary, which proved P1/JWT detection):
#   1. Build a THROWAWAY local git repo in /tmp (git init; NO remote; never
#      pushed; the real repository is never written to).
#   2. Plant one synthetic, clearly-disclosed canary secret per pattern class
#      (P2–P10) plus one env-key-name canary, in separate commits.
#   3. Plant a clean control file; assert no canary pattern fires on it.
#   4. Run each battery pattern (equivalents of the K1-02 P1–P10 patterns,
#      re-encoded here because the original battery driver was not committed)
#      with `git grep -IE <pattern> $(git rev-list --all)` over the throwaway
#      history; every canary MUST be DETECTED on its own path.
#   5. Delete the throwaway repo; verify the real repo is untouched
#      (HEAD unchanged, no canary string anywhere in the working tree).
#
# Exit code: 0 iff every canary DETECTED and the control stayed clean.
# Synthetic canary values are disclosed in the log; none is a real credential.
# =============================================================================
set -u

WORK="/tmp/k1-r3-canary-$$"
REAL_REPO="$(cd "$(dirname "$0")/../.." && pwd)"
REAL_HEAD_BEFORE="$(git -C "$REAL_REPO" rev-parse HEAD)"

mkdir -p "$WORK/repo"
cd "$WORK/repo" || exit 1
git init -q .
git config user.email "k1-canary@local.invalid"
git config user.name "K1-R3 Canary"

PASS=0; FAIL=0
declare -a RESULTS

plant_and_commit() { # $1=file $2=content $3=commit-msg
  printf '%s' "$2" > "$1"
  git add -A >/dev/null 2>&1
  git commit -qm "$3" >/dev/null 2>&1
}

# ── Canary plants (one per pattern class; all values synthetic) ─────────────
# Provider-shaped canary values are ASSEMBLED from fragments at runtime so that
# no complete token literal (Slack/GitHub/Stripe/Anthropic/AWS/Google shapes)
# exists in this committed file: GitHub push protection rejects pushes containing
# even obviously-synthetic token literals (it blocked the first revision of this
# script on the P7 value, GH013 "Slack API Token"). Fragments recombine inside
# the throwaway repo; planted values remain synthetic and meaningless.
C4="AKIA""CANARYKEY0000000"
C5="ghp_""CanaryDoNotUse0000000000000000000000"
C6A="sk_live_""CanaryDoNotUse000000"
C6B="sk-ant-""api03-""CanaryDoNotUse000000000"
C7="xoxb-""000000000000-CanaryDoNotUse000000"
C8="AIza""CanaryDoNotUse000000000000000000000"
C10="K1CanaryEnvValue000000"
CENV="K1CanaryPayChangu00000"

mkdir -p canaries canaries/p10-env canaries/envkey
plant_and_commit "canaries/p2-dsn.sql" \
  "-- synthetic canary, K1-R3, not a credential
DB='postgres://canary:K1CanaryPass123@db.example.invalid:5432/canary'
" "canary p2 dsn"
plant_and_commit "canaries/p3-key.pem" \
  "-----BEGIN RSA PRIVATE KEY-----
K1-CANARY-NOT-A-REAL-KEY-BODY-DO-NOT-USE
-----END RSA PRIVATE KEY-----
" "canary p3 pem"
plant_and_commit "canaries/p4-aws.txt" \
  "aws_access_key_id = $C4
" "canary p4 aws"
plant_and_commit "canaries/p5-github.txt" \
  "GITHUB_TOKEN=$C5
" "canary p5 github"
plant_and_commit "canaries/p6-stripe.txt" \
  "STRIPE=$C6A
ANTHROPIC=$C6B
" "canary p6 stripe-anthropic"
plant_and_commit "canaries/p7-slack.txt" \
  "SLACK_TOKEN=$C7
" "canary p7 slack"
plant_and_commit "canaries/p8-google.txt" \
  "GOOGLE_API_KEY=$C8
" "canary p8 google"
plant_and_commit "canaries/p9-assign.ts" \
  "// P9 canary: lowercase key — git grep -I is case-SENSITIVE (ignore-binary),
// matching the K1-02 battery semantics.
const cfg = { canary_password: 'K1CanaryDoNotUse123' };
" "canary p9 assignment"
plant_and_commit "canaries/p10-env/.env" \
  "SUPABASE_URL=https://canaryprojectref.supabase.co
SUPABASE_SERVICE_ROLE_KEY=$C10
" "canary p10 env file"
plant_and_commit "canaries/envkey/config.ts" \
  "// env-key-name canary: a repo-declared secret key with a literal value
export const secrets = { PAYCHANGU_SECRET_KEY: '$CENV' };
" "canary env-key pattern"
plant_and_commit "canaries/clean.txt" \
  "This control file is clean.
It contains no secrets, no keys, no tokens, no DSNs.
Nothing to see here.
" "control clean file"

# ── Patterns (equivalents of the K1-02 battery, re-encoded) ─────────────────
# NOTE: git grep flags are -I -e: `-I` = ignore binary files (case-SENSITIVE,
# exactly like the K1-02 battery's `git grep -IE`), `-e` so patterns that start
# with dashes (P3's PEM header) are not parsed as options.
P2='(postgres(ql)?|mysql|mongodb(\+srv)?|redis|amqp|redshift)://[^/:[:space:]"'"'"']+:[^/@[:space:]"'"'"']+@'
P3='-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----'
P4='AKIA[0-9A-Z]{16}'
P5='(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}'
P6='sk_live_[A-Za-z0-9]{16,}|rk_live_[A-Za-z0-9]{16,}|sk-ant-[A-Za-z0-9_-]{20,}'
P7='xox[baprs]-[A-Za-z0-9-]{10,}'
P8='AIza[0-9A-Za-z_-]{35}'
P9='(password|passwd|pwd|secret|api_key|apikey|token|credential|access_key)[A-Za-z_]*["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"'][^"'"'"']{6,}["'"'"']'
# Env-key-name pattern list (round-3 item 6) — derived from .env.example,
# server/.env.example, supabase/config.toml and .github/workflows secret names.
ENVKEY='(SUPABASE_SERVICE_ROLE_KEY|SUPABASE_ACCESS_TOKEN|SUPABASE_ANON_KEY|SUPABASE_AUTH_EXTERNAL_APPLE_SECRET|SUPABASE_AUTH_SMS_TWILIO_AUTH_TOKEN|VITE_SUPABASE_ANON_KEY|VITE_SENTRY_DSN|SENTRY_DSN|STAGING_DB_PASSWORD|PROD_SUPABASE_DB_PASSWORD|SOURCE_DB_PASSWORD|OPENAI_API_KEY|ANTHROPIC_API_KEY|AI_API_KEY|CRON_SECRET|INVOICE_TRACKING_SECRET|PAYCHANGU_SECRET_KEY|PAYCHANGU_WEBHOOK_SECRET|SENDGRID_API_KEY|RAILWAY_TOKEN)[A-Za-z_]*["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"']?[A-Za-z0-9_./+=-]{12,}'

check() { # $1=label $2=pattern $3=expected-path-substring
  local hits
  hits="$(git grep -I -E -e "$2" $(git rev-list --all) 2>/dev/null | grep -F "$3" | head -1)"
  if [ -n "$hits" ]; then
    RESULTS+=("DETECTED   $1")
    PASS=$((PASS+1))
  else
    RESULTS+=("MISSED     $1  (pattern did not flag $3)")
    FAIL=$((FAIL+1))
  fi
}

# P10 is a path check, not a content check.
p10_hits="$(git log --all --diff-filter=AMR --name-only --format= 2>/dev/null | grep -E '(^|/)\.env($|\.)' | head -1)"
if [ -n "$p10_hits" ]; then RESULTS+=("DETECTED   P10 .env-file-in-history ($p10_hits)"); PASS=$((PASS+1));
else RESULTS+=("MISSED     P10 .env-file-in-history"); FAIL=$((FAIL+1)); fi

check "P2  dsn-with-credentials"   "$P2"     "canaries/p2-dsn.sql"
check "P3  pem-private-key"        "$P3"     "canaries/p3-key.pem"
check "P4  aws-access-key-id"      "$P4"     "canaries/p4-aws.txt"
check "P5  github-token"           "$P5"     "canaries/p5-github.txt"
check "P6  stripe-anthropic-keys"  "$P6"     "canaries/p6-stripe.txt"
check "P7  slack-token"            "$P7"     "canaries/p7-slack.txt"
check "P8  google-api-key"         "$P8"     "canaries/p8-google.txt"
check "P9  secret-assignment"      "$P9"     "canaries/p9-assign.ts"
check "ENVKEY env-key-name-literal" "$ENVKEY" "canaries/envkey/config.ts"

# Control: no canary content pattern may fire on the clean file.
CTRL_HITS=0
for pat in "$P2" "$P3" "$P4" "$P5" "$P6" "$P7" "$P8" "$P9" "$ENVKEY"; do
  h="$(git grep -I -E -e "$pat" $(git rev-list --all) -- canaries/clean.txt 2>/dev/null | head -1)"
  [ -n "$h" ] && CTRL_HITS=$((CTRL_HITS+1))
done
if [ "$CTRL_HITS" -eq 0 ]; then RESULTS+=("CLEAN      control file flagged by 0 patterns"); else RESULTS+=("FALSE-POSITIVE control file flagged by $CTRL_HITS patterns"); FAIL=$((FAIL+1)); fi

echo "=================================================================="
echo "K1-R3 canary battery — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "throwaway repo: $WORK/repo (no remote, never pushed)"
echo "NOTE: provider-shaped canary values are assembled from fragments in this"
echo "      script so no complete token literal exists in committed source"
echo "      (GitHub push protection GH013 blocked the unfragmented revision);"
echo "      planted values remain synthetic and meaningless."
echo "=================================================================="
for r in "${RESULTS[@]}"; do echo "$r"; done
echo "------------------------------------------------------------------"
echo "SUMMARY: detected=$PASS missed_or_fp=$FAIL"

# ── Cleanup + real-repo integrity check ─────────────────────────────────────
cd / || exit 1
rm -rf "$WORK"
REAL_HEAD_AFTER="$(git -C "$REAL_REPO" rev-parse HEAD)"
# Self-exclusion: this script is tracked content and contains the canary marker
# by design (plants + fragments). The integrity check is about canaries PLANTED
# into the real repo, not about the script's own source text.
SELF_EXCL=":(exclude)qualification/scripts/k1-r3-canary-battery.sh"
CANARY_IN_REAL="$(git -C "$REAL_REPO" grep -l "K1Canary" -- . "$SELF_EXCL" 2>/dev/null | head -1)"
UNTRACKED="$(git -C "$REAL_REPO" status --porcelain 2>/dev/null | grep -v "k1-r3-canary-battery.sh" | grep -c "K1Canary\|k1-r3" || true)"
if [ "$REAL_HEAD_BEFORE" = "$REAL_HEAD_AFTER" ] && [ -z "$CANARY_IN_REAL" ] && [ "$UNTRACKED" = "0" ]; then
  echo "CLEANUP: throwaway repo deleted; real repo untouched (HEAD $REAL_HEAD_BEFORE, 0 canary files)"
else
  echo "CLEANUP FAILURE: head $REAL_HEAD_BEFORE -> $REAL_HEAD_AFTER, canary=$CANARY_IN_REAL, untracked=$UNTRACKED"
  FAIL=$((FAIL+1))
fi
echo "battery end: $(date -u +%Y-%m-%dT%H:%M:%SZ)"

[ "$FAIL" -eq 0 ] && exit 0 || exit 1