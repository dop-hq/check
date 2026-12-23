#!/usr/bin/env bash
# Background load sampler: appends one row to <out> every <interval> seconds
# (default 5) until it is signalled, its parent <parent-pid> is gone, or the
# run folder disappears. Shell and /proc only; every error is swallowed so a
# broken sampler can never fail the run it observes.
#
#   load-sampler.sh <out.tsv> [interval-seconds] [parent-pid]
#
# Columns: ts_iso load1 load5 load15 cpu_busy_pct mem_avail_mb procs_running

out=${1:-}
interval=${2:-5}
parent=${3:-}
[ -n "$out" ] || exit 0

prev_total=0
prev_idle=0

# Reads the aggregate cpu line of /proc/stat into cur_total / cur_idle.
read_cpu() {
  local _ user nice system idle iowait irq softirq steal
  read -r _ user nice system idle iowait irq softirq steal _ </proc/stat || return 1
  cur_idle=$((idle + iowait))
  cur_total=$((user + nice + system + idle + iowait + irq + softirq + steal))
}

sample() {
  local l1 l5 l15 busy mem running ts dt di
  read -r l1 l5 l15 _ </proc/loadavg || return 0
  read_cpu || return 0
  dt=$((cur_total - prev_total))
  di=$((cur_idle - prev_idle))
  if [ "$dt" -gt 0 ]; then busy=$(((1000 * (dt - di) / dt + 5) / 10)); else busy=0; fi
  prev_total=$cur_total
  prev_idle=$cur_idle
  mem=$(awk '/^MemAvailable:/ { printf "%d", $2 / 1024 }' /proc/meminfo)
  running=$(awk '/^procs_running/ { print $2 }' /proc/stat)
  ts=$(date -Iseconds)
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$ts" "$l1" "$l5" "$l15" "$busy" "${mem:-0}" "${running:-0}" >>"$out"
}

stop() {
  [ -n "${sleeper:-}" ] && kill "$sleeper" 2>/dev/null
  sample
  exit 0
}
trap stop TERM INT HUP

{
  [ -s "$out" ] || printf 'ts_iso\tload1\tload5\tload15\tcpu_busy_pct\tmem_avail_mb\tprocs_running\n' >"$out"
  # Prime the cpu counters so the first row has a delta to show.
  read_cpu && prev_total=$cur_total && prev_idle=$cur_idle
  sleep 0.3
  sample
  while :; do
    sleep "$interval" &
    sleeper=$!
    wait "$sleeper" || true
    if [ -n "$parent" ] && [ ! -d "/proc/$parent" ]; then break; fi
    [ -d "$(dirname "$out")" ] || break
    sample
  done
} 2>/dev/null
exit 0
