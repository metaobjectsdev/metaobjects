// The shell of a project's rollback.sh: what each service has run on Railway, and going back to it.
//
// The `railway` CLI has no word for a rollback, so the script asks Railway's public API through
// `railway api`: `deployment(id) { canRollback }` and `deploymentRollback(id)`, which answers true or
// false (the API's own schema; the example in Railway's documentation selects fields it does not have).
import { FILE_ROLLBACK, ROLLBACK_NOTE, ROLLBACK_SECTION } from "@metaobjectsdev/pack-delivery";

export const ROLLBACK_ARGS = "<environment> [<version, commit or id> | --list] [--service <service>]";

/** The statuses of a deployment that is still on its way (https://docs.railway.com/deployments/reference). */
export const UNDER_WAY = "INITIALIZING | WAITING | QUEUED | BUILDING | DEPLOYING";
/** How many of a service's deployments rollback.sh reads. */
const READ = 50;
/** What a rollback may take to start, beside the time the process has to become healthy: nothing is built. */
const START_SECONDS = 120;

/** The arguments after the environment: WANTED, LIST and SERVICE. The script defines `usage`. */
export const ROLLBACK_FLAGS_SH: readonly string[] = [
  'WANTED="" LIST=0 SERVICE=""',
  '[ "$#" -gt 0 ] || usage',
  "shift",
  'while [ "$#" -gt 0 ]; do',
  '  case "$1" in',
  "    --list) LIST=1 ;;",
  '    --service) [ -n "${2:-}" ] || usage; SERVICE="$2"; shift ;;',
  '    -* | "") usage ;;',
  '    *) [ -z "$WANTED" ] || usage; WANTED="$1" ;;',
  "  esac",
  "  shift",
  "done",
  'if [ "$LIST" = 1 ] && [ -n "$WANTED" ]; then usage; fi',
];

/** The rest, after the script has filled NAMES, KINDS, LIMITS and PAGES with the environment's services. */
export function rollbackBody(skill: string): string {
  return String.raw`
for tool in railway jq curl; do
  command -v "$tool" >/dev/null || { echo "rollback: $tool is not installed" >&2; exit 2; }
done
chosen=()
for i in "~{!NAMES[@]}"; do
  if [ -z "$SERVICE" ] || [ "$SERVICE" = "~{NAMES[$i]}" ]; then chosen+=("$i"); fi
done
if [ "~{#chosen[@]}" = 0 ]; then
  echo "rollback: there is no service ~{SERVICE:-at all} in $ENVIRONMENT: ~{NAMES[*]}" >&2
  exit 2
fi
if [ "$LIST" = 0 ] && [ "~{#chosen[@]}" -gt 1 ]; then
  echo "rollback: each service goes back by itself, name one with --service: ~{NAMES[*]}" >&2
  exit 2
fi
link "$ENVIRONMENT" || { echo "rollback: cannot link environment $ENVIRONMENT of Railway project $PROJECT" >&2; exit 1; }

# deployments <service>: id, status, time, release, version, commit and failed flag of each, newest first.
# The release of an upload is in the message deploy.sh gave it; of a repository its commit; of an image the image.
# Railway marks a failed deployment REMOVED once a later one takes over, keeping meta.failedReason; a rollback
# copies meta, so a release is also judged failed when its first deployment failed.
deployments() {
  railway deployment list --service "$1" --environment "$ENVIRONMENT" --limit ${READ} --json | jq -r '
    sort_by(.createdAt) | reverse
    | map(
        ([.meta // {} | .. | strings | capture("^(?<version>[^\\s]+), commit (?<commit>[0-9a-f]{40,64})$")][0]) as $ours
        | ($ours.commit // .meta.commitHash? // "") as $commit
        | {
            id,
            status,
            at: .createdAt,
            release: (if $commit != "" then $commit else .meta.image? // .id end),
            version: ($ours.version // .meta.image? // "-"),
            commit: (if $commit != "" then $commit else "-" end),
            failed: (.status == "FAILED" or (.meta.failedReason? // "") != "")
          }
      ) as $all
    | (reduce ($all | reverse)[] as $d ({}; if has($d.release) then . else .[$d.release] = $d.failed end)) as $firstFailed
    | $all[]
    | [.id, .status, .at, .release, .version, .commit, (if .failed or $firstFailed[.release] then "1" else "0" end)] | @tsv'
}
# Names the release of the row read last
title() {
  if [ "$commit" = - ]; then echo "$release"; elif [ "$version" = - ]; then echo "commit ~{commit:0:12}"; else echo "$version (commit ~{commit:0:12})"; fi
}
# can_go_back <id>: Railway still has the deployment's image
can_go_back() {
  # shellcheck disable=SC2016 # $id is GraphQL's own
  railway api 'query deployment($id: String!) { deployment(id: $id) { canRollback } }' --raw-var "id=$1" | jq -e '.data.deployment.canRollback == true' >/dev/null
}

if [ "$LIST" = 1 ]; then
  for i in "~{chosen[@]}"; do
    name="~{NAMES[$i]}" running="" listed=""
    all="$(deployments "$name")" || { echo "$name: Railway did not list its deployments" >&2; exit 1; }
    while IFS=$'\t' read -r id status at release version commit failed; do
      case "$status" in SUCCESS | SLEEPING | CRASHED | REMOVED | REMOVING) ;; *) continue ;; esac
      if [ -z "$running" ] && [ "$status" != REMOVED ] && [ "$status" != REMOVING ]; then
        running="$id"
        listed=1
        echo "$name: $(title), deployed $at, $id, running"
      elif [ "$failed" = 1 ]; then
        continue
      elif can_go_back "$id" </dev/null; then
        listed=1
        echo "$name: $(title), deployed $at, $id"
      else
        listed=1
        echo "$name: $(title), deployed $at, $id, no longer kept by Railway"
      fi
    done <<<"$all"
    [ -n "$listed" ] || echo "$name: Railway lists no release of it"
  done
  exit 0
fi

name="~{NAMES[~{chosen[0]}]}" kind="~{KINDS[~{chosen[0]}]}" limit="~{LIMITS[~{chosen[0]}]}" pages="~{PAGES[~{chosen[0]}]}"
all="$(deployments "$name")" || { echo "$name: Railway did not list its deployments" >&2; exit 1; }
seen="" now="" now_id="" ids=() rows=() last=0 healthy=$'\n' unhealthy=$'\n'
while IFS=$'\t' read -r id status at release version commit failed; do
  [ -n "$id" ] || continue
  [ -n "$seen" ] || seen="$id"
  case "$status" in
    ${UNDER_WAY}) echo "$name: a deployment is on its way ($status): go back once it has ended. Nothing was changed." >&2; exit 1 ;;
    SUCCESS | SLEEPING)
      if [ -z "$now" ]; then now="$release" now_id="$id"; fi
      healthy+="$release"$'\n' ;;
    CRASHED)
      if [ -z "$now" ]; then now="$release" now_id="$id"; fi
      if [ "$failed" = 1 ]; then
        [[ "$healthy" == *$'\n'"$release"$'\n'* ]] || unhealthy+="$release"$'\n'
        if [ "$release" = "$now" ]; then last="~{#ids[@]}"; fi
        continue
      fi
      healthy+="$release"$'\n' ;;
    REMOVED | REMOVING)
      if [ "$failed" = 1 ]; then
        [[ "$healthy" == *$'\n'"$release"$'\n'* ]] || unhealthy+="$release"$'\n'
        continue
      fi
      healthy+="$release"$'\n' ;;
    # A release whose latest start failed is not chosen by itself.
    FAILED) [[ "$healthy" == *$'\n'"$release"$'\n'* ]] || unhealthy+="$release"$'\n'; continue ;;
    *) continue ;; # it never ran
  esac
  ids+=("$id")
  rows+=("$release"$'\t'"$version"$'\t'"$commit")
  # A rollback is a deployment too: what ran before a release is what is older than its first deployment.
  if [ "$release" = "$now" ]; then last="~{#ids[@]}"; fi
done <<<"$all"
goal=""
for i in "~{!ids[@]}"; do
  IFS=$'\t' read -r release version commit <<<"~{rows[$i]}"
  if [ -z "$WANTED" ]; then
    if [ -n "$now" ] && [ "$i" -ge "$last" ] && [[ "$unhealthy" != *$'\n'"$release"$'\n'* ]]; then goal="~{ids[$i]}"; fi
  elif [ "$WANTED" = "~{ids[$i]}" ] || [ "$WANTED" = "$version" ] || [ "$WANTED" = "$release" ]; then
    goal="~{ids[$i]}"
  elif [ "~{#WANTED}" -ge 7 ] && [[ "$commit" == "$WANTED"* ]]; then
    goal="~{ids[$i]}"
  fi
  [ -z "$goal" ] || break
done
if [ -z "$goal" ]; then
  echo "$name: ~{WANTED:+$WANTED is not among the releases Railway lists. }No ~{WANTED:+such }earlier release was found, so nothing was changed. The listed ones: bash $0 $ENVIRONMENT --list. For an older one, check out its commit and run deploy.sh." >&2
  exit 1
fi
if [ "$goal" = "$now_id" ]; then echo "$name: $(title) is what runs already: nothing was changed"; exit 0; fi
if ! can_go_back "$goal"; then
  echo "$name: Railway no longer keeps the image of $(title), so nothing was changed. Check out its commit and run deploy.sh, or for an image set its tag and run deploy.sh." >&2
  exit 1
fi

echo "$name: going back to $(title). ${ROLLBACK_NOTE}"
older="If a migration changed a table so that $(title) cannot use it, ${skill} says what to do: ${ROLLBACK_SECTION}."
# shellcheck disable=SC2016 # $id is GraphQL's own
railway api 'mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) }' --raw-var "id=$goal" | jq -e '.data.deploymentRollback == true' >/dev/null ||
  { echo "$name: Railway did not go back. What ran before still runs." >&2; exit 1; }
deadline=$((SECONDS + limit + ${START_SECONDS}))
while :; do
  # The rollback is a new deployment; should Railway start the old one again instead, that one counts.
  state="$(railway deployment list --service "$name" --environment "$ENVIRONMENT" --limit ${READ} --json | jq -r --arg seen "$seen" --arg goal "$goal" '
    sort_by(.createdAt) | reverse | if (.[0].id // $seen) != $seen then .[0].status else ([.[] | select(.id == $goal and .status == "SUCCESS") | .status][0] // "WAITING") end')" || state=WAITING
  case "$state" in
    SUCCESS | SLEEPING) break ;;
    FAILED | CRASHED | REMOVED | SKIPPED | NEEDS_APPROVAL)
      echo "$name: THE ROLLBACK FAILED: the deployment of $(title) is $state on Railway. $older What serves now: bash control.sh $ENVIRONMENT status" >&2
      exit 1
      ;;
  esac
  [ "$SECONDS" -lt "$deadline" ] || { echo "$name: THE ROLLBACK FAILED: $(title) was not running after $((limit + ${START_SECONDS})) seconds. $older" >&2; exit 1; }
  sleep 5
done
while IFS= read -r url; do
  [ -n "$url" ] || continue
  url="$(page "$name" "$url")" || { echo "$name: $(title) is deployed again, and it has no address to ask for its health: run deploy.sh" >&2; exit 1; }
  tries=0
  until curl -fsS -o /dev/null --max-time 10 "$url" 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 10 ] || { echo "$name: THE ROLLBACK FAILED: $(title) is deployed again and $url does not answer 2xx. $older" >&2; exit 1; }
    sleep 3
  done
  echo "$name: $url answers"
done <<<"$pages"
if [ -z "$pages" ] && [ "$kind" = service ]; then echo "$name: it has no public health page: Railway reports the deployment as running"; fi
echo "$name: rolled back: $(title) is deployed again, with the variables it had. $older"
echo "$name: the next deploy, a push to its branch included, brings the newer release and the current variables back."`.replaceAll("~{", "${");
}
