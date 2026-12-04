#!/bin/bash
# blocked2-jobs-sweep.sh — enumerates every CI run since the R13 release-evidence
# job's introduction (4363e77, 2026-09-22) at run+job level via api.github.com.
#
# WHY NOT LOG-LEVEL: the job-log endpoint 302-redirects to *.blob.core.windows.net,
# which is outside this sandbox's egress allow-list (github.com, api.github.com,
# codeload, registry.npmjs.org, pypi.org, files.pythonhosted.org) — the fetch dies
# with "EOF" on the redirect. Per-run counts JSON is therefore NOT retrievable here;
# BLOCKED(2) derivation in the baseline appendix is structural (LEGACY.* outcomes
# emitted unconditionally by run.mjs for every tests/database/*.test.js present at
# each run's head tree; evidenceExit >= 2 whenever any BLOCKED and no FAIL; the CI
# step has mapped rc=2 -> exit 0 since 9414c1c, 2026-09-23).
# Attempt-1 (log-level) evidence: blocked2-ci-sweep.sh / .log (stopped; LOG_EMPTY rows).
set -u
cd /home/user/Ledgr-react
INV=/tmp/gh-run-inventory.tsv
OUT=/tmp/blocked2-jobs.tsv
: > "$OUT"
awk -F'\t' '$2=="CI" && $6>="2026-09-22" {print $1"\t"$6"\t"$3"\t"$4"\t"$5}' "$INV" | sort -k2 > /tmp/ci-runs-since.txt
total=$(wc -l < /tmp/ci-runs-since.txt)
echo "jobs-sweep start $(date -u +%FT%TZ) — $total CI runs since 2026-09-22"
# egress probe (documents the blob redirect failure for the record)
echo "-- egress probe: job-log fetch for a known job id --"
gh api "repos/gremu-ship-it/Ledgr-react/actions/jobs/107485595379/logs" 2>&1 | head -1
echo "-- end probe --"
i=0
while IFS=$'\t' read -r rid created event branch rconc; do
  i=$((i+1))
  j=$(gh api "repos/gremu-ship-it/Ledgr-react/actions/runs/$rid/jobs?per_page=100" --jq '[.jobs[] | select(.name=="Isolated release evidence (R13)")] | if length==0 then "NO_JOB\t-\t-" else (.[0] | [(.id|tostring),(.conclusion // "RUNNING"),(.head_sha // "-")] | @tsv) end' 2>/dev/null)
  [ -z "$j" ] && j="API_ERROR\t-\t-"
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$rid" "$created" "$event" "$branch" "$rconc" "$j" >> "$OUT"
  if [ $((i % 50)) -eq 0 ]; then echo "progress $i/$total $(date -u +%FT%TZ)"; fi
done < /tmp/ci-runs-since.txt
echo "jobs-sweep done $(date -u +%FT%TZ): $(wc -l < "$OUT") rows"
# artifact metadata (names + dates + sizes; blob contents expired >7d and are
# egress-blocked anyway — metadata still joins artifacts to runs)
gh api --paginate 'repos/gremu-ship-it/Ledgr-react/actions/artifacts?per_page=100' \
  --jq '.artifacts[] | select(.name | test("r13")) | [(.id|tostring), .name, .created_at, (.expired|tostring), (.size_in_bytes|tostring), ([.workflow_runs[]?.id | tostring] | join(","))] | @tsv' \
  > /tmp/blocked2-artifacts.tsv 2>/tmp/blocked2-artifacts-err.txt
echo "artifacts r13*: $(wc -l < /tmp/blocked2-artifacts.tsv) rows (err: $(head -c 200 /tmp/blocked2-artifacts-err.txt))"
echo BLOCKED2_SWEEP_DONE $(date -u +%FT%TZ)