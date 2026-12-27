/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.manager.db.driver;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.Map;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.metaobjects.object.MetaObject;
import com.metaobjects.MetaDataException;
import com.metaobjects.MetaDataNotFoundException;
import com.metaobjects.io.object.gson.MetaObjectDeserializer;
import com.metaobjects.io.object.gson.MetaObjectGsonInitializer;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.ObjectClassRegistry;
import com.metaobjects.util.MetaDataUtil;
import com.google.gson.Gson;
import com.google.gson.GsonBuilder;

import com.metaobjects.database.CoreDBMetaDataProvider;
import com.metaobjects.field.MetaField;
import com.metaobjects.manager.QueryOptions;
import com.metaobjects.manager.db.DatabaseDriver;
import com.metaobjects.manager.db.ObjectManagerDB;
import com.metaobjects.manager.db.ObjectMappingDB;
import com.metaobjects.manager.db.SubSelectValue;
import com.metaobjects.manager.db.defs.BaseTableDef;
import com.metaobjects.manager.db.defs.ColumnDef;
import com.metaobjects.manager.db.defs.NameDef;
import com.metaobjects.manager.db.defs.TableDef;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.manager.exp.ExpressionGroup;
import com.metaobjects.manager.exp.ExpressionOperator;
import com.metaobjects.manager.exp.Range;
import com.metaobjects.manager.exp.SortOrder;

/**
 * The Object Manager Base is able to add, update, delete, and retrieve objects
 * of those types from a datastore.
 */
public class GenericSQLDriver implements DatabaseDriver {

    private static final Logger log = LoggerFactory.getLogger(GenericSQLDriver.class);
    private ObjectManagerDB mManager = null;
    /** Memoized Gson per loader — building Gson iterates all MetaObjects (O(N)); cache it. */
    private final java.util.Map<MetaDataLoader, Gson> gsonCache = new java.util.concurrent.ConcurrentHashMap<>();
    /**
     * Memoized fallback Gson per MetaObject — the fallback branch (no registry binding) was
     * previously building a fresh GsonBuilder on every call; cached here for consistency with the
     * primary {@link #gsonCache} path.  Keyed by MetaObject identity (one entry per distinct
     * referenced MetaObject).
     */
    private final java.util.Map<MetaObject, Gson> fallbackGsonCache = new java.util.concurrent.ConcurrentHashMap<>();

    /**
     * Returns true if the field is a typed jsonb column: a field.map of a value object, or one declared via
     * {@code @storage="jsonb"} (the cross-port owned-object storage shape; see
     * {@link com.metaobjects.field.ObjectField#ATTR_STORAGE}). Uses the attr model so
     * jsonb detection works even without a dedicated {@code JsonbField} class.
     */
    protected boolean isJsonbField(MetaField f) {
        try {
            if (com.metaobjects.field.MapField.SUBTYPE_MAP.equals(f.getSubType()) && MetaDataUtil.hasObjectRef(f)) {
                return true;
            }
            return f.hasMetaAttr(com.metaobjects.field.ObjectField.ATTR_STORAGE)
                && CoreDBMetaDataProvider.DB_COLUMN_TYPE_JSONB.equals(
                    f.getMetaAttr(com.metaobjects.field.ObjectField.ATTR_STORAGE).getValueAsString());
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Returns a memoized {@link Gson} instance with the metaobjects metadata-driven adapters
     * registered for all MetaObjects known to the provided loader.  Building the Gson iterates
     * all MetaObjects in the loader (O(N)); the result is cached per loader instance so the
     * cost is paid only once per {@link MetaDataLoader}.
     */
    private Gson buildGson(MetaDataLoader loader) {
        return gsonCache.computeIfAbsent(loader,
                l -> MetaObjectGsonInitializer.getBuilderWithAdapters(l).create());
    }

    /**
     * Serializes a jsonb field value to a JSON string using the metaobjects
     * metadata-driven {@link Gson} (from {@link MetaObjectGsonInitializer}).
     * <ul>
     *   <li>A {@code ValueObject} value is serialized via the registered
     *       {@code MetaObjectSerializer} (writes {@code @type}).</li>
     *   <li>A registry-bound POJO (e.g. a hand-written class) is serialized
     *       via Gson's default reflection.</li>
     *   <li>A plain {@code Map} or other value falls through to Gson's default
     *       reflection serialization.</li>
     * </ul>
     *
     * @param f     the jsonb MetaField (provides the {@link MetaDataLoader})
     * @param value the object to serialize
     * @return JSON string
     */
    protected String serializeJsonb(MetaField f, Object value) {
        try {
            return buildGson(f.getLoader()).toJson(value);
        } catch (Exception e) {
            throw new IllegalStateException("jsonb serialize failed for field [" + f + "]: " + e.getClass().getSimpleName(), e);
        }
    }

    /**
     * Hook for per-dialect identifier quoting in generated SQL (SELECT,
     * WHERE, ORDER BY, UPDATE SET, etc.). Default: identity — the legacy
     * unquoted form keeps Derby + the existing object-mapping consumers
     * working unchanged. {@link com.metaobjects.manager.db.driver.PostgresDriver}
     * overrides to wrap in {@code "..."} so mixed-case columns (e.g.
     * {@code "programId"}) survive PG case-folding.
     */
    protected String quoteIdent(String name) {
        return name;
    }

    /**
     * Bind a JSON-text value to a {@code jsonb}/JSON column parameter. Dialect hook:
     * the default (Derby and other backends with no native json type) stores the JSON as
     * plain text via {@code setString} into a VARCHAR/CLOB column; {@link PostgresDriver}
     * overrides to {@code setObject(.., Types.OTHER)} because a real Postgres {@code jsonb}
     * column rejects a bare {@code setString} ("column is of type jsonb but expression is of
     * type character varying"). Used by BOTH the open-JSON ({@code @dbColumnType: jsonb}) and
     * the typed owned-object ({@code @storage: jsonb}) write paths so they agree per dialect.
     *
     * @param json the serialized JSON text, never {@code null} (null is bound by the caller)
     */
    protected void bindJsonbParameter(PreparedStatement s, int index, String json) throws SQLException {
        s.setString(index, json);
    }

    /** The {@code java.sql.Types} code used to bind a NULL into a jsonb/JSON column for this
     *  dialect. Default {@code VARCHAR} (text storage); Postgres overrides to {@code OTHER}. */
    protected int jsonbNullSqlType() {
        return Types.VARCHAR;
    }

    /**
     * Deserializes a jsonb JSON string to a typed object.
     * <p>
     * Resolution order for the target class:
     * <ol>
     *   <li>If the field has an {@code @objectRef} attribute and the
     *       {@link ObjectClassRegistry} has a binding for that name, deserialize
     *       using Gson's default reflection into the bound class (registry wins for
     *       explicit POJO bindings).</li>
     *   <li>Otherwise, deserialize via a {@link MetaObjectDeserializer} bound to the
     *       referenced {@link MetaObject}; this returns a {@code ValueObject} (or
     *       whichever class the MetaObject declares via its {@code @object} attribute).
     *       That variant does not require an {@code @type} field in the JSON, so plain
     *       JSON written by Gson's default reflection (e.g. a Map) round-trips cleanly.</li>
     * </ol>
     *
     * <p>Array-of-VO ({@code isArray:true} + {@code @storage:jsonb}): the column holds a JSON
     * <em>array</em> of the referenced value-object, so the target type is {@code List<VO>} —
     * built here via {@link com.google.gson.reflect.TypeToken#getParameterized}. Gson applies the
     * per-element class (the registry-bound POJO in step 1, or the MetaObject's declared class via
     * the {@link MetaObjectDeserializer} adapter in step 2) to each array element, yielding a typed
     * {@code List}. This mirrors the single-VO branches; the write side already serializes a
     * {@code List} natively (Gson handles it), so this closes the read half of the round-trip.
     *
     * @param f    the jsonb MetaField (carries {@code @objectRef}, {@code isArray}, and the loader)
     * @param json the JSON string read from the database column
     * @return deserialized object — a single VO, or a {@code List<VO>} for an {@code isArray} field
     */
    protected Object deserializeJsonb(MetaField f, String json) {
        try {
            // isArray:true → the JSON is an array of the referenced VO; target List<VO> instead of VO.
            boolean isArray = f.isArrayType();
            // field.map @objectRef → the JSON is an object whose VALUES are the referenced VO
            // (keys are arbitrary text, never VO member names); target Map<String, VO> so the VO
            // deserializer (and its decimal read) applies to each value.
            boolean isMap = com.metaobjects.field.MapField.SUBTYPE_MAP.equals(f.getSubType())
                && MetaDataUtil.hasObjectRef(f);
            // Step 1: registry-bound typed POJO wins, deserialized via Gson reflection.
            if (MetaDataUtil.hasObjectRef(f)) {
                Class<?> bound = ObjectClassRegistry.global().resolve(resolveObjectRefFqn(f));
                if (bound != null) {
                    return buildGson(f.getLoader()).fromJson(json, jsonbTargetType(bound, isArray, isMap));
                }
            }
            // Step 2: fall back to the MetaObject's declared class (e.g. ValueObject).
            // Resolve refClass before the lambda — getObjectClass() throws a checked exception
            // that cannot propagate from inside computeIfAbsent.
            MetaObject refMo = MetaDataUtil.getObjectRef(f);
            Class<?> refClass = refMo.getObjectClass();
            Gson fallbackGson = fallbackGsonCache.computeIfAbsent(refMo,
                    m -> new GsonBuilder()
                            .registerTypeAdapter(refClass, new MetaObjectDeserializer(m))
                            .create());
            return fallbackGson.fromJson(json, jsonbTargetType(refClass, isArray, isMap));
        } catch (Exception e) {
            throw new IllegalStateException("jsonb deserialize failed for field [" + f + "]: " + e.getClass().getSimpleName(), e);
        }
    }

    /**
     * The Gson target type for a jsonb value-object: {@code List<elementClass>} when the field is an
     * array ({@code isArray:true}), else the bare {@code elementClass}. The parameterized {@code List}
     * type drives Gson to apply the element deserializer per array element (see {@link #deserializeJsonb}).
     */
    private static java.lang.reflect.Type jsonbTargetType(Class<?> elementClass, boolean isArray, boolean isMap) {
        if (isMap) {
            return com.google.gson.reflect.TypeToken.getParameterized(
                java.util.LinkedHashMap.class, String.class, elementClass).getType();
        }
        return isArray
            ? com.google.gson.reflect.TypeToken.getParameterized(java.util.List.class, elementClass).getType()
            : elementClass;
    }

    /**
     * Returns the canonical FQN for the field's {@code @objectRef}, reusing the cached
     * {@link MetaDataUtil#getObjectRef} resolution rather than duplicating the expansion logic.
     */
    private String resolveObjectRefFqn(MetaField f) throws MetaDataNotFoundException {
        return MetaDataUtil.getObjectRef(f).getName();
    }

    /**
     * R6 Plan 2a/2b: returns true if the field maps to a native {@code uuid} column —
     * either the logical {@code field.uuid} subtype or {@code @dbColumnType: uuid} on a
     * string field. Native uuid columns need a {@link java.util.UUID} bind parameter
     * (a string param would draw a Postgres "operator does not exist: uuid = varchar").
     */
    protected boolean isUuidColumn(MetaField f) {
        try {
            if (com.metaobjects.field.UuidField.SUBTYPE_UUID.equals(f.getSubType())) return true;
            return f.hasMetaAttr(CoreDBMetaDataProvider.DB_COLUMN_TYPE)
                && CoreDBMetaDataProvider.DB_COLUMN_TYPE_UUID.equals(
                    f.getMetaAttr(CoreDBMetaDataProvider.DB_COLUMN_TYPE).getValueAsString());
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * dbColumnType slim-and-derive (Phase 1): the native SQL array element type for a
     * field that maps to a Postgres array column, or {@code null} when the field is not a
     * native array (the common case) OR the driver has no native-array support.
     *
     * <p>The array-ness is <em>derived</em> from the field subtype + {@code isArray:true}
     * (the metadata already says it — ADR-0023; the removed {@code @dbColumnType:text_array}
     * / {@code uuid_array} values are gone): {@code field.string isArray} → {@code "text"},
     * {@code field.uuid isArray} → {@code "uuid"}. The element-type STRING is Postgres-native,
     * so the base driver returns {@code null} (no native arrays — Derby et al. fall through to
     * the scalar codec) and {@link PostgresDriver} overrides it.</p>
     */
    protected String nativeArrayElementType(MetaField f) {
        return null;
    }

    /** The native element type of an int-backed {@code field.enum} array: each member is its declared integer. */
    protected static final String INT_ENUM_ARRAY_ELEMENT = "integer";

    /**
     * Bind a {@code List} value to a native SQL array parameter ({@code text[]} / {@code uuid[]}).
     * A {@code uuid[]} binds {@link java.util.UUID} elements (a String element would draw a
     * varchar↔uuid mismatch, mirroring the scalar {@link #isUuidColumn} bind); a {@code text[]}
     * binds the element {@code toString()}. A {@code null} list binds SQL NULL.
     */
    protected void bindNativeArrayParameter(PreparedStatement s, int index, String elementType, Object value)
            throws SQLException {
        if (value == null) {
            s.setNull(index, Types.ARRAY);
            return;
        }
        java.util.List<?> list = (value instanceof java.util.List<?> l)
            ? l : java.util.List.of(value);
        boolean uuid = "uuid".equalsIgnoreCase(elementType);
        boolean numeric = "numeric".equalsIgnoreCase(elementType);
        Object[] elements = new Object[list.size()];
        for (int i = 0; i < list.size(); i++) {
            Object e = list.get(i);
            if (e == null) {
                elements[i] = null;
            } else if (uuid) {
                elements[i] = (e instanceof java.util.UUID u) ? u : java.util.UUID.fromString(e.toString());
            } else if (numeric) {
                elements[i] = (e instanceof java.math.BigDecimal d) ? d : new java.math.BigDecimal(e.toString());
            } else {
                elements[i] = e.toString();
            }
        }
        java.sql.Array arr = s.getConnection().createArrayOf(elementType, elements);
        s.setArray(index, arr);
    }

    /**
     * Read a native SQL array column ({@code text[]} / {@code uuid[]}) back into the field's
     * {@code List} value via {@link ResultSet#getArray}. {@code uuid[]} elements are normalised
     * lowercase-canonical (the cross-port wire contract, enforced in the PORT — dialect-independent,
     * matching the scalar {@link #isUuidColumn} read); {@code text[]} elements are surfaced as
     * Strings. A SQL NULL reads back as a {@code null} field value.
     */
    protected void readNativeArrayInto(Object o, MetaField f, String elementType, ResultSet rs, int j)
            throws SQLException {
        java.sql.Array sqlArr = rs.getArray(j);
        if (sqlArr == null || rs.wasNull()) {
            f.setObjectArray(o, null);
            return;
        }
        Object raw = sqlArr.getArray();
        boolean uuid = "uuid".equalsIgnoreCase(elementType);
        boolean numeric = "numeric".equalsIgnoreCase(elementType);
        java.util.List<Object> out = new ArrayList<>();
        if (raw instanceof Object[] arr) {
            for (Object e : arr) {
                if (e == null) { out.add(null); continue; }
                // numeric[] elements stay exact BigDecimals (never text, never a double).
                if (numeric) { out.add(e instanceof java.math.BigDecimal d ? d : new java.math.BigDecimal(e.toString())); continue; }
                out.add(uuid ? e.toString().toLowerCase(java.util.Locale.ROOT) : e.toString());
            }
        }
        f.setObjectArray(o, out);
    }

    /**
     * R6 Plan 2b: returns true if the field is a <em>genuinely-open</em> JSON column
     * declared via {@code @dbColumnType: jsonb} (as opposed to the typed
     * {@code @dbType=jsonb} + {@code @objectRef} owned-object path handled by
     * {@link #isJsonbField}). Open JSON has no {@code @objectRef}: it round-trips as a
     * generic {@code Map}/{@code List}/scalar (the raw JSON shape), not a typed object.
     */
    protected boolean isOpenJsonbField(MetaField f) {
        try {
            return f.hasMetaAttr(CoreDBMetaDataProvider.DB_COLUMN_TYPE)
                && CoreDBMetaDataProvider.DB_COLUMN_TYPE_JSONB.equals(
                    f.getMetaAttr(CoreDBMetaDataProvider.DB_COLUMN_TYPE).getValueAsString());
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Serialize an open-JSON ({@code @dbColumnType: jsonb}) value to a JSON string.
     * A {@code String} value is assumed to already be JSON and passed through
     * unchanged; any other value (Map/List/POJO) is rendered via Gson's default
     * reflection. (Open JSON has no MetaObject schema to drive serialization.)
     */
    protected String serializeOpenJsonb(Object value) {
        if (value instanceof String s) return s;
        return OPEN_JSONB_GSON.toJson(value);
    }

    /**
     * Reused {@link Gson} for open-JSON ({@code @dbColumnType: jsonb}) serialization. Gson is
     * thread-safe, so a single shared instance avoids per-call allocation — matching the
     * static-mapper pattern used elsewhere. (This is the schema-less default reflection Gson;
     * the metadata-driven adapters live in {@link #buildGson(MetaDataLoader)}.)
     */
    private static final Gson OPEN_JSONB_GSON = new Gson();

    /**
     * This is to handle arguments for the constructed SQL query to ensure
     * proper type conversion
     *
     * @author Doug
     */
    public class SQLArg {

        private MetaField metaField = null;
        private Object value = null;

        public SQLArg(MetaField f, Object value) {
            this.metaField = f;
            this.value = value;
        }

        public MetaField getMetaField() {
            return metaField;
        }

        public Object getValue() {
            return value;
        }
    }

    public GenericSQLDriver() {
    }

    public void setManager(ObjectManagerDB man) {
        mManager = man;
    }

    /**
     * Returns the Object Manager
     */
    public ObjectManagerDB getManager() {
        return mManager;
    }

    protected String getLastAutoId(Connection conn, ColumnDef col) throws SQLException {
        throw new IllegalStateException("This should not get called");
    }

    /**
     * Generic {@code MAX(col) + 1} fallback for the next auto-id.
     *
     * <p><strong>Single-writer / test-only.</strong> This is the base-class fallback used
     * when a dialect provides no native sequence or identity column. It is <em>not</em>
     * concurrency-safe: two concurrent writers can read the same {@code MAX} and collide.
     * Real dialects override id generation with database sequences or identity/auto-increment
     * columns; this exists only for simple embedded/test scenarios with a single writer.</p>
     *
     * <p>The {@code MAX} result is parsed as a {@code long} so BIGINT / {@code LongField}
     * ids above {@link Integer#MAX_VALUE} are not truncated.</p>
     */
    protected String getNextAutoId(Connection conn, ColumnDef col) throws SQLException {
        // String table = getManager().getTableName( mc );
        // if ( table == null )
        // throw new MetaDataException( "MetaClass [" + mc + "] has no table
        // defined" );

        // String col = getManager().getColumnName( mf );
        // if ( col == null )
        // throw new MetaDataException( "MetaField [" + mf + "] has no column
        // defined" );

        StringBuilder query = new StringBuilder();
        try {
            // Get next next MAX() sequence
            Statement s = conn.createStatement();
            try {
                query.append("SELECT MAX( ").append(quoteIdent(col.getName())).append(" )")
                        .append("FROM ").append(
                        getProperName(col.getBaseTable().getNameDef()));

                ResultSet rs = s.executeQuery(query.toString());

                try {
                    if (!rs.next()) {
                        return "1";
                    }

                    String tmp = rs.getString(1);

                    if (tmp == null) {
                        return "1";
                    }

                    long i = Long.parseLong(tmp) + 1;

                    return Long.toString(i);
                } finally {
                    rs.close();
                }
            } finally {
                s.close();
            }
        } catch (SQLException e) {
            log.error("Unable to get next id for column [" + col
                    + "] with query [" + query + "]: " + e.getMessage(), e);
            throw new SQLException("Unable to get next id for column [" + col
                    + "]: " + e.getMessage(), e);
        }
    }

    /**
     * Returns the proper name of the table or view
     *
     * @param nameDef
     * @return
     */
    public String getProperName(NameDef nameDef) {
        return nameDef.getFullname();
    }

    @Override
    public boolean create(Connection c, MetaObject mc, ObjectMappingDB omdb,
            Object o) throws SQLException {

        // Create the entry for this object
        PreparedStatement s = getInsertStatement(c, mc, omdb, o);

        try {
            s.execute();

            if (s.getUpdateCount() < 1) {
                return false;
            } else {

                setLastIds( c, mc, omdb, o);

                return true;
            }
        } finally {
            s.close();
        }
    }

    /** 
     * Sets any ids that were auto populated 
     */
    protected void setLastIds( Connection c, MetaObject mc, ObjectMappingDB omdb, Object o ) throws SQLException {
        
        for (MetaField f : omdb.getMetaFields() ) {

            ColumnDef colDef = (ColumnDef) omdb.getArgDef(f);        

            if ( colDef.getAutoType() == ColumnDef.AUTO_LAST_ID ) {
                f.setString( o, getLastAutoId(c, colDef));
            }
        }
    }
    
    @Override
    public boolean read(Connection c, MetaObject mc, ObjectMappingDB mapping,
            Object o, Expression exp) throws SQLException {

        // Get the fields to read
        Collection<MetaField> fields = mapping.getMetaFields();

        QueryOptions qo = new QueryOptions(exp);
        qo.setRange(1, 1);

        PreparedStatement s = getSelectStatementWhere(c, mc, mapping, fields, qo);

        try {
            ResultSet rs = s.executeQuery();

            try {
                if (rs.next()) {

                    // Parse the Object
                    parseObject(rs, fields, mc, o);

                    return true;
                }

                return false;
            } finally {
                rs.close();
            }
        } finally {
            s.close();
        }
    }

    @Override
    public boolean update(Connection c, MetaObject mc, ObjectMappingDB omdb,
            Object o, Collection<MetaField> fields, Collection<MetaField> keys,
            MetaField dirtyField, Object dirtyValue) throws SQLException {

        Expression exp = null;

        // Generate the keys expression (the UPDATE WHERE clause)
        {
            for (MetaField mf : keys) {
                //if ( omdb.isInThisMap( mf )) {
                Expression e = new Expression(mf.getName(), mf.getObject(o));
                if (exp == null) {
                    exp = e;
                } else {
                    exp = exp.and(e);
                }
                //}
            }
        }

        // Add the dirty field expression
        if (dirtyField != null) {

            Expression e = new Expression(dirtyField.getName(), dirtyValue);
            if (exp == null) {
                exp = e;
            } else {
                exp = exp.and(e);
            }
        }

        //setAutoFields( c, mc, omdb, fields, o, ObjectManager.UPDATE );

        Collection<MetaField> fieldsInMap = new ArrayList<MetaField>();
        for (MetaField mf : fields) {
            if (omdb.isInThisMap(mf)) {
                fieldsInMap.add(mf);
            }
        }

        if (fieldsInMap.size() == 0) {
            return true;
        }

        PreparedStatement s = getUpdateStatement(c, omdb, fieldsInMap, mc, o, exp);

        try {
            int rc = s.executeUpdate();
            if (rc > 0) {
                return true;
            } else {
                return false;
            }
        } finally {
            s.close();
        }
    }

    @Override
    public boolean delete(Connection c, MetaObject mc, ObjectMappingDB omdb,
            Object o, Collection<MetaField> keys)
            throws SQLException {

        // Generate the keys expression (the DELETE WHERE clause)
        Expression exp = null;
        for (MetaField mf : keys) {
            Expression e = new Expression(mf.getName(), mf.getObject(o));
            if (exp == null) {
                exp = e;
            } else {
                exp = exp.and(e);
            }
        }

        //setAutoFields( c, mc, omdb, fields, o, ObjectManager.UPDATE );

        return executeDelete(c, mc, omdb, exp);
    }

    /**
     * Perform the actual delete call
     */
    protected boolean executeDelete(Connection c, MetaObject mc, ObjectMappingDB omdb, Expression exp) throws MetaDataException, SQLException {

        PreparedStatement s = getDeleteStatementWhere(c, mc, omdb, exp);

        try {
            int rc = s.executeUpdate();
            if (rc == 1) {
                return true;
            } else {
                return false;
            }
        } finally {
            s.close();
        }
    }

    @Override
    public long getCount(Connection c, MetaObject mc,
            ObjectMappingDB mapping, Expression exp) throws SQLException {

        PreparedStatement s = getCountStatementWhere(c, mc, mapping, exp);

        try {
            ResultSet rs = s.executeQuery();
            try {
                if (rs.next()) {
                    return rs.getLong(1);
                } else {
                    return 0;
                }
            } finally {
                rs.close();
            }
        } finally {
            s.close();
        }
    }

    @Override
    public Collection<Object> readMany(Connection c, MetaObject mc,
            ObjectMappingDB mapping, QueryOptions options) throws SQLException {

        if (options.withLock() && !(mapping.getDBDef() instanceof TableDef)) {
            throw new SQLException("Can only lock when reading from a Table, not a [" + mapping.getDBDef() + "]");
        }

        // Get the fields to read
        Collection<MetaField> fields = options.getFields();
        if (fields == null || fields.size() == 0) {
            fields = mapping.getMetaFields();
        }

        PreparedStatement s = getSelectStatementWhere(c, mc, mapping, fields, options);

        ArrayList<Object> objects = new ArrayList<Object>();

        try {
            ResultSet rs = s.executeQuery();

            // If the range is not supported in the query, then we need to do it manually
            Range range = (!supportsRangeInQuery()) ? options.getRange() : null;

            int index = 1;

            try {
                while (rs.next()) {
                    if (range == null
                            || (index >= range.getStart() && index <= range
                            .getEnd())) {
                        // Get a new Object
                        Object o = getManager().getNewObject(mc);

                        // Parse the Object
                        parseObject(rs, fields, mc, o);

                        // Add the object to the returned array
                        objects.add(o);
                    }

                    index++;
                }
            } finally {
                rs.close();
            }
        } finally {
            s.close();
        }

        return objects;
    }

    @Override
    public int updateMany(Connection c, MetaObject mc, ObjectMappingDB mapping,
            Map<MetaField, Object> values, Expression exp) throws SQLException {

        PreparedStatement s = getUpdateStatement(c, mapping, values, mc, exp);

        try {
            return s.executeUpdate();
        } finally {
            s.close();
        }
    }

    @Override
    public int deleteMany(Connection c, MetaObject mc, ObjectMappingDB mapping,
            Expression exp) throws SQLException {

        PreparedStatement s = getDeleteStatementWhere(c, mc, mapping, exp);

        try {
            return s.executeUpdate();
        } finally {
            s.close();
        }
    }

    /**
     * The SQL query to append to a SQL SELECT to lock the returned rows
     */
    public String getLockString() {
        throw new UnsupportedOperationException(
                "The GenericDriver cannot lock rows for updating");
    }

    public String getDateFormat() {
        return "yyyy-MM-dd HH:mm:ss";
    }

    /**
     * Returns whether the drive supports the Range within the query, i.e. LIMIT
     */
    protected boolean supportsRangeInQuery() {
        return false;
    }

    /**
     * Returns the SQL portion of the range string
     */
    public String getRangeString(Range range) {
        throw new UnsupportedOperationException(
                "The GenericDriver cannot perform a range during select");
    }

    /**
     * Whether this driver's range/paging clause requires an ORDER BY to be
     * well-formed. ANSI {@code OFFSET ? ROWS FETCH NEXT ? ROWS ONLY} (SQL Server
     * 2012+, Oracle 12c+) is only valid when preceded by an ORDER BY; LIMIT/OFFSET
     * (Postgres) and Derby's FETCH FIRST do not have this requirement. When true
     * and a paged query supplies no explicit sort, {@link #getDefaultRangeOrderBy()}
     * is appended before the range clause.
     */
    protected boolean rangeRequiresOrderBy() {
        return false;
    }

    /**
     * The fallback ORDER BY clause to append when a paged query supplies no
     * explicit sort order and {@link #rangeRequiresOrderBy()} is true. Drivers
     * that require ORDER BY for paging override this.
     */
    protected String getDefaultRangeOrderBy() {
        throw new UnsupportedOperationException(
                "Driver does not define a default range ORDER BY clause");
    }

    /**
     * Concatonates the list of field names together
     */
    protected String getFieldString(ObjectMappingDB omdb, Collection<MetaField> fields, String prefix) {
        return getFieldString(omdb, fields, true, prefix);
    }

    /**
     * Concatonates the list of field names together
     */
    protected String getFieldString(ObjectMappingDB omdb, Collection<MetaField> fields, boolean selectOnly, String prefix) {

        // Setup the select fields string
        StringBuilder buf = new StringBuilder();
        int j = 0;
        for (MetaField mf : fields) {

            ColumnDef colDef = (ColumnDef) omdb.getArgDef(mf);

            // Do not use the field if it's an auto-incrementor (both AUTO_ID and AUTO_LAST_ID)
            // This prevents attempts to insert values into identity/auto-increment columns
            if ( !selectOnly && colDef.isAutoIncrementor() ) continue;

            if (j > 0) {
                buf.append(",");
            }

            if (prefix != null) {
                buf.append(prefix).append(".");
            }
            buf.append(quoteIdent(colDef.getName()));

            j++;
        }

        return buf.toString();
    }

    /**
     * <p> Concatonates the list of ?'s for each field in the collection </p>
     */
    protected String getValueStringForFields(ObjectMappingDB omdb, Collection<MetaField> fields) {

        //return getQuestionCommaString(fields.size());
        
        int j = 0;
         for ( MetaField mf : fields ) {
			
            ColumnDef colDef = (ColumnDef) omdb.getArgDef(mf);

            // Only count fields that are not auto-incrementors (both AUTO_ID and AUTO_LAST_ID)
            // This ensures the parameter count matches the field count in INSERT statements
            if ( !colDef.isAutoIncrementor() ) j++;
         }

         return getQuestionCommaString(j);
    }

    /**
     * <p> Concatonates the list of ?'s for each field in the collection </p>
     */
    protected String getQuestionCommaString(int size) throws MetaDataException {
        // Setup the select fields string
        StringBuilder buf = new StringBuilder();
        for (int j = 0; j < size; j++) {
            if (j > 0) {
                buf.append(",");
            }
            buf.append('?');
        }

        return buf.toString();
    }

    /**
     * Gets the SQL SET clause for the fields of a class
     */
    protected String getSetString(ObjectMappingDB omdb, Collection<MetaField> fields) {

        StringBuilder set = new StringBuilder();

        // Setup the SET clause
        for (MetaField mf : fields) {

            ColumnDef colDef = (ColumnDef) omdb.getArgDef(mf);

            // Don't try to set the id field
            if (colDef.isAutoIncrementor()) {
                continue;
            }

            if (set.length() > 0) {
                set.append(", ");
            }
            set.append(quoteIdent(colDef.getName()));
            set.append("=?");
        }

        return set.toString();
    }

    /**
     * One ORDER BY term with nulls LARGER than any value: ASC puts them last, DESC first, on
     * every engine (Postgres's own default; SQLite and MySQL would otherwise put nulls first on
     * ASC). The default is a leading {@code CASE WHEN expr IS NULL} key, which every supported
     * engine accepts; a driver with native {@code NULLS FIRST/LAST} overrides it.
     */
    protected String orderTerm(String expr, boolean desc, boolean distinct) {
        String dir = desc ? " DESC" : "";
        // SELECT DISTINCT rejects ORDER BY items outside the select list (MSSQL, Oracle, MySQL), so no null key.
        if (distinct) {
            return expr + dir;
        }
        return "CASE WHEN " + expr + " IS NULL THEN 1 ELSE 0 END" + dir + ", " + expr + dir;
    }

    /**
     * Gets the ORDER BY clause
     */
    protected String getOrderString(MetaObject mc, ObjectMappingDB omdb, SortOrder order, boolean distinct) throws MetaDataException {

        StringBuilder b = new StringBuilder();

        boolean first = true;
        while (order != null) {

            if (first) {
                first = false;
            } else {
                b.append(", ");
            }

            MetaField mf = mc.getMetaField(order.getField());

            char prefix = 'A';
            ColumnDef colDef = (ColumnDef) omdb.getArgDef(mf);
            if (colDef == null) {
                throw new MetaDataException("MetaField [" + mf + "] has no column mapping for [" + omdb + "]");
            }

            StringBuilder expr = new StringBuilder();
            if (mf instanceof com.metaobjects.field.StringField) {
                expr.append("UPPER(");
                expr.append(prefix).append(".");
                expr.append(quoteIdent(colDef.getName()));
                expr.append(')');
            } else {
                expr.append(prefix).append(".");
                expr.append(quoteIdent(colDef.getName()));
            }

            b.append(orderTerm(expr.toString(), order.getOrder() == SortOrder.DESC, distinct));

            order = order.getNext();
        }

        return b.toString();
    }

    /**
     * Gets the SQL WHERE clause for the fields of a class
     */
    /**
     * The SQL for a filter operand compared to {@code f}'s column: a bare {@code ?} by default.
     * A dialect whose comparison semantics depend on the operand's bind type overrides it
     * (MySQL casts a decimal operand, see {@code MySQLDriver}).
     */
    protected String comparisonPlaceholder(MetaField f) {
        return "?";
    }

    protected String getExpressionString(MetaObject mc, ObjectMappingDB omdb, Expression exp,
            ArrayList<SQLArg> args, String prefix) throws MetaDataException {
        StringBuilder set = new StringBuilder();

        if (exp instanceof ExpressionGroup) {
            set.append("( ");
            set.append(getExpressionString(mc, omdb, ((ExpressionGroup) exp)
                    .getGroup(), args, prefix));
            set.append(" )");
        } else if (exp instanceof ExpressionOperator) {
            ExpressionOperator oper = (ExpressionOperator) exp;

            set.append(getExpressionString(mc, omdb, oper.getExpressionA(), args, prefix));

            if (oper.getOperator() == ExpressionOperator.AND) {
                set.append(" AND ");
            } else {
                set.append(" OR ");
            }

            set.append(getExpressionString(mc, omdb, oper.getExpressionB(), args, prefix));
        } else if (exp.isSpecial()) {
            throw new IllegalArgumentException(
                    "Unsupported Special Expression [" + exp + "]");
        } else {
            MetaField f = mc.getMetaField(exp.getField());

            ColumnDef colDef = (ColumnDef) omdb.getArgDef(f);
            if (colDef == null) {
                throw new MetaDataException("MetaField [" + f + "] has no column mapping defined for [" + omdb + "]");
            }

            int c = exp.getCondition();

            if (c == Expression.CONTAIN || c == Expression.NOT_CONTAIN
                    || c == Expression.START_WITH
                    || c == Expression.NOT_START_WITH
                    || c == Expression.END_WITH
                    || c == Expression.NOT_END_WITH
                    || c == Expression.EQUALS_IGNORE_CASE) {
                set.append("UPPER(");
                if (prefix != null) {
                    set.append(prefix).append(".");
                }
                set.append(quoteIdent(colDef.getName()));
                set.append(')');
            } else {
                if (prefix != null) {
                    set.append(prefix).append(".");
                }
                set.append(quoteIdent(colDef.getName()));
            }

            set.append(' ');

            if (exp.getValue() == null) {
                switch (c) {
                    case Expression.EQUAL:
                        set.append("IS NULL");
                        break;
                    case Expression.NOT_EQUAL:
                        set.append("IS NOT NULL");
                        break;
                    default:
                        throw new IllegalArgumentException(
                                "Null values not allowed for condition ["
                                + Expression.condStr(c) + "]");
                }
            } else if (exp.getValue() instanceof SubSelectValue) {

                if (c != Expression.EQUAL && c != Expression.NOT_EQUAL) {
                    throw new IllegalArgumentException("Can only have a value of type Collection for EQUAL or NOT_EQUAL comparisons");
                }

                if (c == Expression.NOT_EQUAL) {
                    set.append("NOT ");
                }
                set.append("IN (");
                set.append(((SubSelectValue) exp.getValue()).getSql());
                set.append(")");
            } else if (exp.getValue() instanceof Collection) {

                if (c != Expression.EQUAL && c != Expression.NOT_EQUAL) {
                    throw new IllegalArgumentException("Can only have a value of type Collection for EQUAL or NOT_EQUAL comparisons");
                }

                if (c == Expression.NOT_EQUAL) {
                    set.append("NOT ");
                }
                set.append("IN (");

                boolean first = true;
                for (Object o : ((Collection<?>) exp.getValue())) {
                    if (first) {
                        first = false;
                    } else {
                        set.append(",");
                    }
                    set.append(comparisonPlaceholder(f));
                    args.add(new SQLArg(f, o));
                }

                set.append(")");
            } else {
                // Add these on as arguments
                switch (c) {
                    case Expression.EQUAL:
                        set.append("= " + comparisonPlaceholder(f));
                        break;
                    case Expression.NOT_EQUAL:
                        set.append("<> " + comparisonPlaceholder(f));
                        break;
                    case Expression.GREATER:
                        set.append("> " + comparisonPlaceholder(f));
                        break;
                    case Expression.LESSER:
                        set.append("< " + comparisonPlaceholder(f));
                        break;
                    case Expression.EQUAL_GREATER:
                        set.append(">= " + comparisonPlaceholder(f));
                        break;
                    case Expression.EQUAL_LESSER:
                        set.append("<= " + comparisonPlaceholder(f));
                        break;

                    // Case-sensitive SQL LIKE with explicit backslash escape (ADR-0049).
                    case Expression.LIKE:
                        set.append(likeSqlClause());
                        break;

                    case Expression.EQUALS_IGNORE_CASE:
                    case Expression.CONTAIN:
                    case Expression.START_WITH:
                    case Expression.END_WITH:
                        set.append("LIKE UPPER(?)");
                        break;

                    case Expression.NOT_CONTAIN:
                    case Expression.NOT_START_WITH:
                    case Expression.NOT_END_WITH:
                        set.append("NOT LIKE UPPER(?)");
                        break;

                    default:
                        throw new IllegalArgumentException(
                                "Unsupported Expression Conditional ("
                                + exp.getCondition() + ") for Expression ["
                                + exp + "]");
                }

                // Only add an argument if it's not null

                if (c == Expression.EQUAL || c == Expression.NOT_EQUAL
                        || c == Expression.GREATER || c == Expression.LESSER
                        || c == Expression.EQUAL_GREATER
                        || c == Expression.EQUAL_LESSER) {
                    args.add(new SQLArg(f, exp.getValue()));
                } else if (c == Expression.LIKE) {
                    args.add(new SQLArg(f, likeSqlPattern(exp.getValue())));
                } else if (c == Expression.CONTAIN
                        || c == Expression.NOT_CONTAIN
                        || c == Expression.START_WITH
                        || c == Expression.NOT_START_WITH
                        || c == Expression.END_WITH
                        || c == Expression.NOT_END_WITH
                        || c == Expression.EQUALS_IGNORE_CASE) {
                    String val = (exp.getValue() == null) ? null : exp
                            .getValue().toString();

                    switch (c) {
                        case Expression.CONTAIN:
                        case Expression.NOT_CONTAIN:
                            val = "%" + val + "%";
                            break;

                        case Expression.END_WITH:
                        case Expression.NOT_END_WITH:
                            val = "%" + val;
                            break;

                        case Expression.START_WITH:
                        case Expression.NOT_START_WITH:
                            val = val + "%";
                            break;

                        case Expression.EQUALS_IGNORE_CASE:
                            // val = val;   
                            break;
                    }

                    args.add(new SQLArg(f, val));
                } else {
                    throw new IllegalStateException(
                            "Invalud Expression Condition ["
                            + Expression.condStr(c) + "]");
                }
            }

            // set.append( " ?" );
        }

        return set.toString();
    }

    /**
     * Gets the SQL WHERE clause for the keys of a class
     */
    protected String getWhereStringForKeys(ObjectMappingDB omdb, Collection<MetaField> keys)
            throws MetaDataException {
        StringBuilder where = new StringBuilder();

        // Setup the WHERE clause
        for (MetaField f : keys) {
            ColumnDef colDef = (ColumnDef) omdb.getArgDef(f);
            if (colDef == null) {
                throw new MetaDataException("MetaField [" + f
                        + "] has no column mapping defined for [" + omdb + "]");
            }

            if (where.length() > 0) {
                where.append(" AND ");
            }
            where.append(quoteIdent(colDef.getName()));
            where.append("=?");
        }

        return where.toString();
    }

    /**
     * Gets the id clause for a unique transaction
     */
    protected PreparedStatement getCountStatementWhere(Connection c, MetaObject mc,
            ObjectMappingDB omdb, Expression where)
            throws SQLException, MetaDataException {

        // Construct the SELECT query
        StringBuilder query = new StringBuilder();
        query.append("SELECT COUNT(*) FROM ");

        char prefix = 'A';
        BaseTableDef base = (BaseTableDef) omdb.getDBDef();
        while (base != null) {
            // Get the components of the SELECT query
            String tableStr = getProperName(base.getNameDef());
            query.append(tableStr).append(' ').append(prefix);

            if (base instanceof TableDef) {
                // Single physical table per entity (TPH folds subtypes onto the base table
                // via metadata, not a join). End the walk after the one table.
                base = null;
            } else {
                break;
            }
        }

        ArrayList<SQLArg> args = new ArrayList<SQLArg>();

        if (where != null) {
            query.append(" WHERE ").append(getExpressionString(mc, omdb, where, args, "A"));
        }

        PreparedStatement s = c.prepareStatement(query.toString());

        int index = 1;

        StringBuilder bound = null;
        if (log.isDebugEnabled()) {
            bound = new StringBuilder(" ");
        }

        if (where != null) {
            for (SQLArg arg : args) {

                MetaField f = arg.getMetaField();
                Object value = arg.getValue();

                if (log.isDebugEnabled() && index > 1) {
                    bound.append(", ");
                }

                setStatementValue(s, f, index++, value);

                if (log.isDebugEnabled()) {
                    bound.append(f.getName());
                }
            }
        }

        if (log.isDebugEnabled()) {
            log.debug("SQL (" + c.hashCode()
                    + ") - getCountStatementWhere: [ " + query.toString()
                    + bound.toString() + " ]");
        }

        return s;
    }

    /**
     * Gets the id clause for a unique transaction
     */
    protected PreparedStatement getSelectStatementWhere(Connection c, MetaObject mc,
            ObjectMappingDB omdb, Collection<MetaField> fields, QueryOptions options)
            throws SQLException, MetaDataException {

        Expression where = options.getExpression();
        SortOrder order = options.getSortOrder();

        // Construct the SELECT query
        StringBuilder query = new StringBuilder();
        query.append("SELECT ");
        if (options.isDistinct()) {
            query.append("DISTINCT ");
        }

        String fieldStr = getFieldString(omdb, fields, "A");

        query.append(fieldStr);

        query.append(" FROM ");

        char prefix = 'A';
        BaseTableDef base = (BaseTableDef) omdb.getDBDef();
        while (base != null) {
            // Get the components of the SELECT query
            String tableStr = getProperName(base.getNameDef());
            query.append(tableStr).append(' ').append(prefix);

            if (base instanceof TableDef) {
                // Single physical table per entity (TPH folds subtypes onto the base table
                // via metadata, not a join). End the walk after the one table.
                base = null;
            } else {
                break;
            }
        }

        ArrayList<SQLArg> args = new ArrayList<SQLArg>();

        if (where != null) {
            query.append(" WHERE ").append(getExpressionString(mc, omdb, where, args, "A"));
        }

        Range range = options.getRange();
        boolean applyRange = supportsRangeInQuery() && range != null
                && range.getStart() > 0 && range.getEnd() > 0;

        if (applyRange && range.getStart() > range.getEnd()) {
            throw new IllegalArgumentException("The range end (" + range.getEnd() + ") cannot be greater than the start value (" + range.getStart() + ")");
        }

        if (order != null) {
            query.append(" ORDER BY ").append(getOrderString(mc, omdb, order, options.isDistinct()));
        } else if (applyRange && rangeRequiresOrderBy()) {
            // ANSI OFFSET/FETCH (SQL Server 2012+, Oracle 12c+) is only valid
            // when preceded by an ORDER BY. Supply a deterministic fallback when
            // the caller did not specify a sort order.
            query.append(" ").append(getDefaultRangeOrderBy());
        }

        // Add on the range (must follow ORDER BY for OFFSET/FETCH dialects)
        if (applyRange) {
            query.append(" ").append(getRangeString(range));
        }

        if (options.withLock()) {
            query.append(" ").append(getLockString());
        }

        PreparedStatement s = c.prepareStatement(query.toString());

        int index = 1;

        StringBuilder bound = null;
        if (log.isDebugEnabled()) {
            bound = new StringBuilder(" ");
        }

        if (where != null) {
            for (SQLArg arg : args) {

                MetaField f = arg.getMetaField();
                Object value = arg.getValue();

                if (log.isDebugEnabled() && index > 1) {
                    bound.append(", ");
                }

                setStatementValue(s, f, index++, value);

                if (log.isDebugEnabled()) {
                    bound.append(f.getName());
                }
            }
        }

        if (log.isDebugEnabled()) {
            log.debug("SQL (" + c.hashCode()
                    + ") - getSelectStatementWhere: [ " + query.toString()
                    + bound.toString() + " ]");
        }

        return s;
    }

    /**
     * Gets the id clause for a unique transaction
     */
    protected PreparedStatement getDeleteStatementWhere(Connection c,
            MetaObject mc, ObjectMappingDB omdb, Expression where) throws SQLException,
            MetaDataException {

        // Get the components of the SELECT query
        String tableStr = getProperName(omdb.getDBDef().getNameDef());

        // Construct the SELECT query
        StringBuilder query = new StringBuilder("DELETE FROM ");
        query.append(tableStr); //.append( " A");

        ArrayList<SQLArg> args = new ArrayList<SQLArg>();

        if (where != null) {
            query.append(" WHERE ");
            query.append(getExpressionString(mc, omdb, where, args, null));
        }

        PreparedStatement s = c.prepareStatement(query.toString());

        int index = 1;

        StringBuilder bound = log.isDebugEnabled() ? new StringBuilder(" ") : null;

        if (where != null) {
            for (SQLArg arg : args) {

                MetaField f = arg.getMetaField();
                Object value = arg.getValue();

                if (bound != null && index > 1) {
                    bound.append(", ");
                }

                setStatementValue(s, f, index++, value);

                if (bound != null) {
                    bound.append(f.getName());
                }
            }
        }

        if (bound != null) {
            log.debug("SQL (" + c.hashCode()
                    + ") - getDeleteStatementWhere: [ " + query.toString()
                    + bound.toString() + " ]");
        }

        return s;
    }

    /**
     * Sets a specific value on a prepared statement
     */
    /**
     * Binds a value to a prepared-statement parameter via the
     * {@link com.metaobjects.manager.db.codec.JdbcCodecs} registry
     * (FR-003 Plan 4, Debt 1 — ADR-0002). The jsonb pre-check stays here
     * because jsonb serialization depends on driver-local state
     * ({@link #isJsonbField} and {@link #serializeJsonb}), not on field
     * subtype alone.
     *
     * <p>Ordering preservation: in the original ladder, jsonb was checked
     * AFTER explicit field-subtype branches (e.g. StringField) and BEFORE
     * the ObjectField/default branch. Gate the jsonb branch on
     * {@code codec == defaultCodec()} so explicit per-subtype codecs always
     * win, matching prior behavior.
     */
    protected void setStatementValue(PreparedStatement s, MetaField f, int index, Object value) throws SQLException {
        // R6 Plan 2a/2b: physical column-type overrides take precedence over the subtype
        // codec — the underlying field is field.string/field.uuid whose codec would emit
        // the wrong JDBC binding for a native jsonb/uuid column.
        //
        // Open JSON (@dbColumnType: jsonb): bind via Types.OTHER so the Postgres jsonb
        // column accepts the JSON text (a bare setString is rejected by jsonb's strict
        // input typing).
        if (isOpenJsonbField(f)) {
            if (value == null) s.setNull(index, jsonbNullSqlType());
            else bindJsonbParameter(s, index, serializeOpenJsonb(value));
            return;
        }
        // Native array column (dbColumnType slim-and-derive, Phase 1): a `field.string`
        // or `field.uuid` carrying `isArray:true` maps to a Postgres `text[]` / `uuid[]`
        // column. The element type is DERIVED from the field subtype (never declared via
        // the removed @dbColumnType:text_array/uuid_array). Bind a java.sql.Array built
        // from the connection so pgjdbc routes the List to the array column.
        String arrayElemType = nativeArrayElementType(f);
        if (arrayElemType != null) {
            if (INT_ENUM_ARRAY_ELEMENT.equals(arrayElemType)) {
                // An int-backed enum array: each member binds as its declared integer.
                Integer[] ints = value == null ? null
                    : com.metaobjects.manager.db.codec.JdbcCodecs.encodeIntEnumList(f, value);
                if (ints == null) s.setNull(index, Types.ARRAY);
                else s.setArray(index, s.getConnection().createArrayOf("integer", ints));
                return;
            }
            bindNativeArrayParameter(s, index, arrayElemType, value);
            return;
        }
        // Native uuid column (field.uuid OR @dbColumnType: uuid): bind a java.util.UUID
        // (via Types.OTHER) so the value matches the column's uuid type instead of drawing
        // a varchar↔uuid operator-mismatch. Accepts a String or a UUID (insert + WHERE param).
        if (isUuidColumn(f)) {
            if (value == null) {
                s.setNull(index, Types.OTHER);
            } else {
                java.util.UUID uuid = (value instanceof java.util.UUID u)
                    ? u : java.util.UUID.fromString(value.toString());
                s.setObject(index, uuid, Types.OTHER);
            }
            return;
        }
        com.metaobjects.manager.db.codec.JdbcFieldCodec codec = com.metaobjects.manager.db.codec.JdbcCodecs.forField(f);
        if (codec == com.metaobjects.manager.db.codec.JdbcCodecs.defaultCodec() && isJsonbField(f)) {
            // Typed owned-object jsonb (@storage: jsonb): serialize the value object to JSON
            // text and bind through the per-dialect jsonb hook (Postgres → Types.OTHER, since
            // a jsonb column rejects a bare setString; Derby → text VARCHAR). This mirrors the
            // open-jsonb (@dbColumnType: jsonb) bind above; the SP-H roundtrip gate is the first
            // write-path exercise of this branch against a real Postgres jsonb column.
            if (value == null) s.setNull(index, jsonbNullSqlType());
            else bindJsonbParameter(s, index, serializeJsonb(f, value));
            return;
        }
        codec.write(s, f, index, value);
    }

    /**
     * Gets the id clause for a unique transaction
     */
    protected PreparedStatement getInsertStatement(Connection c, MetaObject mc,
            ObjectMappingDB omdb, Object o) throws SQLException, MetaDataException {

        // An unset field the database fills (@dbDefault, now()) is left out of the INSERT: a NULL
        // sent for it would be stored in place of the default. A key OMDB fills itself stays in.
        Collection<MetaField> fields = new ArrayList<>();
        for (MetaField f : omdb.getMetaFields()) {
            int autoType = ((ColumnDef) omdb.getArgDef(f)).getAutoType();
            if (autoType == ColumnDef.AUTO_ID || autoType == ColumnDef.AUTO_UUID
                    || com.metaobjects.database.DatabaseDefault.expression(f) == null || f.getObject(o) != null) {
                fields.add(f);
            }
        }

        // Get the components of the SELECT query
        String tableStr = getProperName(omdb.getDBDef().getNameDef());

        String fieldStr = getFieldString(omdb, fields, false, null);
        String valueStr = getValueStringForFields(omdb, fields);

        // Construct the SELECT query
        String query = "INSERT INTO " + tableStr + " (" + fieldStr + ")"
                + " VALUES (" + valueStr + ")";

        PreparedStatement s = null;

        // Tack on any needed queries to get the keys
        // if ( getDatabaseDriver().getAutoType() == AUTO_DURING )
        // {
        // String add = getDatabaseDriver().getInsertAppendString( mc );
        // if ( add != null && add.length() > 0 ) query += add;

        // s = c.prepareCall( query );
        // }
        // else
        // {
        s = c.prepareStatement(query);
        // }

        StringBuilder bound = new StringBuilder(" ");

        try {
            int j = 1;
            for (MetaField f : fields) {

                ColumnDef colDef = (ColumnDef) omdb.getArgDef(f);

                // Do not use the field if it's an auto id that is set after
                // after creation/update -- only valid on some drivers (MSSQL)
                //if ( colDef.isAutoIncrementor() )
                //	continue;

                // Set the statement id value
                if (colDef.getAutoType() == ColumnDef.AUTO_ID) {
                    f.setString(o, getNextAutoId(c, colDef));
                }
                else if (colDef.getAutoType() == ColumnDef.AUTO_UUID) {
                    // App-side UUID PK: OMDB mints the value before INSERT (no DB
                    // identity / default). DB-portable as a string column.
                    if (f.getString(o) == null) {
                        f.setString(o, java.util.UUID.randomUUID().toString());
                    }
                }
                else if (colDef.isAutoIncrementor()) {
                    continue;
                }
                // Set the create date (if auto)
                //else if ( colDef.getAutoType() == ColumnDef.AUTO_DATE_CREATE ) {
                //	f.setDate( o, new Date() );
                //}

                setStatementValue(s, f, j, f.getObject(o));

                bound.append(bound.length() > 1 ? ", " : "").append(f.getName());

                j++;
            }

            if (log.isDebugEnabled()) {
                log.debug("SQL (" + c.hashCode() + ") - getInsertStatement: ["
                        + query + bound.toString() + "]");
            }

            // Return the prepared statement
            return s;
        } catch (SQLException e) {
            s.close();
            throw e;
        }
    }

    /**
     * Gets the update statement for a unique object
     */
    protected PreparedStatement getUpdateStatement(Connection c, ObjectMappingDB omdb,
            Collection<MetaField> fields, MetaObject mc, Object o, Expression exp)
            throws SQLException {

        Map<MetaField, Object> values = new LinkedHashMap<>();
        for (MetaField f : fields) {
            values.put(f, f.getObject(o));
        }
        return getUpdateStatement(c, omdb, values, mc, exp);
    }

    /**
     * Gets the update statement that writes {@code values} to every row matching {@code exp}
     */
    protected PreparedStatement getUpdateStatement(Connection c, ObjectMappingDB omdb,
            Map<MetaField, Object> values, MetaObject mc, Expression exp)
            throws SQLException {

        Collection<MetaField> fields = values.keySet();

        // WARNING: The query construction should be cached for each MetaClass &
        // field combo

        // validateMetaClass( c, mc );

        // String id = pmc.getId( o );
        //Collection<MetaField> keys = getPrimaryKeys(mc);

        // Get the components of the SELECT query
        String tableStr = getProperName(omdb.getDBDef().getNameDef());

        ArrayList<SQLArg> args = new ArrayList<SQLArg>();

        String setStr = getSetString(omdb, fields);
        String whereStr = getExpressionString(mc, omdb, exp, args, null);

        // Construct the SELECT query
        String query = "UPDATE " + tableStr + " SET " + setStr + " WHERE "
                + whereStr;

        // Used to prevent dirty writes
        //if (dirtyField != null) {
        //	query += " AND ( " + dirtyField.getMetaAttr(COL_REF).getValue() + "=? )";
        //}

        PreparedStatement s = c.prepareStatement(query);

        // ystem.out.println( ">>> QUERY: " + query );

        StringBuilder bound = log.isDebugEnabled() ? new StringBuilder(" ") : null;

        try {
            // Set the update values
            int j = 1;
            for (MetaField f : fields) {

                ColumnDef colDef = (ColumnDef) omdb.getArgDef(f);

                if (colDef.isAutoIncrementor()) {
                    continue;
                }

                // Set the create date (if auto)
                //if ( colDef.getAutoType() == ColumnDef.AUTO_DATE_CREATE ||
                //		colDef.getAutoType() == ColumnDef.AUTO_DATE_UPDATE ) {
                //	f.setDate( o, new Date() );
                //}

                setStatementValue(s, f, j++, values.get(f));

                if (bound != null) {
                    bound.append(j > 2 ? ", " : "").append(f.getName());
                }
            }

            // Set the WHERE clause arguments
            for (SQLArg arg : args) {

                MetaField f = arg.getMetaField();
                Object value = arg.getValue();

                if (bound != null && j > 1) {
                    bound.append(", ");
                }

                setStatementValue(s, f, j++, value);

                // The log names the bound fields, never their values.
                if (bound != null) {
                    bound.append(f.getName());
                }
            }

            // Set the key values - replaced by WHERE clause
            //for (MetaField f : keys) {
            //	setStatementValue(s, f, j++, f.getObject(o));
            //}

            // Used to prevent dirty writes
            //if (dirtyField != null)
            //	setStatementValue(s, dirtyField, j, dirtyFieldValue);

            if (bound != null) {
                log.debug("SQL (" + c.hashCode() + ") - getUpdateStatement: ["
                        + query + bound + "]");
            }

            // Return the prepared statement
            return s;
        } catch (SQLException e) {
            s.close();
            throw e;
        }
    }

    /**
     * Parses an Object returned from the database
     */
    protected void parseObject(ResultSet rs, Collection<MetaField> fields,
            MetaObject mc, Object o) throws SQLException, MetaDataException {
        int j = 1;
        for (MetaField f : fields) {
            parseField(o, f, rs, j++);
        }

        // This should be done in the ObjectManager
        // Update the state of the object
		/*
         * if ( mc instanceof StatefulMetaClass ) { // It was pulled from the
         * database, so it doesn't need to be flagged as modified
         * ((StatefulMetaClass) mc ).setModified( o, false );
         *  // It is also no longer a new item ((StatefulMetaClass) mc ).setNew(
         * o, false ); }
         */
    }

    /**
     * Reads a single column from the ResultSet into the target object via the
     * {@link com.metaobjects.manager.db.codec.JdbcCodecs} registry — the same
     * single source of truth used by {@link #setStatementValue} on the write
     * side (FR-003 Plan 4, Debt 1 — ADR-0002). This replaces the former
     * {@code instanceof} ladder, which had drifted from the write-side codec
     * (e.g. TimeField).
     *
     * <p>The jsonb pre-check mirrors {@code setStatementValue}: jsonb
     * serialization depends on driver-local state ({@link #isJsonbField} /
     * {@link #deserializeJsonb}), not on field subtype alone, and is gated on
     * {@code codec == defaultCodec()} so explicit per-subtype codecs always win.
     */
    private enum FieldReadMode { OPEN_JSONB, NATIVE_INT_ENUM_ARRAY, NATIVE_ARRAY, JSONB_ARRAY, JSONB_SCALAR, UUID, CODEC }

    private static final class FieldReadPlan {
        final FieldReadMode mode;
        final String arrayElemType;
        final com.metaobjects.manager.db.codec.JdbcFieldCodec codec;

        FieldReadPlan(FieldReadMode mode, String arrayElemType, com.metaobjects.manager.db.codec.JdbcFieldCodec codec) {
            this.mode = mode;
            this.arrayElemType = arrayElemType;
            this.codec = codec;
        }
    }

    // Cache key stored on the MetaField's own HybridCache (not inside this driver),
    // so long-lived drivers never pin old MetaField/MetaObject trees across reloads.
    private final String readPlanCacheKey = "omdb.readPlan." + getClass().getName();

    private FieldReadPlan resolveFieldReadPlan(MetaField f) {
        if (f.isFrozen()) {
            FieldReadPlan cached = (FieldReadPlan) f.getCacheValue(readPlanCacheKey);
            if (cached != null) return cached;
        }
        FieldReadPlan plan;
        if (isOpenJsonbField(f)) {
            plan = new FieldReadPlan(FieldReadMode.OPEN_JSONB, null, null);
        } else {
            String arrayElemType = nativeArrayElementType(f);
            if (arrayElemType != null) {
                plan = new FieldReadPlan(
                        INT_ENUM_ARRAY_ELEMENT.equals(arrayElemType)
                                ? FieldReadMode.NATIVE_INT_ENUM_ARRAY
                                : FieldReadMode.NATIVE_ARRAY,
                        arrayElemType, null);
            } else {
                com.metaobjects.manager.db.codec.JdbcFieldCodec codec =
                        com.metaobjects.manager.db.codec.JdbcCodecs.forField(f);
                if (codec == com.metaobjects.manager.db.codec.JdbcCodecs.defaultCodec() && isJsonbField(f)) {
                    plan = new FieldReadPlan(
                            f.isArrayType() ? FieldReadMode.JSONB_ARRAY : FieldReadMode.JSONB_SCALAR,
                            null, null);
                } else if (isUuidColumn(f)) {
                    plan = new FieldReadPlan(FieldReadMode.UUID, null, null);
                } else {
                    plan = new FieldReadPlan(FieldReadMode.CODEC, null, codec);
                }
            }
        }
        if (f.isFrozen()) {
            f.setCacheValue(readPlanCacheKey, plan);
        }
        return plan;
    }

    protected void parseField(Object o, MetaField f, ResultSet rs, int j) throws SQLException {
        FieldReadPlan plan = resolveFieldReadPlan(f);
        switch (plan.mode) {
            case CODEC:
                plan.codec.readInto(o, f, rs, j);
                return;
            case OPEN_JSONB:
                f.setObject(o, rs.getString(j));
                return;
            case NATIVE_INT_ENUM_ARRAY: {
                java.sql.Array sqlArr = rs.getArray(j);
                if (sqlArr == null || rs.wasNull()) {
                    f.setObjectArray(o, null);
                } else {
                    f.setObjectArray(o, com.metaobjects.manager.db.codec.JdbcCodecs.decodeIntEnumList(
                        f, java.util.Arrays.asList((Object[]) sqlArr.getArray())));
                }
                return;
            }
            case NATIVE_ARRAY:
                readNativeArrayInto(o, f, plan.arrayElemType, rs, j);
                return;
            case JSONB_ARRAY: {
                String json = rs.getString(j);
                if (json == null || rs.wasNull()) {
                    f.setObject(o, null);
                } else {
                    f.setObjectArray(o, (java.util.List<?>) deserializeJsonb(f, json));
                }
                return;
            }
            case JSONB_SCALAR: {
                String json = rs.getString(j);
                if (json == null || rs.wasNull()) {
                    f.setObject(o, null);
                } else {
                    f.setObject(o, deserializeJsonb(f, json));
                }
                return;
            }
            case UUID: {
                String v = rs.getString(j);
                if (v == null || rs.wasNull()) {
                    f.setObject(o, null);
                } else {
                    f.setObject(o, v.toLowerCase(java.util.Locale.ROOT));
                }
                return;
            }
        }
    }

    /** SQL clause for {@link Expression#LIKE}; dialect subclasses override for SQLite/MySQL. */
    protected String likeSqlClause() {
        return "LIKE ? ESCAPE '\\'";
    }

    /** Bound parameter for {@link Expression#LIKE}; dialect subclasses override for SQLite GLOB. */
    protected Object likeSqlPattern(Object value) {
        return value == null ? null : normalizeLikePattern(value.toString());
    }

    /** Double any backslash not followed by {@code %}, {@code _}, or {@code \}. */
    protected static String normalizeLikePattern(String pattern) {
        StringBuilder out = new StringBuilder(pattern.length());
        for (int i = 0; i < pattern.length(); i++) {
            char ch = pattern.charAt(i);
            if (ch == '\\') {
                if (i + 1 < pattern.length()) {
                    char next = pattern.charAt(i + 1);
                    if (next == '%' || next == '_' || next == '\\') {
                        out.append('\\').append(next);
                        i++;
                        continue;
                    }
                }
                out.append("\\\\");
            } else {
                out.append(ch);
            }
        }
        return out.toString();
    }

    /** Translate a contract LIKE pattern to a case-sensitive SQLite GLOB pattern. */
    protected static String likePatternToGlob(String pattern) {
        StringBuilder out = new StringBuilder(pattern.length());
        for (int i = 0; i < pattern.length(); i++) {
            char ch = pattern.charAt(i);
            if (ch == '\\') {
                if (i + 1 < pattern.length()) {
                    char next = pattern.charAt(i + 1);
                    if (next == '%' || next == '_' || next == '\\') {
                        out.append(next);
                        i++;
                        continue;
                    }
                }
                out.append('\\');
            } else if (ch == '%') {
                out.append('*');
            } else if (ch == '_') {
                out.append('?');
            } else if (ch == '*' || ch == '?' || ch == '[') {
                out.append('[').append(ch).append(']');
            } else {
                out.append(ch);
            }
        }
        return out.toString();
    }

    // /////////////////////////////////////////////////////
    // TO STRING METHOD
    public String toString() {
        return getClass().getSimpleName();
    }
}
