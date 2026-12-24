#!/usr/bin/env bash
# Select the ci-local lanes a change must run, from scripts/ci-lane-map.txt.
#
# Two callers share this file and the map. They differ in one thing, what a SHARED path runs:
#   scripts/ci-local.sh --affected   a local run: select_validation_lanes, SHARED = ts-fast
#   scripts/ci-affected-ports.sh     hosted workflows: select_lanes, SHARED = every lane,
#                                    printed as the ports those lanes belong to
#
# Run directly it explains the local run's selection, which is how a reviewer sees what a change skips:
#   scripts/ci-select-lanes.sh [<base-ref>]   # the diff against the merge base with <base-ref>
#   git diff --name-only main | scripts/ci-select-lanes.sh -   # paths on stdin
# It prints the rule each path matched and a final `lanes:` line. With no base it uses the
# one --affected uses: MO_CI_AFFECTED_BASE, else default_base (below), else origin/main.
#
# Fail-open policy: an unreadable map, an unknown lane name, an unresolvable base and a git
# failure select every lane, for both callers. A path no rule claims is SHARED: every lane on
# the pull request, ts-fast in the local run. It is never skipped by both.
set -uo pipefail

CI_SELECT_HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CI_LANE_MAP="${MO_CI_LANE_MAP:-$CI_SELECT_HERE/ci-lane-map.txt}"

# The lanes a change can select, in the order they run. The map's `ALL` means exactly this.
# `packs` is the independent packs under packs/ (ADR-0069): their TypeScript ports build
# against core's working tree, so the lane belongs to the ts port and runs after it.
CI_SELECTABLE_LANES="ts-fast ts-unit java-slow python csharp rust packs"

# What the map's SHARED runs. The default is the hosted answer, so a caller that says nothing
# gets the wide one; select_validation_lanes narrows it.
CI_SHARED_LANES="$CI_SELECTABLE_LANES"
CI_VALIDATION_SHARED_LANES="ts-fast"

# The port each lane belongs to, for callers that think in ports (the hosted workflows).
lane_to_port() {
  case "$1" in
    ts-fast|ts-unit|packs) echo ts ;;
    java-slow)       echo java ;;
    python)          echo python ;;
    csharp)          echo csharp ;;
    rust)            echo rust ;;
  esac
}

# lanes_to_ports <lane>...: the ports those lanes belong to, each once, in lane order.
lanes_to_ports() {
  local lane port out=""
  for lane in "$@"; do
    port="$(lane_to_port "$lane")"
    case " $out " in *" $port "*) ;; *) out="$out $port" ;; esac
  done
  echo "${out# }"
}

# The language a lane tests, for the line that tells a person what was skipped.
lane_language() {
  case "$1" in
    ts-fast)   echo "TypeScript build and conformance" ;;
    ts-unit)   echo "TypeScript unit tests" ;;
    java-slow) echo "Java and Kotlin" ;;
    python)    echo "Python" ;;
    csharp)    echo "C#" ;;
    rust)      echo "Rust" ;;
    packs)     echo "packs" ;;
  esac
}

# _trim <var> <text>: sets <var> to <text> without surrounding whitespace (no subshell).
_trim() { local s="$2"; s="${s#"${s%%[![:space:]]*}"}"; printf -v "$1" %s "${s%"${s##*[![:space:]]}"}"; }

# Prints one `<glob>\t<lanes>\t<why>` line per rule, comments and blanks dropped.
# Returns 1 when the map cannot be read.
lane_map_rules() {
  [ -r "$CI_LANE_MAP" ] || return 1
  local line pat lanes why
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*|[[:space:]]*'#'*) continue ;; esac
    _trim line "$line"; [ -n "$line" ] || continue
    IFS='|' read -r pat lanes why <<<"$line"
    _trim pat "$pat"; _trim lanes "$lanes"; _trim why "${why:-}"
    printf '%s\t%s\t%s\n' "$pat" "$lanes" "$why"
  done < "$CI_LANE_MAP"
}

# lane_map_problems [<rules>]: prints a problem per line when the map is malformed; empty
# output = valid. A caller that already read the rules passes them, so the map is read once.
lane_map_problems() {
  local rules pat lanes why l last=""
  if [ "$#" -gt 0 ]; then rules="$1"; else rules="$(lane_map_rules)" || { echo "cannot read $CI_LANE_MAP"; return 0; }; fi
  [ -n "$rules" ] || { echo "$CI_LANE_MAP has no rules"; return 0; }
  while IFS=$'\t' read -r pat lanes why; do
    [ -n "$pat" ]   || echo "a rule has an empty glob"
    [ -n "$lanes" ] || echo "rule '$pat' names no lanes (write NONE for none)"
    [ -n "$why" ]   || echo "rule '$pat' has no reason"
    for l in $lanes; do
      case " ALL SHARED NONE $CI_SELECTABLE_LANES " in
        *" $l "*) ;;
        *) echo "rule '$pat' names '$l', which is not a selectable lane" ;;
      esac
    done
    last="$pat"
  done <<<"$rules"
  [ "$last" = "*" ] || echo "the last rule must be '*' (unmapped -> SHARED), found '$last'"
}

# select_lanes <path>...
# Sets SELECTED_LANES (space-separated, run order; empty = no test lane) and
# SELECTION_REPORT (one line per rule that matched, naming its paths).
select_lanes() {
  SELECTED_LANES=""; SELECTION_REPORT=""
  local want=" " rules l

  if [ "$#" -eq 0 ]; then
    SELECTION_REPORT="  no changed paths: nothing to run"
    return 0
  fi

  local problems
  if ! rules="$(lane_map_rules)"; then
    problems="cannot read $CI_LANE_MAP"
  else
    problems="$(lane_map_problems "$rules")"
  fi
  if [ -n "$problems" ]; then
    SELECTED_LANES="$CI_SELECTABLE_LANES"
    SELECTION_REPORT="  the lane map is unreadable or invalid, so every lane runs: $(printf '%s\n' "$problems" | paste -sd';' -)"
    return 0
  fi

  local -a pats=() lanes_of=() why_of=()
  local pat lanes why
  while IFS=$'\t' read -r pat lanes why; do
    pats+=("$pat"); lanes_of+=("$lanes"); why_of+=("$why")
  done <<<"$rules"

  local -A paths_of=() count_of=()
  local p i hit
  for p in "$@"; do
    hit=-1
    for i in "${!pats[@]}"; do
      # shellcheck disable=SC2254 # the rule's glob is meant to be a pattern, not a literal
      case "$p" in ${pats[$i]}) hit="$i"; break ;; esac
    done
    if [ "$hit" -lt 0 ]; then   # unreachable while the last rule is '*', kept as the backstop
      want=" $CI_SELECTABLE_LANES "
      SELECTION_REPORT+="  ALL <- (no rule): $p"$'\n'
      continue
    fi
    count_of[$hit]=$(( ${count_of[$hit]:-0} + 1 ))
    [ "${count_of[$hit]}" -le 4 ] && paths_of[$hit]+="${paths_of[$hit]:+, }$p"
    case " ${lanes_of[$hit]} " in
      *" ALL "*)  want=" $CI_SELECTABLE_LANES " ;;
      *" SHARED "*) want+="$CI_SHARED_LANES " ;;
      *" NONE "*) ;;
      *)          want+="${lanes_of[$hit]} " ;;
    esac
  done

  for i in "${!pats[@]}"; do
    [ -n "${count_of[$i]:-}" ] || continue
    local more=""; [ "${count_of[$i]}" -gt 4 ] && more=", and $(( count_of[$i] - 4 )) more"
    local label="${lanes_of[$i]}"; [ "$label" = SHARED ] && label="SHARED ($CI_SHARED_LANES)"
    SELECTION_REPORT+="  $label <- ${pats[$i]} (${why_of[$i]}): ${paths_of[$i]}$more"$'\n'
  done
  SELECTION_REPORT="${SELECTION_REPORT%$'\n'}"

  for l in $CI_SELECTABLE_LANES; do
    case "$want" in *" $l "*) SELECTED_LANES+="${SELECTED_LANES:+ }$l" ;; esac
  done
}

# select_validation_lanes <path>... — select_lanes as a local run (`--affected`) reads the map.
select_validation_lanes() {
  local CI_SHARED_LANES="$CI_VALIDATION_SHARED_LANES"
  select_lanes "$@"
}

# default_base — the base ref a change is measured against, empty when none resolves. The one
# definition: the gate's mutation scope and --affected both call it, so they cannot disagree.
# MO_CI_MUTATION_BASE and GITHUB_BASE_REF name it outright; otherwise it is whichever of
# origin/main and origin/release/* is closest to HEAD (a release-branch change has main as a
# distant ancestor).
default_base() {
  local ref best="" best_n="" mb n
  if [ -n "${MO_CI_MUTATION_BASE:-}" ]; then echo "$MO_CI_MUTATION_BASE"; return 0; fi
  if [ -n "${GITHUB_BASE_REF:-}" ]; then echo "origin/$GITHUB_BASE_REF"; return 0; fi
  for ref in origin/main $(git for-each-ref --format='%(refname:short)' 'refs/remotes/origin/release/*'); do
    git rev-parse --verify -q "$ref^{commit}" >/dev/null 2>&1 || continue
    mb="$(git merge-base HEAD "$ref" 2>/dev/null)" || continue
    n="$(git rev-list --count "$mb..HEAD")"
    if [ -z "$best_n" ] || [ "$n" -lt "$best_n" ]; then best="$ref"; best_n="$n"; fi
  done
  echo "$best"
}

# changed_paths <merge-base>   — the paths this change touches, one per line.
# Committed work since the merge base, plus uncommitted and untracked files, so a run in a
# dirty tree selects for what it will actually test. --no-renames lists a rename's old path
# too: moving a file OUT of a port affects that port as much as moving one in.
changed_paths() {
  local mb="$1" tracked untracked
  tracked="$(git diff --no-renames --name-only "$mb")" || return 1
  untracked="$(git ls-files --others --exclude-standard)" || return 1
  printf '%s\n%s\n' "$tracked" "$untracked" | sed '/^$/d' | sort -u
}

# Test seam: `MO_SELECT_LIB=1 source` exposes the functions and does nothing else.
[ "${MO_SELECT_LIB:-0}" = "1" ] && return 0

# ── CLI: explain a selection ─────────────────────────────────────────────────
BASE_ARG="${1:-${MO_CI_AFFECTED_BASE:-$(default_base)}}"
BASE_ARG="${BASE_ARG:-origin/main}"
if [ "$BASE_ARG" = "-" ]; then
  _list="$(cat)"
else
  _mb="$(git merge-base HEAD "$BASE_ARG" 2>/dev/null)" || { echo "no merge base with '$BASE_ARG': every lane runs" >&2; echo "lanes: $CI_SELECTABLE_LANES"; exit 0; }
  _list="$(changed_paths "$_mb")" || { echo "git could not list the change: every lane runs" >&2; echo "lanes: $CI_SELECTABLE_LANES"; exit 0; }
fi
mapfile -t _paths < <(printf '%s\n' "$_list" | sed '/^$/d')
select_validation_lanes "${_paths[@]}"
echo "$SELECTION_REPORT"
echo "lanes: $SELECTED_LANES"
