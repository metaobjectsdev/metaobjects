// What the settings add to an app's units beyond what the model says: private files systemd hands over, what the
// process may not do, limits, start order, repeating timers, and an app that runs in a directory of its own.
//
// Every one is off unless it is set, and nothing is passed on unread: a value or a combination that systemd would
// ignore or refuse is a problem that names the setting, when the files are written and not on the host.
import type { LoadPlan } from "@metaobjectsdev/pack-delivery";
import { credentialName, keyFiles } from "@metaobjectsdev/pack-delivery";
import {
  APP_SETTING_CATCH_UP_MISSED,
  APP_SETTING_ENVIRONMENT_FILE,
  APP_SETTING_LOAD_CREDENTIALS,
  APP_SETTING_LOCKDOWN,
  APP_SETTING_MEMORY_HIGH,
  APP_SETTING_MEMORY_MAX,
  APP_SETTING_PROTECTIONS,
  APP_SETTING_REPEAT_EVERY,
  APP_SETTING_REPEAT_FIRST_AFTER,
  APP_SETTING_RESTART_LIMIT_COUNT,
  APP_SETTING_RESTART_LIMIT_SECONDS,
  APP_SETTING_RESTART_SECONDS,
  APP_SETTING_START_AFTER,
  APP_SETTING_WORKING_DIRECTORY,
  DEFAULT_RESTART_LOADING_SECONDS,
  DEFAULT_RESTART_SECONDS,
  type Scope,
} from "./constants.js";

export interface ServiceSettings {
  /** The private files systemd hands over, by the name the app finds each under in `$CREDENTIALS_DIRECTORY`. */
  readonly credentials: readonly { readonly name: string; readonly path: string }[];
  /** `[Service]` lines that say what the process may not do, as `Directive=value`. */
  readonly protections: readonly string[];
  /** Whether those lines make directories read-only, so that a volume the app writes has to be named. */
  readonly readOnlySystem: boolean;
  readonly memory: readonly string[];
  /** Units of the same machine that are started first. */
  readonly startAfter: readonly string[];
  readonly restartSeconds?: number;
  readonly restartLimit?: { readonly count: number; readonly seconds: number };
  /** A job that repeats at an interval instead of on a `@schedule`. */
  readonly repeat?: { readonly every: string; readonly firstAfter: string };
  readonly catchUp: boolean;
  /** Where the app is, when it is not in a release directory of this pack's. */
  readonly directory?: string;
  readonly environmentFile?: string;
}

export interface ServiceSettingsInput {
  readonly setting: (key: string) => unknown;
  readonly invalid: (key: string, message: string) => void;
  readonly job: boolean;
  readonly scheduled: boolean;
  readonly image: boolean;
  readonly scope: Scope;
  readonly user?: string;
  /** Whether systemd starts any process of the app again when it ends. */
  readonly restarts: boolean;
  /** Whether only units are written, for a project that puts the app on the host itself. */
  readonly unitsOnly: boolean;
  readonly load?: LoadPlan;
  /** The directories the app has to reach: its own, and its volumes. */
  readonly installRoot: string;
  readonly volumes: readonly string[];
}

// ── what a protection may say ────────────────────────────────────────────────

interface Directive {
  readonly value: RegExp;
  /** What to give instead, for the message. */
  readonly give: string;
  /** It works in a user's own units too. systemd ignores the others there, or does not start the unit. */
  readonly user?: true;
  /** It may be given more than once: each line adds to the one before. */
  readonly repeats?: true;
}

const PATH = String.raw`/(?:[A-Za-z0-9_@.+-]+(?:/[A-Za-z0-9_@.+-]+)*)?`;
const many = (word: string, separator = " "): RegExp => new RegExp(`^~?(?:${word})(?:${separator}(?:${word}))*$`);
const plain = (word: string): RegExp => new RegExp(`^(?:${word})(?: (?:${word}))*$`);

const YES_NO = { value: /^(yes|no)$/, give: "yes or no" } as const;
const CAPABILITY =
  "CAP_(?:AUDIT_CONTROL|AUDIT_READ|AUDIT_WRITE|BLOCK_SUSPEND|BPF|CHECKPOINT_RESTORE|CHOWN|DAC_OVERRIDE|DAC_READ_SEARCH|FOWNER|FSETID|IPC_LOCK|IPC_OWNER|KILL|LEASE|LINUX_IMMUTABLE|MAC_ADMIN|MAC_OVERRIDE|MKNOD|NET_ADMIN|NET_BIND_SERVICE|NET_BROADCAST|NET_RAW|PERFMON|SETFCAP|SETGID|SETPCAP|SETUID|SYS_ADMIN|SYS_BOOT|SYS_CHROOT|SYS_MODULE|SYS_NICE|SYS_PACCT|SYS_PTRACE|SYS_RAWIO|SYS_RESOURCE|SYS_TIME|SYS_TTY_CONFIG|SYSLOG|WAKE_ALARM)";
const FAMILY = "AF_(?:ALG|BLUETOOTH|CAN|INET|INET6|KEY|NETLINK|PACKET|TIPC|UNIX|VSOCK|XDP)";
// systemd starts a unit that names a group it does not know, and leaves that group out.
const CALLS =
  "@(?:aio|basic-io|chown|clock|cpu-emulation|debug|default|file-system|io-event|ipc|keyring|memlock|module|mount|network-io|obsolete|privileged|process|raw-io|reboot|resources|setuid|signal|swap|sync|system-service|timer)";
const ADDRESS = String.raw`any|localhost|link-local|multicast|(?:\d{1,3}\.){3}\d{1,3}(?:/(?:[12]?\d|3[0-2]))?|[0-9a-f]*:[0-9a-f:]+(?:/(?:\d{1,2}|1[01]\d|12[0-8]))?`;
const PATHS = { value: plain(`-?${PATH}`), give: "directories or files from the root, with spaces between", repeats: true } as const;
const BINDS = { value: plain(`-?${PATH}(?::${PATH})?`), give: 'directories from the root, each alone or as "<on the host>:<as the app sees it>"', repeats: true } as const;
const OWN_DIRECTORY = { value: plain("[A-Za-z0-9_][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_][A-Za-z0-9_.-]*)*"), give: 'a name without a "/" in front', user: true, repeats: true } as const;
const CEILING = { value: /^(\d+(:\d+)?|infinity)$/, give: "a whole number, or infinity", user: true } as const;
const ADDRESSES = { value: plain(ADDRESS), give: "any, localhost or addresses such as 10.0.0.0/8", repeats: true } as const;

/** The protections and limits a unit may be given: every one in systemd 247, so that none is ignored by a host's. */
const DIRECTIVES: Readonly<Record<string, Directive>> = {
  AmbientCapabilities: { value: plain(CAPABILITY), give: "capabilities such as CAP_NET_BIND_SERVICE", repeats: true },
  BindPaths: BINDS,
  BindReadOnlyPaths: BINDS,
  CPUQuota: { value: /^[1-9]\d*%$/, give: "a share of one processor, such as 50%" },
  CacheDirectory: OWN_DIRECTORY,
  CapabilityBoundingSet: { value: new RegExp(`^$|${many(CAPABILITY).source}`), give: "nothing at all, or capabilities such as CAP_NET_BIND_SERVICE", repeats: true },
  DeviceAllow: { value: /^(\/dev\/[A-Za-z0-9_/-]+|char-[a-z0-9_*-]+|block-[a-z0-9_*-]+)( r?w?m?)?$/, give: "a device and what is allowed, such as /dev/ttyS0 rw", repeats: true },
  DevicePolicy: { value: /^(auto|closed|strict)$/, give: "auto, closed or strict" },
  IPAddressAllow: ADDRESSES,
  IPAddressDeny: ADDRESSES,
  InaccessiblePaths: PATHS,
  KeyringMode: { value: /^(inherit|private|shared)$/, give: "inherit, private or shared" },
  LimitCORE: CEILING,
  LimitNOFILE: CEILING,
  LimitNPROC: CEILING,
  LockPersonality: { ...YES_NO, user: true },
  LogsDirectory: OWN_DIRECTORY,
  MemoryDenyWriteExecute: { ...YES_NO, user: true },
  NoNewPrivileges: { value: /^yes$/, give: "yes: systemd sets it for the other protections, whatever a unit says", user: true },
  PrivateDevices: YES_NO,
  PrivateMounts: YES_NO,
  PrivateNetwork: YES_NO,
  PrivateTmp: YES_NO,
  PrivateUsers: YES_NO,
  ProcSubset: { value: /^(all|pid)$/, give: "all or pid" },
  ProtectClock: YES_NO,
  ProtectControlGroups: YES_NO,
  ProtectHome: { value: /^(yes|no|read-only|tmpfs)$/, give: "yes, no, read-only or tmpfs" },
  ProtectHostname: YES_NO,
  ProtectKernelLogs: YES_NO,
  ProtectKernelModules: YES_NO,
  ProtectKernelTunables: YES_NO,
  ProtectProc: { value: /^(default|noaccess|invisible|ptraceable)$/, give: "default, noaccess, invisible or ptraceable" },
  ProtectSystem: { value: /^(yes|no|full|strict)$/, give: "yes, no, full or strict" },
  ReadOnlyPaths: PATHS,
  ReadWritePaths: PATHS,
  RemoveIPC: YES_NO,
  RestrictAddressFamilies: { value: many(FAMILY), give: "address families such as AF_UNIX AF_INET", user: true, repeats: true },
  RestrictNamespaces: { value: new RegExp(`^(yes|no)$|${many("cgroup|ipc|net|mnt|pid|user|uts").source}`), give: "yes, no, or kinds such as user mnt", user: true },
  RestrictRealtime: { ...YES_NO, user: true },
  RestrictSUIDSGID: { ...YES_NO, user: true },
  RuntimeDirectory: OWN_DIRECTORY,
  StateDirectory: OWN_DIRECTORY,
  SystemCallArchitectures: { value: /^native$/, give: "native", user: true },
  SystemCallErrorNumber: { value: /^(EPERM|EACCES|ENOSYS)$/, give: "EPERM, EACCES or ENOSYS", user: true },
  SystemCallFilter: { value: many(CALLS), give: "systemd's own groups, such as @system-service or ~@privileged @resources", user: true, repeats: true },
  TasksMax: { value: /^([1-9]\d*|[1-9]\d?%|100%|infinity)$/, give: "a whole number, a share such as 10%, or infinity", user: true },
  TemporaryFileSystem: { value: plain(`${PATH}(?::ro)?`), give: 'directories from the root, each alone or with ":ro" behind it', repeats: true },
  UMask: { value: /^0?[0-7]{3}$/, give: "a mask such as 0077", user: true },
};

/** What `"lockdown": true` writes. Left out because common apps need it: writing and then running memory (Node, Java), and a full /proc. */
const LOCKDOWN: readonly (readonly [string, string])[] = [
  ["NoNewPrivileges", "yes"],
  ["CapabilityBoundingSet", ""],
  ["ProtectSystem", "strict"],
  ["ProtectHome", "yes"],
  ["PrivateTmp", "yes"],
  ["PrivateDevices", "yes"],
  ["ProtectProc", "invisible"],
  ["ProtectHostname", "yes"],
  ["ProtectClock", "yes"],
  ["ProtectKernelTunables", "yes"],
  ["ProtectKernelModules", "yes"],
  ["ProtectKernelLogs", "yes"],
  ["ProtectControlGroups", "yes"],
  ["RestrictAddressFamilies", "AF_UNIX AF_INET AF_INET6 AF_NETLINK"],
  ["RestrictNamespaces", "yes"],
  ["RestrictRealtime", "yes"],
  ["RestrictSUIDSGID", "yes"],
  ["LockPersonality", "yes"],
  ["SystemCallArchitectures", "native"],
  ["SystemCallFilter", "@system-service"],
  ["SystemCallErrorNumber", "EPERM"],
];

/** systemd sets these for the account it makes itself, and ignores a "no". */
const DYNAMIC_USER_KEEPS: readonly string[] = ["PrivateTmp", "ProtectHome", "ProtectSystem", "RemoveIPC", "RestrictSUIDSGID"];

// ── the other values ─────────────────────────────────────────────────────────

const FROM_ROOT = /^(\/[A-Za-z0-9_.@+-]+)+$/;
const FROM_HOME = /^~(\/[A-Za-z0-9_.@+-]+)+$/;
const CREDENTIAL = /^[A-Za-z0-9_.-]+$/;
const UNIT = /^[A-Za-z0-9][A-Za-z0-9:_.@-]*\.(service|socket|target|mount|path)$/;
const SPAN = /^([1-9]\d*)(s|min|h|d)$/;
const SIZE = /^([1-9]\d*)([KMGT])$/;
const SHARE = /^([1-9]\d?|100)%$/;
const BYTES: Readonly<Record<string, number>> = { K: 2 ** 10, M: 2 ** 20, G: 2 ** 30, T: 2 ** 40 };

const isPath = (path: string, scope: Scope): boolean => (FROM_ROOT.test(path) || (scope === "user" && FROM_HOME.test(path))) && !path.split("/").some((p) => p === "." || p === "..");
/** What `ProtectHome=` hides. */
const inHome = (path: string): boolean => /^\/(home|root|run\/user)(\/|$)/.test(path);
const words = (text: string): string[] => text.split(/\s+/).filter((w) => w !== "");

const IMAGE_ONLY_CLIENT = "the unit of a build.image only runs the docker client, so it would not reach the app. Leave it out for this app";

export function serviceSettings(input: ServiceSettingsInput): ServiceSettings {
  const { invalid, image, scope, job } = input;
  const user = scope === "user";
  /** A text, or undefined when it is not set: an empty one switches off what a purpose sets for all its apps. */
  const text = (key: string, give: string): string | undefined => {
    const value = input.setting(key);
    if (value === undefined || value === "") return undefined;
    if (typeof value === "string") return value.trim();
    invalid(key, `give ${give}, as a text`);
    return undefined;
  };
  const on = (key: string): boolean => {
    const value = input.setting(key);
    if (value !== undefined && typeof value !== "boolean") invalid(key, "give true or false");
    return value === true;
  };
  const whole = (key: string): number | undefined => {
    const value = input.setting(key);
    if (value === undefined || value === "") return undefined;
    if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
    invalid(key, "give a whole number, 1 or more");
    return undefined;
  };
  const span = (key: string): string | undefined => {
    const value = text(key, 'a time such as "15min"');
    if (value === undefined || SPAN.test(value)) return value;
    invalid(key, 'give a whole number with s, min, h or d behind it, such as "15min"');
    return undefined;
  };

  return {
    credentials: credentials(),
    ...protections(),
    memory: memory(),
    startAfter: startAfter(),
    ...restart(),
    ...repeat(),
    ...inPlace(),
  };

  function credentials(): ServiceSettings["credentials"] {
    const key = APP_SETTING_LOAD_CREDENTIALS;
    const value = text(key, '"<name>:<file on the host>"');
    if (value === undefined) return [];
    if (image) {
      invalid(key, IMAGE_ONLY_CLIENT);
      return [];
    }
    const taken = new Set(user ? [] : keyFiles(input.load).map((f) => credentialName(f.store)));
    return words(value).flatMap((word) => {
      const at = word.indexOf(":");
      const name = word.slice(0, Math.max(at, 0));
      const path = word.slice(at + 1);
      if (!CREDENTIAL.test(name) || /^\.+$/.test(name) || !isPath(path, scope)) {
        invalid(key, `"${word}" is not "<name>:<file on the host>", such as "store.json:/etc/shop/store.json" (several have spaces between)`);
        return [];
      }
      if (taken.has(name)) {
        invalid(key, `"${name}" is given twice${name.startsWith("keys-") ? ", or is the name of a key store's own file" : ""}, and systemd would hand over one of them`);
        return [];
      }
      taken.add(name);
      return [{ name, path }];
    });
  }

  function protections(): Pick<ServiceSettings, "protections" | "readOnlySystem"> {
    const key = APP_SETTING_PROTECTIONS;
    const none = { protections: [], readOnlySystem: false };
    const locked = on(APP_SETTING_LOCKDOWN);
    const stated = text(key, '"<Directive>=<value>; ..."');
    if (image) {
      if (locked) invalid(APP_SETTING_LOCKDOWN, IMAGE_ONLY_CLIENT);
      if (stated !== undefined) invalid(key, IMAGE_ONLY_CLIENT);
      return none;
    }
    if (locked && user) {
      invalid(APP_SETTING_LOCKDOWN, `a user's own units cannot be locked down: systemd ignores most of it there, or does not start them. Use scope "system", or name what does work in ${key}: ${Object.keys(DIRECTIVES).filter((d) => DIRECTIVES[d]!.user).join(", ")}`);
      return none;
    }
    const own: (readonly [string, string])[] = [];
    for (const entry of (stated ?? "").split(";").map((e) => e.trim())) {
      if (entry === "") continue;
      const at = entry.indexOf("=");
      const name = at < 0 ? entry : entry.slice(0, at).trim();
      const value = at < 0 ? "" : words(entry.slice(at + 1)).join(" ");
      const directive = Object.hasOwn(DIRECTIVES, name) ? DIRECTIVES[name] : undefined;
      if (at < 0 || directive === undefined) invalid(key, `"${name}" is not a protection this pack writes. It writes ${Object.keys(DIRECTIVES).join(", ")}, each as "<Directive>=<value>" with ";" between`);
      else if (!directive.value.test(value)) invalid(key, `${name}=${value} is not one systemd would keep: give ${directive.give}`);
      else if (user && directive.user === undefined) invalid(key, `${name} does not work in a user's own units: systemd ignores it there, or does not start them. Use scope "system", or leave it out`);
      else if (directive.repeats === undefined && own.some(([n]) => n === name)) invalid(key, `${name} is given twice, and systemd would keep the last one only`);
      else own.push([name, value]);
    }
    const lines = [...(locked ? LOCKDOWN.filter(([n]) => !own.some(([o]) => o === n)) : []), ...own];
    const last = (name: string): string | undefined => lines.filter(([n]) => n === name).at(-1)?.[1];
    const all = (name: string): string[] => lines.filter(([n]) => n === name).flatMap(([, v]) => words(v));
    const blame = stated === undefined ? APP_SETTING_LOCKDOWN : key;

    if (!user && input.user === undefined) {
      for (const name of DYNAMIC_USER_KEEPS) {
        if (own.some(([n, v]) => n === name && v === "no")) invalid(key, `${name}=no is ignored for an app with no "user" setting: systemd makes an account for it, and protects it so. Name the account the app runs as, or leave it out`);
      }
    }
    if (last("SystemCallErrorNumber") !== undefined && last("SystemCallFilter") === undefined) invalid(key, "SystemCallErrorNumber has no effect without a SystemCallFilter");
    if (last("IPAddressAllow") !== undefined && last("IPAddressDeny") === undefined) invalid(key, "IPAddressAllow has no effect without an IPAddressDeny, such as IPAddressDeny=any");
    const ambient = all("AmbientCapabilities");
    if (ambient.length > 0 && last("CapabilityBoundingSet") !== undefined) {
      const bound = all("CapabilityBoundingSet");
      const kept = (c: string): boolean => (bound[0]?.startsWith("~") === true ? !bound.some((b) => b.replace("~", "") === c) : bound.includes(c));
      const lost = ambient.filter((c) => !kept(c));
      if (lost.length > 0) invalid(key, `AmbientCapabilities gives ${lost.join(", ")}, which CapabilityBoundingSet does not allow, so systemd would not start the app: name the same ones in both`);
    }
    const hides = last("ProtectHome");
    const stands = input.setting(APP_SETTING_WORKING_DIRECTORY);
    const needed = [typeof stands === "string" && stands !== "" ? stands : input.installRoot, ...input.volumes];
    if (last("PrivateTmp") === "yes" || (!user && input.user === undefined)) {
      for (const path of needed) {
        if (lines.length > 0 && /^\/(var\/)?tmp(\/|$)/.test(path)) invalid(blame, `PrivateTmp=yes gives the app a /tmp of its own, so it could not see ${path}, where it is or keeps its files: use another directory`);
      }
    }
    if (hides === "yes" || hides === "tmpfs") {
      for (const path of needed) {
        if (inHome(path)) invalid(blame, `ProtectHome=${hides} hides ${path}, where the app is or keeps its files, so it could not start: add ProtectHome=read-only to ${key}`);
      }
    }
    const readOnly = (name: string): boolean => ![undefined, "no"].includes(last(name));
    const readOnlySystem = readOnly("ProtectSystem") || readOnly("ProtectHome");
    if (own.some(([n]) => n === "ReadWritePaths") && !readOnlySystem && last("ReadOnlyPaths") === undefined && input.user !== undefined) {
      invalid(key, "ReadWritePaths has no effect while nothing is read-only: add ProtectSystem=strict, or leave it out");
    }
    return { protections: lines.map(([n, v]) => `${n}=${v}`), readOnlySystem };
  }

  function memory(): string[] {
    const sizes = ([APP_SETTING_MEMORY_HIGH, APP_SETTING_MEMORY_MAX] as const).map((key) => {
      const value = text(key, 'a size such as "512M"');
      if (value === undefined) return undefined;
      if (image) invalid(key, IMAGE_ONLY_CLIENT);
      else if (!SIZE.test(value) && !SHARE.test(value)) invalid(key, 'give a size with K, M, G or T behind it, such as "512M", or a share of the host\'s memory, such as "25%"');
      else return value;
      return undefined;
    });
    const [high, max] = sizes;
    const bytes = (value: string | undefined): number | undefined => {
      const size = SIZE.exec(value ?? "");
      return size === null ? undefined : Number(size[1]) * BYTES[size[2]!]!;
    };
    const [slow, most] = [bytes(high), bytes(max)];
    if (slow !== undefined && most !== undefined && slow >= most) invalid(APP_SETTING_MEMORY_HIGH, `it is not below ${APP_SETTING_MEMORY_MAX} (${max}), where the app is ended, so it would never slow the app down`);
    return [...(high === undefined ? [] : [`MemoryHigh=${high}`]), ...(max === undefined ? [] : [`MemoryMax=${max}`])];
  }

  function startAfter(): string[] {
    const key = APP_SETTING_START_AFTER;
    const value = text(key, 'units of the host such as "postgresql.service"');
    if (value === undefined) return [];
    if (user) {
      invalid(key, 'a user\'s own units cannot wait for the machine\'s: systemd ignores the order. Use scope "system", or leave it out');
      return [];
    }
    const units = words(value);
    for (const unit of units) if (!UNIT.test(unit)) invalid(key, `"${unit}" is not the whole name of a unit, such as "postgresql.service" (several have spaces between)`);
    return units;
  }

  function restart(): Pick<ServiceSettings, "restartSeconds" | "restartLimit"> {
    const keys = [APP_SETTING_RESTART_SECONDS, APP_SETTING_RESTART_LIMIT_COUNT, APP_SETTING_RESTART_LIMIT_SECONDS] as const;
    const [pause, count, seconds] = keys.map(whole);
    if (!input.restarts) {
      for (const [i, value] of [pause, count, seconds].entries()) if (value !== undefined) invalid(keys[i]!, "it has no effect: systemd starts no process of this app again when it ends. Set @restart in the model, or leave it out");
      return {};
    }
    if (count !== undefined && seconds === undefined) invalid(keys[1], `it needs ${keys[2]} beside it: the time in which so many starts are too many`);
    if (seconds !== undefined && count === undefined) invalid(keys[2], `it needs ${keys[1]} beside it: how many starts are too many in that time`);
    const between = pause ?? (input.load === undefined ? DEFAULT_RESTART_SECONDS : DEFAULT_RESTART_LOADING_SECONDS);
    if (count !== undefined && seconds !== undefined && count * between >= seconds) {
      invalid(keys[1], `it would never be reached: with ${between} seconds between two starts, ${count} starts take ${count * between} seconds, and ${keys[2]} is ${seconds}. Give more than ${count * between} there`);
    }
    return {
      ...(pause === undefined ? {} : { restartSeconds: pause }),
      ...(count === undefined || seconds === undefined ? {} : { restartLimit: { count, seconds } }),
    };
  }

  function repeat(): Pick<ServiceSettings, "repeat" | "catchUp"> {
    const every = span(APP_SETTING_REPEAT_EVERY);
    const firstAfter = span(APP_SETTING_REPEAT_FIRST_AFTER);
    const catchUp = on(APP_SETTING_CATCH_UP_MISSED);
    if (every !== undefined && !job) invalid(APP_SETTING_REPEAT_EVERY, "only an app.job is started again and again: a service runs all the time");
    else if (every !== undefined && input.scheduled) invalid(APP_SETTING_REPEAT_EVERY, "the job has a @schedule in the model, which says when it runs. Take one of the two out");
    if (firstAfter !== undefined && every === undefined) invalid(APP_SETTING_REPEAT_FIRST_AFTER, `it needs ${APP_SETTING_REPEAT_EVERY} beside it`);
    if (catchUp && !job) invalid(APP_SETTING_CATCH_UP_MISSED, "only an app.job with a @schedule has runs to miss");
    else if (catchUp && !input.scheduled) {
      invalid(APP_SETTING_CATCH_UP_MISSED, `the job has no @schedule, so no run is missed: systemd ignores it${every === undefined ? "" : `, and a job with ${APP_SETTING_REPEAT_EVERY} runs again soon after the host starts`}`);
    }
    return { catchUp, ...(every === undefined ? {} : { repeat: { every, firstAfter: firstAfter ?? every } }) };
  }

  function inPlace(): Pick<ServiceSettings, "directory" | "environmentFile"> {
    const read = (key: string, give: string): string | undefined => {
      const value = text(key, give)?.replace(/(?<=.)\/+$/, "");
      if (value === undefined) return undefined;
      if (!input.unitsOnly) invalid(key, 'deploy.sh keeps each release and its settings file in directories of its own, so this is only for a project that puts the app there itself: systemdFiles({ write: "units" }) or "job-units"');
      else if (!isPath(value, scope)) invalid(key, `give ${give} from the root${user ? ", or under ~/" : ""}, spelled with letters, digits, ".", "_", "@", "+" and "-"`);
      else return value;
      return undefined;
    };
    const directory = read(APP_SETTING_WORKING_DIRECTORY, "a directory");
    const environmentFile = read(APP_SETTING_ENVIRONMENT_FILE, "a file");
    return { ...(directory === undefined ? {} : { directory }), ...(environmentFile === undefined ? {} : { environmentFile }) };
  }
}
