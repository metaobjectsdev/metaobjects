// The pause of a project: what deploy.sh and control.sh both have to know about it. It is an empty volume
// on the Docker host, so it is the same from any checkout, and a deploy and a reboot keep it.
import { CONTROL_PAUSE_SH } from "@metaobjectsdev/pack-delivery";

/** The volume's labels: when it began and who asked, and the services that were marked then. */
export const PAUSED_LABEL = "dev.metaobjects.paused";
export const HELD_LABEL = "dev.metaobjects.held";

/** Reads the pause. The script gives `name`, the project's, and `marked`, the services this release marks @pausable. */
export const PAUSE_SH: readonly string[] = `# A pause is an empty volume on the Docker host. Its labels say since when, by whom, and which services were marked then.
# It holds those and the ones this release marks. A Docker that does not answer ends the script: it is not "not paused".
pause_volume="$name-paused" paused="" held=""
read_pause() {
  local all
  paused="" held=""
  all="$(docker volume ls --quiet --filter "name=$pause_volume")" || { echo "$name: Docker does not say whether this project is paused" >&2; exit 1; }
  grep -Fxq -- "$pause_volume" <<<"$all" || return 0
  paused="$(docker volume inspect --format '{{index .Labels "${PAUSED_LABEL}"}}' "$pause_volume")"
  held="$marked $(docker volume inspect --format '{{index .Labels "${HELD_LABEL}"}}' "$pause_volume")"
}
is_held() { case " $held " in *" $1 "*) return 0 ;; esac; return 1; }`.split("\n").concat(CONTROL_PAUSE_SH);
