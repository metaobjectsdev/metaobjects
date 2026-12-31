package com.metaobjects.timers;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.function.LongSupplier;
import java.util.function.UnaryOperator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Framework-neutral answering code for {@code metaobjects::timers}: constant-time
 * {@code timers.read} key guard (read by env var name only), five validated filters,
 * non-resetting queries, and compact text (default) / JSON formatting matching TypeScript.
 */
public final class TimersEndpoint {

    public static final String ROUTE_PATH = "/timers";
    public static final String READ_PERMISSION = "timers.read";
    public static final String TEXT_CONTENT_TYPE = "text/plain; charset=utf-8";
    public static final String JSON_CONTENT_TYPE = "application/json; charset=utf-8";
    public static final String ENVELOPE_CONTENT_TYPE = "application/vnd.metaobjects.timers+json; charset=utf-8";
    public static final int DEFAULT_TOP = 50;

    private static final String ENVELOPE_MEDIA_TYPE = "application/vnd.metaobjects.timers+json";

    private static final long MAX_SAFE_INT = 9_007_199_254_740_991L;
    private static final Set<String> KNOWN_FIELDS = Set.of("includeZero", "slowerThanMs", "minCalls", "changedSince", "top");
    private static final Pattern NUMBER_RE = Pattern.compile("^-?(?:0|[1-9]\\d*)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?$");
    private static final Pattern UINT_RE = Pattern.compile("^\\d+$");
    private static final Pattern POS_INT_RE = Pattern.compile("^[1-9]\\d*$");
    private static final Pattern CLOCK_RE = Pattern.compile("^([01]\\d|2[0-3]):([0-5]\\d)(?::([0-5]\\d))?$");
    private static final Pattern BEARER_RE = Pattern.compile("^Bearer[ \\t]+(.+)$", Pattern.CASE_INSENSITIVE);
    private static final Pattern Q_RE = Pattern.compile("^q=([01](?:\\.\\d+)?)$", Pattern.CASE_INSENSITIVE);
    private static final Pattern TIMESTAMP_RE = Pattern.compile(
        "^(\\d{4})-(\\d{2})-(\\d{2})(?:[T ]([01]\\d|2[0-3]):([0-5]\\d)(?::([0-5]\\d)(?:\\.(\\d{1,9}))?)?(?:([Z])|([+-])([01]\\d|2[0-3]):?([0-5]\\d))?)?$",
        Pattern.CASE_INSENSITIVE);

    private static final SecureRandom RNG = new SecureRandom();
    private static final Map<TimerRegistry, String> COPY_IDS = Collections.synchronizedMap(new WeakHashMap<>());

    private TimersEndpoint() {}

    public record KnownTimer(String name, String kind) {}
    public record TimerRow(String name, String kind, long calls, long failed, double totalMs, double p50Ms, double p95Ms, double maxMs) {}
    public record QueryError(String error, String field, String expected) {
        public String toJson() {
            StringBuilder sb = new StringBuilder("{\"error\":").append(jsonStr(error)).append(",\"field\":").append(jsonStr(field));
            if (expected != null) sb.append(",\"expected\":").append(jsonStr(expected));
            return sb.append('}').toString();
        }
    }
    public record ParsedQuestion(boolean includeZero, Double slowerThanMs, Long minCalls, Long changedSinceMs, int top) {}
    public record ParseResult(ParsedQuestion question, QueryError error) {
        public boolean ok() { return error == null; }
    }
    public record QueryResult(
        List<TimerRow> rows, long[] shares, long totalWithCalls, long totalMatching, long totalRows,
        long startedAt, String copyId, ParsedQuestion question
    ) {}
    public record Options(TimerRegistry registry, List<KnownTimer> known, String copyId, LongSupplier now) {
        public static Options defaults() { return new Options(CallTimers.DEFAULT, List.of(), null, System::currentTimeMillis); }
    }
    public record Outcome(int status, String contentType, String body) {
        public boolean isNotFound() { return status == 404; }
    }
    public enum ResponseFormat { TEXT, JSON, ENVELOPE }

    /** Constant-time guard for {@code timers.read}; reads secret by env var name only and never logs it. */
    public static final class Guard {
        private final byte[] expectedDigest;
        private final byte[] salt;
        private final boolean enabled;

        private Guard(String secret) {
            this.enabled = secret != null && !secret.isEmpty();
            this.salt = new byte[16];
            RNG.nextBytes(this.salt);
            this.expectedDigest = this.enabled ? sha256(this.salt, secret) : null;
        }

        public boolean enabled() { return enabled; }

        public boolean verifyKey(String presented) {
            if (!enabled) return false;
            String candidate = presented != null ? presented : "";
            boolean matched = MessageDigest.isEqual(expectedDigest, sha256(salt, candidate));
            return !candidate.isEmpty() && matched;
        }

        public boolean verifyHeader(String authorization) {
            if (authorization == null) return verifyKey(null);
            Matcher m = BEARER_RE.matcher(authorization);
            return verifyKey(m.matches() ? m.group(1) : null);
        }

        public boolean verifyHeaders(List<String> authorizations) {
            return authorizations != null && authorizations.size() == 1 && verifyHeader(authorizations.get(0));
        }

        @Override public String toString() { return "TimersGuard[enabled=" + enabled + "]"; }

        private static byte[] sha256(byte[] salt, String value) {
            try {
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                md.update(salt);
                md.update(value.getBytes(StandardCharsets.UTF_8));
                return md.digest();
            } catch (NoSuchAlgorithmException e) {
                throw new IllegalStateException(e);
            }
        }
    }

    public static Guard createGuard(String keyEnv) { return createGuard(keyEnv, System::getenv); }

    public static Guard createGuard(String keyEnv, UnaryOperator<String> env) {
        if (keyEnv == null || keyEnv.isBlank() || env == null) return new Guard(null);
        String raw = env.apply(keyEnv);
        return new Guard(raw != null && !raw.isEmpty() ? raw : null);
    }

    public static ParseResult parseQuery(String rawQuery, long nowMs) {
        Map<String, List<String>> params = decodeQuery(rawQuery);
        boolean includeZero = false;
        Double slowerThanMs = null;
        Long minCalls = null;
        Long changedSinceMs = null;
        int top = DEFAULT_TOP;
        for (Map.Entry<String, List<String>> entry : params.entrySet()) {
            String key = entry.getKey();
            if (!KNOWN_FIELDS.contains(key)) return new ParseResult(null, new QueryError("invalid_filter_field", key, null));
            List<String> vals = entry.getValue();
            if (vals.size() > 1) return bad(key, "single value");
            String raw = vals.get(0);
            switch (key) {
                case "includeZero" -> {
                    if ("true".equals(raw)) includeZero = true;
                    else if ("false".equals(raw)) includeZero = false;
                    else return bad(key, "boolean (true or false)");
                }
                case "slowerThanMs" -> {
                    if (!NUMBER_RE.matcher(raw).matches()) return bad(key, "non-negative number (milliseconds)");
                    double v = Double.parseDouble(raw);
                    if (!Double.isFinite(v) || v < 0.0) return bad(key, "non-negative number (milliseconds)");
                    slowerThanMs = v;
                }
                case "minCalls" -> {
                    if (!UINT_RE.matcher(raw).matches()) return bad(key, "non-negative integer");
                    long v;
                    try { v = Long.parseLong(raw); } catch (NumberFormatException e) { return bad(key, "non-negative integer"); }
                    if (v < 0 || v > MAX_SAFE_INT) return bad(key, "non-negative integer");
                    minCalls = v;
                }
                case "changedSince" -> {
                    Long ms = parseChangedSince(raw, nowMs);
                    if (ms == null) return bad(key, "ISO-8601 timestamp or UTC time (HH:MM)");
                    changedSinceMs = ms;
                }
                case "top" -> {
                    if (!POS_INT_RE.matcher(raw).matches()) return bad(key, "positive integer");
                    long v;
                    try { v = Long.parseLong(raw); } catch (NumberFormatException e) { return bad(key, "positive integer"); }
                    if (v < 1 || v > Integer.MAX_VALUE) return bad(key, "positive integer");
                    top = (int) v;
                }
            }
        }
        return new ParseResult(new ParsedQuestion(includeZero, slowerThanMs, minCalls, changedSinceMs, top), null);
    }

    public static QueryResult query(ParsedQuestion q, Options opts) {
        TimerRegistry reg = opts != null && opts.registry() != null ? opts.registry() : CallTimers.DEFAULT;
        List<TimerRegistry.SnapshotRow> snap = reg.snapshot();
        double grandTotalMs = 0.0;
        long totalWithCalls = 0;
        Set<String> seen = new HashSet<>();
        List<TimerRegistry.SnapshotRow> all = new ArrayList<>(snap.size());
        for (TimerRegistry.SnapshotRow r : snap) {
            grandTotalMs += r.totalMs();
            if (r.calls() > 0) totalWithCalls++;
            seen.add(r.name() + '\0' + r.kind());
            all.add(r);
        }
        if (opts != null && opts.known() != null) {
            for (KnownTimer k : opts.known()) {
                if (seen.add(k.name() + '\0' + k.kind())) {
                    all.add(new TimerRegistry.SnapshotRow(k.name(), k.kind(), 0, 0, 0, 0, 0, 0, 0, 0, new long[0], 0));
                }
            }
        }
        List<TimerRegistry.SnapshotRow> filtered = new ArrayList<>();
        for (TimerRegistry.SnapshotRow r : all) {
            if ((q.includeZero() || r.calls() > 0)
                && (q.slowerThanMs() == null || r.p95Ms() > q.slowerThanMs())
                && (q.minCalls() == null || r.calls() >= q.minCalls())
                && (q.changedSinceMs() == null || r.lastChangedAt() >= q.changedSinceMs())) {
                filtered.add(r);
            }
        }
        filtered.sort(Comparator
            .comparingDouble(TimerRegistry.SnapshotRow::totalMs).reversed()
            .thenComparing(Comparator.comparingLong(TimerRegistry.SnapshotRow::calls).reversed())
            .thenComparing(TimerRegistry.SnapshotRow::name)
            .thenComparing(TimerRegistry.SnapshotRow::kind));
        int take = Math.min(q.top(), filtered.size());
        List<TimerRow> rows = new ArrayList<>(take);
        long[] shares = new long[take];
        for (int i = 0; i < take; i++) {
            TimerRegistry.SnapshotRow r = filtered.get(i);
            rows.add(new TimerRow(r.name(), r.kind(), r.calls(), r.failed(), r.totalMs(), r.p50Ms(), r.p95Ms(), r.maxMs()));
            shares[i] = grandTotalMs > 0.0 ? Math.round((r.totalMs() / grandTotalMs) * 100.0) : 0L;
        }
        return new QueryResult(rows, shares, totalWithCalls, filtered.size(), all.size(), reg.startedAt(),
            copyIdOf(reg, opts != null ? opts.copyId() : null), q);
    }

    public static ResponseFormat negotiateFormat(String accept) {
        if (accept == null || accept.isBlank()) return ResponseFormat.TEXT;
        double envelopeQ = -1.0, jsonQ = -1.0, textQ = -1.0;
        for (String part : accept.split(",")) {
            String[] pieces = part.trim().split(";");
            String media = pieces.length > 0 ? pieces[0].trim().toLowerCase(Locale.ROOT) : "";
            double q = 1.0;
            for (int i = 1; i < pieces.length; i++) {
                Matcher m = Q_RE.matcher(pieces[i].trim());
                if (m.matches()) q = Double.parseDouble(m.group(1));
            }
            if (ENVELOPE_MEDIA_TYPE.equals(media) && q > envelopeQ) envelopeQ = q;
            else if ("application/json".equals(media) && q > jsonQ) jsonQ = q;
            else if ("text/plain".equals(media) && q > textQ) textQ = q;
        }
        if (envelopeQ > 0.0 && envelopeQ >= jsonQ && envelopeQ >= textQ) return ResponseFormat.ENVELOPE;
        if (jsonQ > 0.0 && jsonQ >= textQ) return ResponseFormat.JSON;
        return ResponseFormat.TEXT;
    }

    public static boolean wantsJson(String accept) {
        if (accept == null || accept.isBlank()) return false;
        double jsonQ = -1.0, textQ = -1.0;
        for (String part : accept.split(",")) {
            String[] pieces = part.trim().split(";");
            String media = pieces.length > 0 ? pieces[0].trim().toLowerCase(Locale.ROOT) : "";
            double q = 1.0;
            for (int i = 1; i < pieces.length; i++) {
                Matcher m = Q_RE.matcher(pieces[i].trim());
                if (m.matches()) q = Double.parseDouble(m.group(1));
            }
            if ("application/json".equals(media) && q > jsonQ) jsonQ = q;
            else if ("text/plain".equals(media) && q > textQ) textQ = q;
        }
        return jsonQ > 0.0 && jsonQ >= textQ;
    }

    public static String formatText(QueryResult res, long nowMs) {
        String totalPart = res.question().includeZero() ? fmtCount(res.totalRows()) : fmtCount(res.totalWithCalls()) + " with calls";
        StringBuilder sb = new StringBuilder();
        sb.append("timers[").append(fmtCount(res.rows().size())).append(" of ").append(totalPart)
          .append("]{name,kind,calls,failed,p50ms,p95ms,share}:\n");
        for (int i = 0; i < res.rows().size(); i++) {
            TimerRow r = res.rows().get(i);
            sb.append("  ").append(fmtCell(r.name())).append(',').append(fmtCell(r.kind())).append(',')
              .append(r.calls()).append(',').append(r.failed()).append(',')
              .append(fmtMs(r.p50Ms())).append(',').append(fmtMs(r.p95Ms())).append(',').append(res.shares()[i]).append("%\n");
        }
        OffsetDateTime s = Instant.ofEpochMilli(res.startedAt()).atOffset(ZoneOffset.UTC);
        long nextTop = res.question().top() < DEFAULT_TOP ? DEFAULT_TOP : (long) res.question().top() * 2L;
        OffsetDateTime h = Instant.ofEpochMilli(Math.max(res.startedAt(), nowMs - 5 * 60_000L)).atOffset(ZoneOffset.UTC);
        sb.append(String.format(Locale.ROOT, "since: %04d-%02d-%02d %02d:%02d (process start)   copy: %s\n",
            s.getYear(), s.getMonthValue(), s.getDayOfMonth(), s.getHour(), s.getMinute(), res.copyId()));
        sb.append(String.format(Locale.ROOT, "more: top=%d \u00b7 slowerThanMs=500 \u00b7 changedSince=%02d:%02d\n",
            nextTop, h.getHour(), h.getMinute()));
        return sb.toString();
    }

    public static String formatJson(QueryResult res) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < res.rows().size(); i++) {
            if (i > 0) sb.append(',');
            TimerRow r = res.rows().get(i);
            sb.append("{\"name\":").append(jsonStr(r.name()))
              .append(",\"kind\":").append(jsonStr(r.kind()))
              .append(",\"calls\":").append(r.calls())
              .append(",\"failed\":").append(r.failed())
              .append(",\"totalMs\":").append(jsonNum(r.totalMs()))
              .append(",\"p50Ms\":").append(jsonNum(r.p50Ms()))
              .append(",\"p95Ms\":").append(jsonNum(r.p95Ms()))
              .append(",\"maxMs\":").append(jsonNum(r.maxMs())).append('}');
        }
        return sb.append(']').toString();
    }

    public static String formatEnvelope(QueryResult res) {
        OffsetDateTime s = Instant.ofEpochMilli(res.startedAt()).atOffset(ZoneOffset.UTC);
        String startedAt = String.format(Locale.ROOT, "%04d-%02d-%02dT%02d:%02d:%02dZ",
            s.getYear(), s.getMonthValue(), s.getDayOfMonth(), s.getHour(), s.getMinute(), s.getSecond());
        return "{\"startedAt\":" + jsonStr(startedAt)
            + ",\"copyId\":" + jsonStr(res.copyId())
            + ",\"rows\":" + formatJson(res) + "}";
    }

    /** Framework-neutral HTTP evaluator matching TypeScript's {@code evaluateTimersRequest}. */
    public static Outcome evaluate(Guard guard, List<String> authorizations, String rawQuery, String accept, Options opts) {
        if (guard == null || !guard.verifyHeaders(authorizations)) return new Outcome(404, null, null);
        long nowMs = opts != null && opts.now() != null ? opts.now().getAsLong() : System.currentTimeMillis();
        ParseResult parsed = parseQuery(rawQuery, nowMs);
        if (!parsed.ok()) return new Outcome(400, JSON_CONTENT_TYPE, parsed.error().toJson());
        QueryResult result = query(parsed.question(), opts);
        return switch (negotiateFormat(accept)) {
            case ENVELOPE -> new Outcome(200, ENVELOPE_CONTENT_TYPE, formatEnvelope(result));
            case JSON -> new Outcome(200, JSON_CONTENT_TYPE, formatJson(result));
            case TEXT -> new Outcome(200, TEXT_CONTENT_TYPE, formatText(result, nowMs));
        };
    }

    private static ParseResult bad(String field, String expected) {
        return new ParseResult(null, new QueryError("invalid_filter_value", field, expected));
    }

    private static Map<String, List<String>> decodeQuery(String rawQuery) {
        Map<String, List<String>> out = new LinkedHashMap<>();
        if (rawQuery == null || rawQuery.isEmpty()) return out;
        String q = rawQuery.startsWith("?") ? rawQuery.substring(1) : rawQuery;
        for (String part : q.split("&")) {
            if (part.isEmpty()) continue;
            int eq = part.indexOf('=');
            String k = urlDecode(eq >= 0 ? part.substring(0, eq) : part);
            String v = urlDecode(eq >= 0 ? part.substring(eq + 1) : "");
            out.computeIfAbsent(k, ignored -> new ArrayList<>()).add(v);
        }
        return out;
    }

    private static String urlDecode(String s) {
        try { return URLDecoder.decode(s, StandardCharsets.UTF_8); } catch (IllegalArgumentException e) { return s; }
    }

    private static Long parseChangedSince(String raw, long nowMs) {
        if (raw == null || raw.isEmpty()) return null;
        Matcher clock = CLOCK_RE.matcher(raw);
        if (clock.matches()) {
            OffsetDateTime d = Instant.ofEpochMilli(nowMs).atOffset(ZoneOffset.UTC);
            int sec = clock.group(3) != null ? Integer.parseInt(clock.group(3)) : 0;
            long ms = OffsetDateTime.of(d.getYear(), d.getMonthValue(), d.getDayOfMonth(),
                Integer.parseInt(clock.group(1)), Integer.parseInt(clock.group(2)), sec, 0, ZoneOffset.UTC)
                .toInstant().toEpochMilli();
            return ms > nowMs ? ms - 86_400_000L : ms;
        }
        Matcher m = TIMESTAMP_RE.matcher(raw);
        if (!m.matches()) return null;
        try {
            int y = Integer.parseInt(m.group(1)), mo = Integer.parseInt(m.group(2)), day = Integer.parseInt(m.group(3));
            LocalDate date = LocalDate.of(y, mo, day);
            int hr = m.group(4) != null ? Integer.parseInt(m.group(4)) : 0;
            int mi = m.group(5) != null ? Integer.parseInt(m.group(5)) : 0;
            int sc = m.group(6) != null ? Integer.parseInt(m.group(6)) : 0;
            String frac = m.group(7) != null ? m.group(7) : "";
            int ms = Integer.parseInt((frac + "000").substring(0, 3));
            long epochMs = LocalDateTime.of(date, LocalTime.of(hr, mi, sc)).toEpochSecond(ZoneOffset.UTC) * 1000L + ms;
            if (m.group(9) != null) {
                long sign = "-".equals(m.group(9)) ? -1L : 1L;
                long offMin = Integer.parseInt(m.group(10)) * 60L + Integer.parseInt(m.group(11));
                epochMs -= sign * offMin * 60_000L;
            }
            return epochMs;
        } catch (DateTimeException e) {
            return null;
        }
    }

    private static String copyIdOf(TimerRegistry reg, String override) {
        if (override != null && !override.isEmpty()) return override;
        return COPY_IDS.computeIfAbsent(reg, ignored -> {
            byte[] b = new byte[2];
            RNG.nextBytes(b);
            return String.format(Locale.ROOT, "%02x%02x", b[0] & 0xff, b[1] & 0xff);
        });
    }

    private static String fmtCount(long n) { return String.format(Locale.ROOT, "%,d", n); }

    private static String fmtMs(double ms) {
        if (ms == 0.0) return "0";
        if (ms < 1.0) {
            long c = Math.round(ms * 100.0);
            if (c == 0) return "0";
            if (c % 100 == 0) return Long.toString(c / 100);
            String s = String.format(Locale.ROOT, "%.2f", c / 100.0);
            return s.endsWith("0") ? s.substring(0, s.length() - 1) : s;
        }
        return Long.toString(Math.round(ms));
    }

    private static String fmtCell(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == ',' || c == '\r' || c == '\n') return jsonStr(s);
        }
        return s;
    }

    private static String jsonNum(double d) {
        if (d == 0.0) return "0";
        if (d == Math.rint(d) && Math.abs(d) < 1e15) return Long.toString((long) d);
        return Double.toString(d);
    }

    private static String jsonStr(String s) {
        StringBuilder sb = new StringBuilder(s.length() + 2).append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\b' -> sb.append("\\b");
                case '\f' -> sb.append("\\f");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    else sb.append(c);
                }
            }
        }
        return sb.append('"').toString();
    }
}
