#!/bin/bash
# blocked2-ci-sweep.sh — enumerates every historical CI outcome of the R13
# "Isolated release evidence" job (the sole consumer of run.mjs BLOCKED(2)
# semantics) for all CI runs since the job's introduction (4363e77, 2026-09-22)
# and since the rc=2 -> exit 0 mapping (9414c1c, 2026-09-23).
# Method: for each run -> list jobs -> find release-evidence job -> fetch job
# log -> extract run.mjs counts JSON, CI step marker, LEGACY/HARNESS BLOCKED
# counts, assertLocalOnly refusal marker.
# Output TSV columns: run_id  created_at  head_sha  job_conclusion  counts_json
#                     step_marker  legacy_blocked  harness_missing  localonly_refusal
set -u
cd /home/user/Ledgr-react
INV=/tmp/gh-run-inventory.tsv
OUT=/tmp/blocked2-sweep.tsv
: > "$OUT"
awk -F'\t' '$2=="CI" && $6>="2026-09-22" {print $1"\t"$6}' "$INV" | sort -k2 > /tmp/ci-runs-since.txt
total=$(wc -l < /tmp/ci-runs-since.txt)
echo "sweep start $(date -u +%FT%TZ) — CI runs since 2026-09-22: $total"
i=0
while IFS=$'\t' read -r rid created; do
  i=$((i+1))
  jline=$(gh api "repos/gremu-ship-it/Ledgr-react/actions/runs/$rid/jobs?per_page=100" --jq '.jobs[] | select(.name=="Isolated release evidence (R13)") | [(.id|tostring),(.conclusion // "RUNNING"),.head_sha[0:7]] | @tsv' 2>/dev/null | head -1)
  if [ -z "$jline" ]; then
    printf '%s\t%s\t-\tNO_JOB\t-\t-\t-\t-\n' "$rid" "$created" >> "$OUT"
    echo "[$i/$total] $rid NO_JOB"
    continue
  fi
  jid=$(echo "$jline" | cut -f1); jconc=$(echo "$jline" | cut -f2); sha=$(echo "$jline" | cut -f3)
  log=$(gh api "repos/gremu-ship-it/Ledgr-react/actions/jobs/$jid/logs" 2>/dev/null)
  if [ -z "$log" ]; then
    printf '%s\t%s\t%s\t%s\tLOG_EMPTY\t-\t-\t-\t-\n' "$rid" "$created" "$sha" "$jconc" >> "$OUT"
    echo "[$i/$total] $rid $jconc LOG_EMPTY"
    continue
  fi
  counts=$(printf '%s\n' "$log" | grep -oE '"PASS":[0-9]+,"FAIL":[0-9]+,"BLOCKED":[0-9]+,"NOT APPLICABLE":[0-9]+' | tail -1)
  [ -z "$counts" ] && counts=NO_COUNTS
  if printf '%s\n' "$log" | grep -q 'BLOCKED remaining (exit 2)'; then marker=EXIT2_CIPASS
  elif printf '%s\n' "$log" | grep -q 'FAIL detected (exit 1)'; then marker=EXIT1_CIFAIL
  else marker=NO_MARKER; fi
  legacy=$(printf '%s\n' "$log" | grep -c 'BLOCKED LEGACY\.')
  missing=$(printf '%s\n' "$log" | grep -c 'BLOCKED HARNESS.MISSING')
  refusal=$(printf '%s\n' "$log" | grep -c 'BLOCKED: R13 accepts only local')
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$rid" "$created" "$sha" "$jconc" "$counts" "$marker" "$legacy" "$missing" "$refusal" >> "$OUT"
  echo "[$i/$total] $rid $jconc counts={$counts} marker=$marker legacy=$legacy missing=$missing refusal=$refusal"
done < /tmp/ci-runs-since.txt
echo "SWEEP_DONE $(date -u +%FT%TZ)"