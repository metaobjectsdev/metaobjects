package com.metaobjects.generator.spring.runtime;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The value formats a filter operand is checked against, and the text a refusal names them by. */
public final class FilterValueFormat {

    /** A typed operand whose text must have a fixed shape. */
    public enum Format {
        DATE("date (YYYY-MM-DD)"),
        TIME("time (HH:MM[:SS[.fff]])"),
        TIMESTAMP("timestamp (YYYY-MM-DD[THH:MM[:SS[.fff]]][Z|\u00b1HH:MM])"),
        UUID("uuid (8-4-4-4-12 hex)"),
        DECIMAL("decimal number (digits, optional fraction, optional exponent)"),
        DURATION("duration (ISO 8601, e.g. PT1H30M; no years or months)");

        private final String expected;

        Format(String expected) {
            this.expected = expected;
        }

        /** What an {@code invalid_filter_value} body says was expected. */
        public String expected() {
            return expected;
        }
    }

    /** Sent with a timestamp whose offset "+" arrived as a space. */
    public static final String PLUS_OFFSET_HINT =
        "a \"+\" in a query string decodes to a space: URL-encode the offset's \"+\" as %2B, or use Z for UTC";

    private static final String CLOCK = "(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d{1,9})?)?";
    private static final Pattern DATE = Pattern.compile("(\\d{4})-(\\d{2})-(\\d{2})");
    private static final Pattern TIME = Pattern.compile(CLOCK);
    private static final Pattern TIMESTAMP = Pattern.compile(
        "(\\d{4}-\\d{2}-\\d{2})(?:[T ]" + CLOCK + "(?:Z|[+-](?:[01]\\d|2[0-3]):?[0-5]\\d)?)?", Pattern.CASE_INSENSITIVE);
    private static final Pattern UUID = Pattern.compile(
        "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", Pattern.CASE_INSENSITIVE);
    private static final Pattern TIMESTAMP_PARTS = Pattern.compile(
        "(\\d{4}-\\d{2}-\\d{2})(?:[Tt ](\\d{2}:\\d{2})(?::(\\d{2})(?:\\.(\\d+))?)?(?:([Zz])|([+-]\\d{2}):?(\\d{2})?)?)?");
    private static final Pattern CANONICAL_UTC = Pattern.compile("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z");
    private static final Pattern SPACE_FOR_PLUS_OFFSET = Pattern.compile(
        "\\d{4}-\\d{2}-\\d{2}[Tt ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)? \\d{2}(?::?\\d{2})?");

    private FilterValueFormat() { /* no instances */ }

    public static boolean matches(Format format, String s) {
        return switch (format) {
            case DATE -> isCalendarDate(s);
            case TIME -> TIME.matcher(s).matches();
            case TIMESTAMP -> isTimestamp(s);
            case UUID -> UUID.matcher(s).matches();
            case DECIMAL -> isDecimal(s);
            case DURATION -> CanonicalDuration.isDuration(s);
        };
    }

    /** True for a timestamp whose offset "+" was decoded to a space. */
    public static boolean looksLikeUnencodedPlusOffset(String s) {
        return SPACE_FOR_PLUS_OFFSET.matcher(s).matches();
    }

    /** An instant as a UTC ISO string: a bare date is midnight, no zone is UTC, an offset is converted. */
    public static String utcInstant(String s) {
        return utcIso(s, true);
    }

    /** A local timestamp as sent, converted to UTC only when it carries a zone. */
    public static String utcIfZoned(String s) {
        return utcIso(s, false);
    }

    private static boolean isDecimal(String s) {
        try {
            CanonicalDecimal.parseFilterOperand(s);
            return true;
        } catch (CanonicalDecimal.InvalidDecimalException e) {
            return false;
        }
    }

    private static boolean isCalendarDate(String s) {
        Matcher m = DATE.matcher(s);
        if (!m.matches()) return false;
        try {
            int year = Integer.parseInt(m.group(1));
            LocalDate.of(year, Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
            return year >= 1;
        } catch (DateTimeException e) {
            return false;
        }
    }

    private static boolean isTimestamp(String s) {
        Matcher m = TIMESTAMP.matcher(s);
        return m.matches() && isCalendarDate(m.group(1));
    }

    private static String utcIso(String s, boolean zonelessIsUtc) {
        if (CANONICAL_UTC.matcher(s).matches()) return s;
        Matcher m = TIMESTAMP_PARTS.matcher(s);
        if (!m.matches()) return s;
        boolean zoned = m.group(5) != null || m.group(6) != null;
        if (!zoned && !zonelessIsUtc) return s;
        String fraction = m.group(4) == null ? "" : m.group(4);
        String millis = (fraction + "000").substring(0, 3);
        try {
            LocalDateTime local = LocalDateTime.of(
                LocalDate.parse(m.group(1)),
                LocalTime.parse((m.group(2) == null ? "00:00" : m.group(2))
                    + ":" + (m.group(3) == null ? "00" : m.group(3)) + "." + millis));
            ZoneOffset offset = m.group(6) == null
                ? ZoneOffset.UTC
                : ZoneOffset.of(m.group(6) + ":" + (m.group(7) == null ? "00" : m.group(7)));
            LocalDateTime utc = local.atOffset(offset).withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
            String text = String.format(java.util.Locale.ROOT, "%04d-%02d-%02dT%02d:%02d:%02d",
                utc.getYear(), utc.getMonthValue(), utc.getDayOfMonth(), utc.getHour(), utc.getMinute(), utc.getSecond());
            int ms = utc.getNano() / 1_000_000;
            if (ms != 0) text += "." + String.format(java.util.Locale.ROOT, "%03d", ms).replaceAll("0+$", "");
            return text + "Z";
        } catch (DateTimeException e) {
            return s;
        }
    }
}
