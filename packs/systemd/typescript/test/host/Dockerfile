# A Linux host whose PID 1 is systemd, for live.test.ts. It must never reach the machine's own
# terminals, devices or sessions: every unit that opens a console or manages seats or devices is
# masked, and the test gives the container no privilege, no host mount and its own cgroups.
# PostgreSQL 18 is installed, not running: the test starts a cluster in it, on a tmpfs, as the one
# a host already has (Debian trixie, as the official image is built on).
FROM postgres:18
ENTRYPOINT []
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends systemd systemd-sysv dbus dbus-user-session curl git python3 python3-psycopg2 sqlite3 \
 && rm -rf /var/lib/apt/lists/*
RUN ln -sf /dev/null /etc/systemd/system/getty.target \
 && for u in getty@ autovt@ serial-getty@ container-getty@ console-getty getty-static \
      systemd-logind systemd-udevd systemd-udev-trigger systemd-udev-settle systemd-vconsole-setup \
      systemd-ask-password-console systemd-ask-password-wall modprobe@ systemd-modules-load \
      systemd-remount-fs systemd-sysctl systemd-networkd systemd-resolved systemd-timesyncd; do \
      ln -sf /dev/null "/etc/systemd/system/$u.service"; done \
 && for u in systemd-udevd-control.socket systemd-udevd-kernel.socket systemd-ask-password-console.path \
      systemd-ask-password-wall.path sys-kernel-config.mount sys-kernel-debug.mount sys-kernel-tracing.mount \
      sys-fs-fuse-connections.mount dev-hugepages.mount dev-mqueue.mount ctrl-alt-del.target; do \
      ln -sf /dev/null "/etc/systemd/system/$u"; done \
 && systemctl set-default multi-user.target
# The account the api runs as, and the workstation's user, whose units run without a login.
RUN useradd --system beacon && useradd --create-home --home-dir /srv/keeper --uid 47011 keeper \
 && mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/keeper
# logind is masked, and it is what tells a user's service manager its runtime directory.
RUN mkdir /etc/systemd/system/user@.service.d \
 && printf '[Service]\nEnvironment=XDG_RUNTIME_DIR=/run/user/%%i\n' > /etc/systemd/system/user@.service.d/runtime.conf
STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd", "--show-status=false", "--log-target=null"]
