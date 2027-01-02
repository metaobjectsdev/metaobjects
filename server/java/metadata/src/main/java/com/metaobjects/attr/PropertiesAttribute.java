package com.metaobjects.attr;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonPrimitive;
import com.google.gson.JsonSyntaxException;
import com.metaobjects.DataTypes;
import com.metaobjects.registry.MetaDataRegistry;

import java.io.IOException;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;

/**
 * A Properties Attribute with provider-based registration.
 *
 * <p>Stores key-value data as a {@code Map<String, Object>} (preserving insertion
 * order via {@link LinkedHashMap}) with structured leaf values ({@link String},
 * {@link Number}, {@link Boolean}, {@link List}, nested {@link Map}, or {@code null})
 * rather than coercing every value to text via {@link java.util.Properties}. Matches
 * TypeScript, Python, C#, and Rust on load and canonical JSON round-trip.</p>
 */
public class PropertiesAttribute extends MetaAttribute<Map<String, Object>> {

    public final static String SUBTYPE_PROPERTIES = "properties";

    private static final Gson GSON = new GsonBuilder().serializeNulls().create();

    /**
     * Register this type with the MetaDataRegistry (called by provider)
     */
    public static void registerTypes(MetaDataRegistry registry) {
        registry.registerType(PropertiesAttribute.class, def -> def
            .type(TYPE_ATTR).subType(SUBTYPE_PROPERTIES)
            .description("Properties attribute for key-value configuration data")
            .inheritsFrom(TYPE_ATTR, SUBTYPE_BASE)
        );
    }

    public PropertiesAttribute(String name) {
        super(SUBTYPE_PROPERTIES, name, DataTypes.OBJECT);
    }

    /**
     * Manually create a Properties MetaAttribute from a Map
     */
    public static PropertiesAttribute create(String name, Map<String, Object> value) {
        PropertiesAttribute a = new PropertiesAttribute(name);
        a.setValueAsObject(value);
        return a;
    }

    /**
     * Manually create a Properties MetaAttribute from a legacy {@link Properties}
     */
    public static PropertiesAttribute create(String name, Properties value) {
        PropertiesAttribute a = new PropertiesAttribute(name);
        a.setValueAsObject(value);
        return a;
    }

    @Override
    public void setValueAsObject(Object value) {
        if (value == null) {
            setValue(null);
        } else if (value instanceof String) {
            setValueAsString((String) value);
        } else if (value instanceof Map<?, ?> map) {
            Map<String, Object> out = new LinkedHashMap<>();
            for (Map.Entry<?, ?> e : map.entrySet()) {
                if (e.getKey() != null) {
                    out.put(e.getKey().toString(), e.getValue());
                }
            }
            setValue(out);
        } else {
            throw new InvalidAttributeValueException(
                "Can not set value with class [" + value.getClass() + "] for object: " + value);
        }
    }

    @Override
    public void setValueAsString(String value) {
        if (value == null) {
            setValue(null);
            return;
        }
        String trimmed = value.trim();
        // Inline JSON-object form: `{"owner":"growth","tier":"gold"}` — the
        // canonical parser stringifies `value: { ... }` for us. Try JSON first;
        // fall back to the legacy java.util.Properties format on parse failure.
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
            try {
                JsonElement parsed = JsonParser.parseString(trimmed);
                if (parsed.isJsonObject()) {
                    setValue(jsonObjectToMap(parsed.getAsJsonObject()));
                    return;
                }
            } catch (JsonSyntaxException | IllegalStateException ignore) {
                // Not valid JSON — fall through to Properties.load.
            }
        }
        try {
            Properties p = new Properties();
            p.load(new StringReader(value));
            Map<String, Object> out = new LinkedHashMap<>();
            for (String key : p.stringPropertyNames()) {
                out.put(key, p.getProperty(key));
            }
            setValue(out);
        } catch (IOException e) {
            throw new InvalidAttributeValueException(
                "Could not load properties [" + value + "]: " + e.getMessage(), e);
        }
    }

    @Override
    public String getValueAsString() {
        Map<String, Object> val = getValue();
        return val == null ? null : GSON.toJson(val);
    }

    private static Map<String, Object> jsonObjectToMap(JsonObject obj) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (Map.Entry<String, JsonElement> e : obj.entrySet()) {
            out.put(e.getKey(), jsonElementToJava(e.getValue()));
        }
        return out;
    }

    private static Object jsonElementToJava(JsonElement el) {
        if (el == null || el.isJsonNull()) {
            return null;
        }
        if (el.isJsonPrimitive()) {
            JsonPrimitive p = el.getAsJsonPrimitive();
            if (p.isBoolean()) return p.getAsBoolean();
            if (p.isNumber()) {
                String raw = p.getAsString();
                if (raw.matches("-?\\d+")) {
                    try {
                        return Long.parseLong(raw);
                    } catch (NumberFormatException ex) {
                        return new java.math.BigInteger(raw);
                    }
                }
                double d = p.getAsDouble();
                if (d == Math.floor(d) && !Double.isInfinite(d)
                        && d >= (double) Long.MIN_VALUE && d <= (double) Long.MAX_VALUE) {
                    return p.getAsLong();
                }
                return d;
            }
            return p.getAsString();
        }
        if (el.isJsonArray()) {
            List<Object> list = new ArrayList<>();
            for (JsonElement item : el.getAsJsonArray()) {
                list.add(jsonElementToJava(item));
            }
            return list;
        }
        if (el.isJsonObject()) {
            return jsonObjectToMap(el.getAsJsonObject());
        }
        return el.toString();
    }
}
