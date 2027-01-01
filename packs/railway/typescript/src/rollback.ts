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

/** How rollback.sh and control.sh judge a release, find the release in place, and name one. */
export const RELEASES_SH = String.raw`# judged: Railway's list of a service's deployments, on stdin, as one line each, newest first: id, status,
# time, release, version, commit, healthy, pick and came_up.
# The release of an upload is in the message deploy.sh gave it; of a repository its commit; of an image the image.
# healthy: it runs or sleeps, or was removed without meta.failedReason. pick: healthy, and the latest
# deployment of its release did not fail, so a script may choose it by itself. came_up: it came up
# (SUCCESS, SLEEPING, CRASHED, or REMOVED/REMOVING without meta.failedReason).
judged() {
  jq -r '
    sort_by(.createdAt? // "") | reverse
    | map(
        ([.meta // {} | .. | strings | capture("^(?<version>[^\\s]+), commit (?<commit>[0-9a-f]{40,64})$")][0]) as $ours
        | ($ours.commit // .meta.commitHash? // "") as $commit
        | ((.meta.failedReason? // "") != "") as $noted
        | {
            id,
            status,
            at: .createdAt,
            release: (if $commit != "" then $commit else .meta.image? // .id end),
            version: ($ours.version // .meta.image? // "-"),
            commit: (if $commit != "" then $commit else "-" end),
            failed: (.status == "FAILED" or $noted),
            healthy: (.status == "SUCCESS" or .status == "SLEEPING" or ((.status == "REMOVED" or .status == "REMOVING") and ($noted | not))),
            came_up: (.status == "SUCCESS" or .status == "SLEEPING" or .status == "CRASHED" or ((.status == "REMOVED" or .status == "REMOVING") and ($noted | not)))
          }
      ) as $all
    | (reduce $all[] as $d ({}; if has($d.release) then . else .[$d.release] = $d.failed end)) as $latestFailed
    | $all[]
    | [.id, .status, .at, .release, .version, .commit, (if .healthy then "1" else "0" end), (if .healthy and ($latestFailed[.release] | not) then "1" else "0" end), (if .came_up then "1" else "0" end)] | @tsv'
}
# in_place <releases>: prints id, status, release, version, commit and first (1 if newest row) of the newest deployment that came up.
in_place() {
  local row_num=0 first=0 id status _ release version commit _ _ came_up
  while IFS=$'\t' read -r id status _ release version commit _ _ came_up; do
    [ -n "$id" ] || continue
    row_num=$((row_num + 1))
    if [ "$came_up" = 1 ]; then
      if [ "$row_num" = 1 ]; then first=1; fi
      printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$status" "$release" "$version" "$commit" "$first"
      return 0
    fi
  done <<<"$1"
  return 1
}
# Names the release of the row read last
title() {
  if [ "$commit" = - ]; then echo "$release"; elif [ "$version" = - ]; then echo "commit ~{commit:0:12}"; else echo "$version (commit ~{commit:0:12})"; fi
}`.replaceAll("~{", "${");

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

${RELEASES_SH}
# deployments <service>: its releases, newest first
deployments() { railway deployment list --service "$1" --environment "$ENVIRONMENT" --limit ${READ} --json | judged; }
# can_go_back <id>: Railway still has the deployment's image
can_go_back() {
  # shellcheck disable=SC2016 # $id is GraphQL's own
  railway api 'query deployment($id: String!) { deployment(id: $id) { canRollback } }' --raw-var "id=$1" | jq -e '.data.deployment.canRollback == true' >/dev/null
}

if [ "$LIST" = 1 ]; then
  for i in "~{chosen[@]}"; do
    name="~{NAMES[$i]}" running="" running_id="" listed=""
    all="$(deployments "$name")" || { echo "$name: Railway did not list its deployments" >&2; exit 1; }
    if place="$(in_place "$all")"; then
      IFS=$'\t' read -r place_id place_status place_release _ <<<"$place"
      if [ "$place_status" != REMOVED ] && [ "$place_status" != REMOVING ]; then
        running="$place_release" running_id="$place_id"
      fi
    fi
    while IFS=$'\t' read -r id status at release version commit healthy _ _; do
      case "$status" in SUCCESS | SLEEPING | CRASHED | REMOVED | REMOVING) ;; *) continue ;; esac
      if [ "$id" = "$running_id" ]; then
        listed=1
        echo "$name: $(title), deployed $at, $id, running"
      elif [ "$healthy" != 1 ] || [ "$release" = "$running" ]; then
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
now="" now_id=""
if place="$(in_place "$all")"; then
  IFS=$'\t' read -r place_id place_status place_release _ <<<"$place"
  if [ "$place_status" != REMOVED ] && [ "$place_status" != REMOVING ]; then
    now="$place_release" now_id="$place_id"
  fi
fi
seen="" ids=() rows=() last=0
while IFS=$'\t' read -r id status at release version commit healthy pick _; do
  [ -n "$id" ] || continue
  [ -n "$seen" ] || seen="$id"
  case "$status" in
    ${UNDER_WAY}) echo "$name: a deployment is on its way ($status): go back once it has ended. Nothing was changed." >&2; exit 1 ;;
  esac
  # What was never healthy is nothing to go back to; what runs now is listed so that it can be named.
  [ "$healthy" = 1 ] || [ "$id" = "$now_id" ] || continue
  ids+=("$id")
  rows+=("$release"$'\t'"$version"$'\t'"$commit"$'\t'"$pick")
  # A rollback is a deployment too: what ran before a release is what is older than its first deployment.
  if [ "$release" = "$now" ]; then last="~{#ids[@]}"; fi
done <<<"$all"
goal=""
for i in "~{!ids[@]}"; do
  IFS=$'\t' read -r release version commit pick <<<"~{rows[$i]}"
  if [ -z "$WANTED" ]; then
    if [ -n "$now" ] && [ "$i" -ge "$last" ] && [ "$pick" = 1 ]; then goal="~{ids[$i]}"; fi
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
if [ "$release" = "$now" ]; then echo "$name: $(title) is the release in place: nothing was changed. bash control.sh $ENVIRONMENT restart $name starts it again."; exit 0; fi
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
