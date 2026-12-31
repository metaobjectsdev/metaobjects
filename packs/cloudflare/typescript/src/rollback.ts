// The shell of a site's rollback.sh: what is deployed on Cloudflare, and going back to an earlier one.
// Cloudflare keeps the versions itself, so nothing is kept here: they are read from its API, by the calls
// wrangler makes itself for `versions list` and `deployments status`: the commands show only the ten newest, and a
// changed secret counts as one.
import { FILE_ROLLBACK, ROLLBACK_NOTE, ROLLBACK_SECTION } from "@metaobjectsdev/pack-delivery";

export const ROLLBACK_ARGS = "<environment> [<version, commit or id> | --list]";

export interface RollbackShape {
  readonly pages: boolean;
  /** The token comes through keys-axi, not from the environment. */
  readonly keysAxi: boolean;
  /** Some environment has a domain whose health page can be asked. */
  readonly domains: boolean;
  /** deploy.sh copies secrets to the Worker. */
  readonly secrets: boolean;
  readonly runner: string;
  readonly deploy: string;
  readonly skill: string;
}

/** One call to Cloudflare's API, the token on curl's stdin and on no command line. */
function apiSh(keysAxi: boolean): string[] {
  const curl = 'curl -sS --max-time 30 -X "$2" -H @- "https://api.cloudflare.com/client/v4/accounts/$3"';
  return [
    "# api <method> <path under the account>: prints the answer, or says why there is none.",
    "api() {",
    "  local answer",
    ...(keysAxi
      ? [
          "  # shellcheck disable=SC2016 # the inner shell expands them: the token never enters this one",
          '  answer="$("$KEYS_AXI" run --project "$STORE_PROJECT" --env "$STORE_ENV" --only "$TOKEN" -- bash -c \'',
          '    [ -n "${!1:-}" ] || { echo "rollback: the deploy token $1 is empty or is not in its store" >&2; exit 1; }',
          `    printf "Authorization: Bearer %s" "\${!1}" | ${curl}`,
          '  \' api "$TOKEN" "$1" "$ACCOUNT/$2")" || return 1',
        ]
      : [
          '  [ -n "${!TOKEN:-}" ] || { echo "rollback: the deploy token $TOKEN is not set in the environment" >&2; return 1; }',
          `  answer="$(printf 'Authorization: Bearer %s' "\${!TOKEN}" | ${curl.replace('"$2"', '"$1"').replace("/$3", "/$ACCOUNT/$2")})" || return 1`,
        ]),
    `  jq -e '.success == true' <<<"$answer" >/dev/null 2>&1 || { echo "rollback: Cloudflare refused: $(jq -r '[.errors[]?.message] | join("; ")' <<<"$answer" 2>/dev/null)" >&2; return 1; }`,
    '  printf "%s" "$answer"',
    "}",
  ];
}

/** Sets "releases": one line per release, the newest first: its id, version, commit, time, and whether it or its commit runs. */
function releasesSh(pages: boolean): string[] {
  const place = [
    "  | sort_by(.at) | reverse",
    "  | (map(select(.id == $running))[0] // map(select(.at <= $at))[0]) as $now",
    '  | .[] | [.id, .version, .commit, .at, (if $now != null and .id == $now.id then "running" elif $now != null and .commit != "-" and .commit == $now.commit then "same" else "other" end)] | @tsv',
  ];
  return pages
    ? [
        'project="$(api GET "pages/projects/$NAME")" || exit 1',
        'deployed="$(api GET "pages/projects/$NAME/deployments?env=production&per_page=25")" || exit 1',
        "releases=\"$(jq -r --argjson project \"$project\" '",
        '  ($project.result.canonical_deployment.id // "") as $running | ($project.result.canonical_deployment.created_on // "") as $at',
        '  | [.result[] | select(.latest_stage.name == "deploy" and .latest_stage.status == "success")',
        '      | {id, version: ([.deployment_trigger.metadata.commit_message // "" | scan("\\\\S+")] | join(" ") | if . == "" then "-" else . end),',
        '         commit: (.deployment_trigger.metadata.commit_hash // "" | if . == "" then "-" else . end), at: .created_on}]',
        ...place,
        "' <<<\"$deployed\")\" || exit 1",
      ]
    : [
        'deployments="$(api GET "workers/scripts/$NAME/deployments")" || exit 1',
        'versions="$(api GET "workers/scripts/$NAME/versions?deployable=true")" || exit 1',
        "# deploy.sh tags a version with its release and leaves the commit in its message. A changed secret makes a version too: that is no release.",
        "releases=\"$(jq -r --argjson deployments \"$deployments\" '",
        '  ($deployments.result.deployments[0].versions // [] | max_by(.percentage) | .version_id // "") as $running',
        '  | ([.result.items[] | select(.id == $running) | .metadata.created_on][0] // "") as $at',
        "  | [.result.items[]",
        '      | select((.annotations["workers/tag"] // "") != "" and .annotations["workers/triggered_by"] != "secret")',
        '      | select(.annotations["workers/message"] // "" | test("^[0-9a-f]{40}([0-9a-f]{24})?$"))',
        '      | {id, version: .annotations["workers/tag"], commit: .annotations["workers/message"], at: .metadata.created_on}]',
        ...place,
        "' <<<\"$versions\")\" || exit 1",
      ];
}

export function rollbackBody(s: RollbackShape): string[] {
  const what = s.pages ? "Pages project" : "Worker";
  return [
    ...apiSh(s.keysAxi),
    s.pages
      ? 'title() { if [ "$commit" != - ]; then [ "$version" = - ] && echo "commit ${commit:0:12}" || echo "$version (commit ${commit:0:12})"; else [ "$version" = - ] && echo "deployment $id" || echo "$version"; fi; }'
      : 'title() { echo "$version (commit ${commit:0:12})"; }',
    `for tool in jq curl; do command -v "$tool" >/dev/null || { echo "rollback: $tool is not installed" >&2; exit 2; }; done`,
    "",
    ...releasesSh(s.pages),
    "",
    'if [ "$LIST" = 1 ]; then',
    `  [ -n "$releases" ] || echo "$NAME: Cloudflare lists no release that deploy.sh made"`,
    "  while IFS=$'\\t' read -r id version commit at place; do",
    '    [ -z "$id" ] || echo "$(title), deployed $at, $id$([ "$place" != running ] || echo ", running")"',
    '  done <<<"$releases"',
    "  exit 0",
    "fi",
    "",
    'if [ -z "$WANTED" ]; then',
    "  # Cloudflare keeps no record of which release was healthy, so none is chosen here. The same commit deployed twice is one release.",
    '  others=""',
    "  while IFS=$'\\t' read -r id version commit at place; do",
    '    [ "$place" != other ] || others+="$(title), deployed $at, $id"$\'\\n\'',
    '  done <<<"$releases"',
    '  if [ -z "$others" ]; then',
    '    echo "$NAME: no other release was found, so nothing was changed. For an older one, check out its commit and run deploy.sh." >&2',
    "    exit 1",
    "  fi",
    `  echo "$NAME: nothing was changed: Cloudflare does not say which release was healthy, so name one of these: bash $0 $ENVIRONMENT <version, commit or id>" >&2`,
    `  printf '%s' "$others" >&2`,
    "  exit 2",
    "fi",
    'chosen=""',
    "while IFS=$'\\t' read -r id version commit at place; do",
    '  [ -n "$id" ] || continue',
    '  if [ "$WANTED" = "$id" ] || [ "$WANTED" = "$version" ]; then',
    '    chosen="$id"',
    '  elif [ "${#WANTED}" -ge 7 ] && [[ "$commit" == "$WANTED"* ]]; then',
    '    chosen="$id"',
    "  fi",
    '  [ -z "$chosen" ] || break',
    'done <<<"$releases"',
    'if [ -z "$chosen" ]; then',
    `  echo "$NAME: $WANTED is not among the releases Cloudflare lists, so nothing was changed. The listed ones: bash $0 $ENVIRONMENT --list. For an older one, check out its commit and run deploy.sh." >&2`,
    "  exit 1",
    "fi",
    'if [ "$place" = running ]; then echo "$NAME: $(title) is what runs already: nothing was changed"; exit 0; fi',
    "",
    `echo "$NAME: going back to $(title). ${ROLLBACK_NOTE}"`,
    s.pages
      ? 'api POST "pages/projects/$NAME/deployments/$chosen/rollback" >/dev/null || { echo "$NAME: Cloudflare did not go back. What ran before still runs." >&2; exit 1; }'
      : `bash ${s.runner} "$ENVIRONMENT" rollback "$chosen" "\${ON[@]}" --message "${FILE_ROLLBACK}: back to $commit" --yes || { echo "$NAME: wrangler did not go back. What ran before still runs." >&2; exit 1; }`,
    `older="If a migration changed a table so that $(title) cannot use it, ${s.skill} says what to do: ${ROLLBACK_SECTION}."`,
    ...(s.domains
      ? [
          'for url in "${PAGES[@]}"; do',
          "  tries=0",
          '  until curl -fsS -o /dev/null --max-time 10 "$url" 2>/dev/null; do',
          "    tries=$((tries + 1))",
          '    [ "$tries" -lt 10 ] || { echo "$NAME: THE ROLLBACK FAILED: $(title) is deployed again and $url does not answer 2xx. $older" >&2; exit 1; }',
          "    sleep 3",
          "  done",
          '  echo "$NAME: $url answers"',
          "done",
        ]
      : []),
    s.domains
      ? '[ "${#PAGES[@]}" -gt 0 ] || echo "$NAME: the settings give it no domain here, so its health was not asked"'
      : `echo "$NAME: the settings give this ${what} no domain, so its health was not asked"`,
    'echo "$NAME: rolled back: $(title) is deployed again. $older"',
    ...(s.secrets && !s.pages
      ? [
          `echo "$NAME: a version holds its secrets too: one changed since has its old value again. Cloudflare changes no secret while an older version runs, so make the next deploy with: bash ${s.deploy} $ENVIRONMENT --no-secrets"`,
        ]
      : []),
  ];
}
