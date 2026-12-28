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
package com.metaobjects.manager.db;

import com.metaobjects.config.TimersSettings;
import com.metaobjects.field.MetaField;
import com.metaobjects.timers.CallTimers;
import com.metaobjects.manager.StateAwareMetaObject;
import com.metaobjects.object.MetaObject;
import com.metaobjects.reporting.ReportReadModel;
import com.metaobjects.*;
import com.metaobjects.manager.*;
import com.metaobjects.manager.db.codec.KeyText;
import com.metaobjects.manager.db.defs.ColumnDef;
import com.metaobjects.manager.db.driver.*;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.util.MetaDataUtil;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.Collection;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.LinkedList;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Timestamp;
import javax.sql.DataSource;

/**
 * The Object Manager Base is able to add, update, delete, and retrieve objects
 * of those types from a datastore.
 */
public class ObjectManagerDB extends ObjectManager implements DBOperations {

    private static final Logger log = LoggerFactory.getLogger(ObjectManagerDB.class);
    public final static String ALLOW_DIRTY_WRITE = "dbAllowDirtyWrite";
    public final static String DIRTY_WRITE_CHECK_FIELD = "dbDirtyWriteCheckField";
    public final static String POPULATE_FILE = "dbPopulateFile";

    // FR-003 Plan 4 (Debt 2): per-manager atomic mapping caches.
    // Mapping state must NOT live on the shared MetaObject metamodel instance:
    // the loaded metamodel is shared across requests, so a check-then-act on
    // MetaData.cacheValue races under concurrency. computeIfAbsent forbids null
    // values, so we wrap with Optional to represent the legitimate "no mapping"
    // outcome (formerly the has*Map=false case).
    private final ConcurrentHashMap<MetaObject, Optional<ObjectMapping>> createMappings = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<MetaObject, Optional<ObjectMapping>> readMappings = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<MetaObject, Optional<ObjectMapping>> updateMappings = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<MetaObject, Optional<ObjectMapping>> deleteMappings = new ConcurrentHashMap<>();

    private MappingHandler mMappingHandler = null;
    private volatile DatabaseDriver mDriver = null;
    /** Guards lazy initialization of {@link #mDriver} in {@link #getDatabaseDriver()}. */
    private final Object driverInitLock = new Object();
    private DataSource mSource = null;
    private boolean enforceTransaction = false;

    public ObjectManagerDB() {
    }

    /**
     * Handles enforcing transactions on SQL queries
     */
    @Override
    public void setEnforceTransaction(boolean enforce) {
        enforceTransaction = enforce;
    }

    /**
     * Returns whether to enforce transactions
     */
    @Override
    public boolean enforceTransaction() {
        return enforceTransaction;
    }

    /**
     * Checks to see if a transaction exists or not
     */
    protected void checkTransaction(Connection c, boolean throwEx) throws MetaDataException {
        try {
            if (enforceTransaction() && c.getAutoCommit()) {
                MetaDataException me = new MetaDataException("The connection retrieved is not operating under a transaction and transactions are being enforced");
                if (throwEx) {
                    throw me;
                } else {
                    log.warn(me.getMessage(), me);
                }
            }
        } catch (SQLException e) {
            throw new MetaDataException("Error checking connection for transaction enforcement: " + e.getMessage(), e);
        }
    }

    ///////////////////////////////////////////////////////
    // CONNECTION HANDLING METHODS
    //
    /**
     * Retrieves a connection object representing the datastore with enhanced error handling
     */
    @Override
    public ObjectConnection getConnection() throws MetaDataException {
        DataSource ds = getDataSource();
        if (ds == null) {
            throw new IllegalArgumentException("No DataSource was specified for this ObjectManager, cannot request connection");
        }

        try {
            Connection c = ds.getConnection();
            if (c == null) {
                throw new MetaDataException("DataSource returned null connection");
            }
            
            // Verify connection is valid
            if (!c.isValid(5)) { // 5 second timeout
                c.close();
                throw new MetaDataException("Connection is not valid");
            }
            
            return new ObjectConnectionDB(c);
        } catch (SQLException e) {
            throw new MetaDataException("Could not retrieve a connection from the datasource: " + e.getMessage(), e);
        }
    }

    /**
     * Release the Database Connection with improved error handling
     */
    @Override
    public void releaseConnection(ObjectConnection oc) throws MetaDataException {
        if (oc == null) {
            log.warn("Attempting to release null connection");
            return;
        }
        
        try {
            oc.close();
        } catch (Exception e) {
            log.error("Error releasing database connection", e);
            throw new MetaDataException("Failed to release connection properly", e);
        }
    }

    /**
     * Sets the Data Source to use for database connections
     */
    @Override
    public void setDataSource(DataSource ds) {
        mSource = ds;
    }

    /**
     * Retrieves the data source
     */
    @Override
    public DataSource getDataSource() {
        return mSource;
    }

    /**
     * Initializes the ObjectManager
     */
    public void init() throws Exception {
        super.init();

        if (getDataSource() == null) {
            throw new IllegalStateException("No DataSource was specified");
        }
    }

    ///////////////////////////////////////////////////////
    // DATABASE DRIVER METHODS
    //
    @Override
    public void setDriverClass(String className) throws ReflectiveOperationException {
        Class<?> c = Class.forName(className);
        setDatabaseDriver((DatabaseDriver) c.getDeclaredConstructor().newInstance());
    }

    @Override
    public void setDatabaseDriver(Object dd) {
        mDriver = (DatabaseDriver) dd;
        mDriver.setManager(this);
    }

    @Override
    public Object getDatabaseDriver() {
        // Double-checked locking on a volatile field: the common (already-initialized)
        // case is a lock-free volatile read, avoiding contention on this hot CRUD path.
        DatabaseDriver d = mDriver;
        if (d == null) {
            synchronized (driverInitLock) {
                d = mDriver;
                if (d == null) {
                    d = new GenericSQLDriver();
                    d.setManager(this);
                    mDriver = d;
                }
            }
        }
        return d;
    }

    /**
     * Internal method to get the typed database driver
     */
    protected DatabaseDriver getTypedDatabaseDriver() {
        return (DatabaseDriver) getDatabaseDriver();
    }

    ///////////////////////////////////////////////////////
    // PERSISTENCE METHODS
    //
    @Override
    public MappingHandler getDefaultMappingHandler() {
        return new SimpleMappingHandlerDB();
    }

    @Override
    public void setMappingHandler(MappingHandler handler) {
        mMappingHandler = handler;
    }

    @Override
    public MappingHandler getMappingHandler() {
        if (mMappingHandler == null) {
            mMappingHandler = getDefaultMappingHandler();
        }
        return mMappingHandler;
    }

    /**
     * Gets the create mapping
     */
    protected ObjectMapping getCreateMapping(MetaObject mc) {
        return createMappings.computeIfAbsent(mc,
            k -> Optional.ofNullable(getMappingHandler().getCreateMapping(k))).orElse(null);
    }

    /**
     * Gets the read mapping
     */
    protected ObjectMapping getReadMapping(MetaObject mc) {
        // FR-044: a declared report has no fields to map. It is mapped through its read
        // model, and has no read mapping at all when it declares no view (not served).
        if (isDeclaredReport(mc)) {
            ReportReadModel model = ReportReadModel.of(mc);
            return model.isServed() ? getReadMapping(model) : null;
        }
        return readMappings.computeIfAbsent(mc,
            k -> Optional.ofNullable(getMappingHandler().getReadMapping(k))).orElse(null);
    }

    ///////////////////////////////////////////////////////
    // REPORTS (FR-044)
    //

    /** True for an {@code object.report} node as loaded (not its read model). */
    private static boolean isDeclaredReport(MetaObject mc) {
        return ReportReadModel.isReport(mc) && !(mc instanceof ReportReadModel);
    }

    /**
     * The object a READ is planned against. Every object but a report is returned
     * unchanged. An {@code object.report} declares no fields — its read shape is derived
     * from its dimensions and measures — so it is read through its detached
     * {@link ReportReadModel}: ordinary fields (one per derived field) over the report's
     * view. The column mapping, filter and sort resolution, instance construction and the
     * read codecs then see nothing unusual. The model is never attached to the loaded tree.
     *
     * <p>Rows of a report are instances of the returned model: read their values through
     * it ({@code readObjectFor(report).getMetaFields()}), not through the declared node,
     * which has no fields.</p>
     *
     * @throws PersistenceException when the report declares no read-only source: it has a
     *                              shape and no view, so it is not served
     */
    public MetaObject readObjectFor(MetaObject mc) {
        if (!ReportReadModel.isReport(mc)) return mc;
        ReportReadModel model;
        try {
            model = ReportReadModel.of(mc);
        } catch (MetaDataException e) {
            throw new PersistenceException("Report [" + mc.getName() + "] cannot be read: " + e.getMessage(), e);
        }
        if (!model.isServed()) {
            throw new PersistenceException("Report [" + mc.getName() + "] is not served: it declares no"
                + " read-only source, so it has no view to read");
        }
        return model;
    }

    /**
     * Refuse an operation that needs an identity or writes. A report is a compiled view
     * with no primary key: it is listed and counted, nothing else. Checked on the subtype,
     * before any source or mapping check, so a write on a sourceless report is refused as
     * read-only rather than as unserved.
     */
    private static void requireNotReport(MetaObject mc, String operation) {
        if (ReportReadModel.isReport(mc)) {
            throw new PersistenceException(operation + " is not supported on [" + mc.getName()
                + "]: a report is read-only and has no identity (read it with getObjects / getObjectsCount)");
        }
    }

    /**
     * Refuse update or delete on an append-only entity (ADR-0074).
     */
    private static void requireMutable(MetaObject mc, String operation) {
        if (com.metaobjects.object.AppendOnly.isAppendOnly(mc)) {
            throw new PersistenceException(operation + " is not supported on [" + mc.getName()
                + "]: marked @appendOnly: true (rows may only be added, never updated or deleted)");
        }
    }

    /**
     * Gets an object's reference. A report row has no identity, so it has no reference.
     */
    @Override
    public ObjectRef getObjectRef(Object obj) {
        // The same lookup the base method does. An object with no metadata is left to the
        // base, so everything but a report row behaves exactly as it did.
        MetaObject mc = MetaDataUtil.findMetaObject(obj, this);
        if (mc != null) requireNotReport(mc, "getObjectRef");
        return super.getObjectRef(obj);
    }

    /**
     * Gets the update mapping
     */
    protected ObjectMapping getUpdateMapping(MetaObject mc) {
        return updateMappings.computeIfAbsent(mc,
            k -> Optional.ofNullable(getMappingHandler().getUpdateMapping(k))).orElse(null);
    }

    /**
     * Gets the delete mapping. The legacy handler reuses the update mapping for
     * deletes — preserved here to keep behavior identical.
     */
    protected ObjectMapping getDeleteMapping(MetaObject mc) {
        return deleteMappings.computeIfAbsent(mc,
            k -> Optional.ofNullable(getMappingHandler().getUpdateMapping(k))).orElse(null);
    }

    /**
     * Is this a createable class
     */
    public boolean isCreateableClass(MetaObject mc) {
        return getCreateMapping(mc) != null;
    }

    /**
     * Is this a readable class
     */
    public boolean isReadableClass(MetaObject mc) {
        return getReadMapping(mc) != null;
    }

    /**
     * Is this an updateable class
     */
    public boolean isUpdateableClass(MetaObject mc) {
        return getUpdateMapping(mc) != null;
    }

    /**
     * Is this a deleteable class
     */
    public boolean isDeleteableClass(MetaObject mc) {
        return getDeleteMapping(mc) != null;
    }

    /**
     * Parses an Object returned from the database
     */
    protected void parseObject(ResultSet rs, Collection<MetaField> fields, MetaObject mc, Object o) throws SQLException, MetaDataException {
        if (!isReadableClass(mc)) {
            throw new MetaDataException("MetaClass [" + mc + "] is not readable");
        }

        int j = 1;
        for (MetaField f : fields) {
            parseField(o, f, rs, j++);
        }

        if (mc instanceof StateAwareMetaObject) {
            // It was pulled from the database, so it doesn't need to be flagged as modified
            ((StateAwareMetaObject) mc).setModified(o, false);

            // It is also no longer a new item
            ((StateAwareMetaObject) mc).setNew(o, false);
        }
    }

    /**
     * Reads a column into a field on the target object via the
     * {@link com.metaobjects.manager.db.codec.JdbcCodecs} registry
     * (FR-003 Plan 4, Debt 1 — ADR-0002).
     */
    protected void parseField(Object o, MetaField f, ResultSet rs, int j) throws SQLException {
        com.metaobjects.manager.db.codec.JdbcCodecs.forField(f).readInto(o, f, rs, j);
    }

    /**
     * Reset the objects to not be new or modified
     */
    protected void resetObjects(MetaObject mc, Collection<Object> objects) {

        if (!(mc instanceof StateAwareMetaObject)) {
            return;
        }

        // Reset all the objects
        for (Object o : objects) {
            resetObject(mc, o);
        }
    }

    /**
     * Reset the object to not be new or modified
     */
    protected void resetObject(MetaObject mc, Object o) {

        if (mc instanceof StateAwareMetaObject) {

            // It was pulled from the database, so it doesn't need to be flagged as modified
            ((StateAwareMetaObject) mc).setModified(o, false);

            // It is also no longer a new item
            ((StateAwareMetaObject) mc).setNew(o, false);
        }
    }

    private <T> T timeDb(MetaObject mc, String op, java.util.function.Supplier<T> fn) {
        return mc != null && TimersSettings.of(mc).generate()
            ? CallTimers.timedLayer(mc.getName(), op, fn) : fn.get();
    }

    private void timeDbRun(MetaObject mc, String op, Runnable fn) {
        if (mc != null && TimersSettings.of(mc).generate()) {
            CallTimers.timedLayerRun(mc.getName(), op, fn);
        } else {
            fn.run();
        }
    }

    /**
     * Gets the object by the id; throws exception if it did not exist
     */
    @Override
    public Object getObjectByRef(ObjectConnection c, String refStr) {
        ObjectRef ref = getObjectRef(refStr);
        MetaObject mc = ref.getMetaClass();
        return timeDb(mc, "get", () -> getObjectByRefInternal(c, refStr, ref, mc));
    }

    private Object getObjectByRefInternal(ObjectConnection c, String refStr, ObjectRef ref, MetaObject mc) {

        requireNotReport(mc, "getObjectByRef");

        if (!isReadableClass(mc)) {
            throw new PersistenceException("MetaClass [" + mc + "] is not readable");
        }

        ObjectMappingDB readMap = (ObjectMappingDB) getReadMapping(mc);

        Connection conn = (Connection) c.getDatastoreConnection();

        // Check for a valid transaction if enforced
        checkTransaction(conn, false);

        if (log.isDebugEnabled()) {
            log.debug("Loading object [" + mc + "] by reference");
        }

        try {

            // Create the Expression for the Primary Keys. FR-017 TPH: scope to the subtype so a
            // ref-load can't surface a sibling subtype's row from the shared table.
            Expression exp = scopeToSubtype(mc, buildPrimaryKeyExpressionFromRef(mc, ref));

            // Bind the PK expression to the QueryOptions, limited to the first matching row. The
            // expression MUST be set — without it this read is an unfiltered "first row of the
            // table", which (via the deleteObject(getObjectByRef(...)) caller) would delete the
            // wrong object.
            QueryOptions qo = new QueryOptions(exp);
            qo.setRange(1, 1);

            // Read the objects from the database driver
            Collection<Object> objects = getTypedDatabaseDriver().readMany(conn, mc, readMap, qo);

            // Reset the object persistence states
            resetObjects(mc, objects);

            // Return the object if found
            if (objects.size() > 0) {
                return objects.iterator().next();
            } else {
                throw new ObjectNotFoundException(refStr);
            }
        } catch (SQLException e) {
            //log.error( "Unable to load object [" + mc + "] with reference [" + ref + "]: " + e.getMessage(), e );
            throw new PersistenceException("Unable to load object [" + mc + "] by reference: " + kindOf(e), e);
        }
    }

    /**
     * FR-017 TPH: AND the discriminator predicate into a query expression when {@code mc}
     * is a TPH subtype, so the read/count/delete is scoped to the subtype (a row of a
     * different subtype is invisible — the runtime's cross-subtype guard, mirroring the
     * generated per-subtype route's 404). Non-TPH classes return {@code exp} unchanged.
     */
    private Expression scopeToSubtype(MetaObject mc, Expression exp) {
        TphHelper.TphSubtype tph = TphHelper.tphSubtypeOf(mc);
        if (tph == null) return exp;
        Expression disc = new Expression(tph.field(), tph.value());
        // Grouped: an OR in the caller's expression must not escape the discriminator.
        return exp == null ? disc : exp.group().and(disc);
    }

    /**
     * FR-017 TPH: return a DERIVED {@link QueryOptions} with the discriminator AND'd into the
     * expression when {@code mc} is a subtype; otherwise the original {@code options} unchanged
     * (no allocation). Never mutates the caller's options — scoping a read must not have a visible
     * side effect on the argument.
     */
    private QueryOptions scopedOptions(MetaObject mc, QueryOptions options) {
        Expression scoped = scopeToSubtype(mc, options.getExpression());
        if (scoped == options.getExpression()) return options; // non-TPH (or no change) — caller's object
        QueryOptions copy = new QueryOptions(scoped, options.getSortOrder(), options.getRange());
        copy.setDistinct(options.isDistinct());
        copy.setFields(options.getFields());
        copy.setWithLock(options.withLock());
        return copy;
    }

    /**
     * FR-017 TPH: inject a subtype's discriminator value onto {@code obj} before a write (the
     * entity names the subtype; the caller never sets the discriminator field). No-op for a
     * non-TPH class.
     */
    private void injectDiscriminator(MetaObject mc, Object obj) {
        TphHelper.TphSubtype tph = TphHelper.tphSubtypeOf(mc);
        if (tph != null) {
            mc.getMetaField(tph.field()).setString(obj, tph.value());
        }
    }

    /**
     * FR-017 TPH: enforce the subtype scope on a by-PK single-object write ({@code updateObject} /
     * {@code deleteObject}), which go through the driver's PK-based path (no expression hook to AND
     * the discriminator into the WHERE). A cross-subtype PK — a row that exists in the shared table
     * but belongs to a different subtype — is invisible to the subtype scope, so the write must be
     * refused rather than corrupt/delete a sibling subtype's row. Mirrors the Python/TS runtime,
     * which scope the update/delete WHERE by discriminator. No-op for a non-TPH class.
     */
    private void requireInSubtypeScope(ObjectConnection c, MetaObject mc, Object obj) {
        if (TphHelper.tphSubtypeOf(mc) == null) return;
        Connection conn = (Connection) c.getDatastoreConnection();
        ObjectMappingDB mapping = (ObjectMappingDB) getReadMapping(mc);
        Expression exp = scopeToSubtype(mc, buildPrimaryKeyExpressionFromObject(mc, obj));
        try {
            if (getTypedDatabaseDriver().readMany(conn, mc, mapping, new QueryOptions(exp)).isEmpty()) {
                throw new ObjectNotFoundException(obj); // cross-subtype (or absent) — refuse the write
            }
        } catch (SQLException e) {
            throw new PersistenceException("Unable to verify subtype scope for an object of class [" + mc + "]: " + kindOf(e), e);
        }
    }

    /**
     * Delete the objects from the datastore where the field has the specified
     * value
     */
    @Override
    public int deleteObjects(ObjectConnection c, MetaObject mc, Expression exp) {
        return timeDb(mc, "deleteMany", () -> deleteObjectsInternal(c, mc, exp));
    }

    private int deleteObjectsInternal(ObjectConnection c, MetaObject mc, Expression exp) {

        requireNotReport(mc, "deleteObjects");
        requireMutable(mc, "deleteObjects");

        if (!isDeleteableClass(mc)) {
            throw new PersistenceException("MetaClass [" + mc + "] is not deletable");
        }

        exp = scopeToSubtype(mc, exp); // FR-017 TPH: a subtype delete is discriminator-scoped

        ObjectMappingDB mapping = (ObjectMappingDB) getDeleteMapping(mc);

        Connection conn = (Connection) c.getDatastoreConnection();

        // Check for a valid transaction if enforced
        checkTransaction(conn, true);

        if (log.isDebugEnabled()) {
            log.debug("Deleting Objects of Class [" + mc + "]" + (exp == null ? "" : " by expression"));
        }

        //int failures = 0;
        //while( true )
        //{
        try {
            return getTypedDatabaseDriver().deleteMany(conn, mc, mapping, exp);
        } catch (SQLException e) {
            //log.error( "Unable to delete objects of class [" + mc.getName() + "] with expression [" + exp + "]: " + e.getMessage() );
            //if ( ++failures > 5 )
            throw new PersistenceException("Unable to delete objects of class [" + mc.getName() + "]: " + kindOf(e), e);
        }

        // Sleep on a delete failure
        //try { Thread.sleep( 200 * failures ); }
        //catch (InterruptedException e) {}
        //}
    }

    /**
     * One {@code UPDATE ... SET ... WHERE ...}, returning the number of rows it wrote.
     *
     * <p>An empty expression is refused, so a whole-table write is never an accident. Values are
     * converted to each field's native type and {@code auto: update} fields are stamped, as
     * {@link #updateObject} does. No object is loaded, so persistence listeners do not fire. A
     * TPH subtype writes only its own rows, and its discriminator is never written.</p>
     */
    @Override
    public int updateObjects(ObjectConnection c, MetaObject mc, Expression exp, Map<String, Object> values) {
        return timeDb(mc, "updateMany", () -> updateObjectsInternal(c, mc, exp, values));
    }

    private int updateObjectsInternal(ObjectConnection c, MetaObject mc, Expression exp, Map<String, Object> values) {

        requireNotReport(mc, "updateObjects");
        requireMutable(mc, "updateObjects");

        if (!isUpdateableClass(mc)) {
            throw new PersistenceException("MetaClass [" + mc + "] is not writeable");
        }
        if (exp == null) {
            throw new IllegalArgumentException("updateObjects on [" + mc.getName()
                    + "] requires a non-empty expression");
        }

        ObjectMappingDB mapping = (ObjectMappingDB) getUpdateMapping(mc);
        Map<MetaField, Object> columns = updateValues(c, mc, mapping, values);
        if (columns.isEmpty()) {
            throw new IllegalArgumentException("updateObjects on [" + mc.getName()
                    + "] has no writable field to set");
        }

        Connection conn = (Connection) c.getDatastoreConnection();

        // Check for a valid transaction if enforced
        checkTransaction(conn, true);

        try {
            return getTypedDatabaseDriver().updateMany(conn, mc, mapping, columns, scopeToSubtype(mc, exp));
        } catch (SQLException e) {
            throw new PersistenceException("Unable to update objects of class [" + mc.getName() + "]: " + kindOf(e), e);
        }
    }

    /**
     * The fields a filtered update sets, with native values. They pass through a carrier object so
     * conversion and auto-field stamping are the ones a single update uses.
     */
    private Map<MetaField, Object> updateValues(ObjectConnection c, MetaObject mc, ObjectMappingDB mapping,
                                                Map<String, Object> values) {
        Object carrier = getNewObject(mc);
        Set<MetaField> fields = new LinkedHashSet<>();
        java.util.List<MetaField> onCreate = getOnCreateFields(mc);
        for (Map.Entry<String, Object> e : values.entrySet()) {
            MetaField f = mc.getMetaField(e.getKey()); // throws on a name the class does not have
            if (onCreate.contains(f) || isAutoSetOnUpdate(f)) continue; // onCreate is immutable; onUpdate is stamped below
            f.setObject(carrier, e.getValue());
            fields.add(f);
        }
        handleAutoFields(c, mc, carrier, AUTO_PRIOR, UPDATE);
        for (MetaField f : getAutoFields(mc)) {
            if (isAutoUpdateField(f)) fields.add(f);
        }

        TphHelper.TphSubtype tph = TphHelper.tphSubtypeOf(mc);
        Map<MetaField, Object> columns = new LinkedHashMap<>();
        for (MetaField f : fields) {
            if (tph != null && tph.field().equals(f.getName())) continue;
            if (!mapping.isInThisMap(f) || ((ColumnDef) mapping.getArgDef(f)).isAutoIncrementor()) continue;
            columns.put(f, f.getObject(carrier));
        }
        return columns;
    }

    /**
     * Gets the total count of objects with the specified search criteria
     */
    @Override
    public long getObjectsCount(ObjectConnection c, MetaObject mc, Expression exp) throws MetaDataException {
        return timeDb(mc, "count", () -> getObjectsCountInternal(c, mc, exp));
    }

    private long getObjectsCountInternal(ObjectConnection c, MetaObject mc, Expression exp) throws MetaDataException {
        mc = readObjectFor(mc); // FR-044: a report is counted through its read model

        if (!isReadableClass(mc)) {
            throw new PersistenceException("MetaClass [" + mc + "] is not persistable");
        }

        Connection conn = (Connection) c.getDatastoreConnection();

        ObjectMappingDB mapping = (ObjectMappingDB) getReadMapping(mc);

        // Check for a valid transaction if enforced
        checkTransaction(conn, false);

        exp = scopeToSubtype(mc, exp); // FR-017 TPH: a subtype count is discriminator-scoped

        try {
            // Read the objects
            return getTypedDatabaseDriver().getCount(conn, mc, mapping, exp);
        } catch (SQLException e) {
            throw new PersistenceException("Unable to get objects count of class [" + mc.getName() + "]: " + kindOf(e), e);
        }
    }

    /**
     * Gets the objects by the field with the specified search criteria
     */
    @Override
    public Collection<?> getObjects(ObjectConnection c, MetaObject mc, QueryOptions options) throws MetaDataException {
        return timeDb(mc, "list", () -> getObjectsInternal(c, mc, options));
    }

    private Collection<?> getObjectsInternal(ObjectConnection c, MetaObject mc, QueryOptions options) throws MetaDataException {
        mc = readObjectFor(mc); // FR-044: a report is read through its read model

        if (!isReadableClass(mc)) {
            throw new PersistenceException("MetaClass [" + mc + "] is not persistable");
        }

        Connection conn = (Connection) c.getDatastoreConnection();

        ObjectMappingDB mapping = (ObjectMappingDB) getReadMapping(mc);

        // Check for a valid transaction if enforced
        checkTransaction(conn, false);

        // FR-017 TPH: a subtype read is discriminator-scoped (a row of a different subtype is
        // invisible); the base entity (no @discriminatorValue) reads the whole table. Scope into a
        // DERIVED options object — never mutate the caller's QueryOptions.
        options = scopedOptions(mc, options);

        //int failures = 0;
        //while( true )
        //{
        try {
            // Read the objects
            Collection<Object> objects = getTypedDatabaseDriver().readMany(conn, mc, mapping, options);

            // Reset the object persistence states
            resetObjects(mc, objects);

            // Return the objects
            return objects;
        } catch (SQLException e) {
            //log.error( "Unable to load objects of class [" + mc.getName() + "]: " + e.getMessage() );

            //if ( ++failures > 5 )
            throw new PersistenceException("Unable to get objects of class [" + mc.getName() + "]: " + kindOf(e), e);
        }

        // Sleep on a read failure
        //try { Thread.sleep( 200 * failures ); }
        //catch (InterruptedException e) {}
        //}
    }

    /**
     * Load the specified object from the database
     */
    public void loadObject(ObjectConnection c, Object o) throws MetaDataException {
        MetaObject mc = getMetaObjectFor(o);
        timeDbRun(mc, "load", () -> loadObjectInternal(c, o, mc));
    }

    private void loadObjectInternal(ObjectConnection c, Object o, MetaObject mc) throws MetaDataException {

        requireNotReport(mc, "loadObject");

        // If it's not a readable class throw an exception
        if (!isReadableClass(mc)) {
            throw new PersistenceException("MetaClass [" + mc + "] is not persistable");
        }

        // Get the read mapping
        ObjectMappingDB mapping = (ObjectMappingDB) getReadMapping(mc);

        // Get the connection
        Connection conn = (Connection) c.getDatastoreConnection();

        // Check for a valid transaction if enforced
        checkTransaction(conn, false);

        if (log.isDebugEnabled()) {
            log.debug("Loading object of class [" + mc + "]");
        }

        // Create the Expression for the Primary Keys (FR-017 TPH: AND the discriminator so a
        // subtype load can't read a sibling subtype's row sharing the single table).
        Expression exp = scopeToSubtype(mc, buildPrimaryKeyExpressionFromObject(mc, o));

        // Try to read the object
        try {
            // Read the object from the mapping
            boolean found = getTypedDatabaseDriver().read(conn, mc, mapping, o, exp);

            // If not found throw an exception
            if (!found) {
                throw new ObjectNotFoundException(o);
            }

            // Reset the object after it's loaded
            resetObject(mc, o);
        } catch (SQLException e) {
            //log.error( "Unable to load object [" + o + "]: " + e.getMessage(), e );
            throw new PersistenceException("Unable to load object of class [" + mc + "]: " + kindOf(e), e);
        }
    }

    /**
     * Add the specified object to the datastore
     */
    @Override
    public void createObject(ObjectConnection c, Object obj) throws PersistenceException {
        MetaObject mc = getMetaObjectFor(obj);
        timeDbRun(mc, "create", () -> createObjectInternal(c, obj, mc));
    }

    private void createObjectInternal(ObjectConnection c, Object obj, MetaObject mc) throws PersistenceException {
        Connection conn = (Connection) c.getDatastoreConnection();

        // Check for a valid transaction if enforced
        checkTransaction(conn, true);

        requireNotReport(mc, "createObject");

        if (!isCreateableClass(mc)) {
            throw new PersistenceException("Object of class [" + mc + "] is not createable");
        }

        // FR-017 TPH: a subtype create injects its discriminator value (the entity names
        // the subtype; the caller never sets it) BEFORE the write so it persists.
        injectDiscriminator(mc, obj);

        // Get the create mapping
        ObjectMappingDB mapping = (ObjectMappingDB) getCreateMapping(mc);

        //verifyObjectManager( obj );

        prePersistence(c, mc, obj, CREATE);

        if (log.isDebugEnabled()) {
            log.debug("Adding object of class [" + mc + "]");
        }

        try {
            if (!getTypedDatabaseDriver().create(conn, mc, mapping, obj)) {
                throw new PersistenceException("No rows created for object of class [" + mc + "]");
            }

            postPersistence(c, mc, obj, CREATE);
        } catch (SQLException e) {
            //log.error( "Unable to add object of class [" + mc + "]: " + e.getMessage() );
            throw new PersistenceException("Unable to add object of class [" + mc + "]: " + kindOf(e), e);
        }
    }

    /**
     * Update the specified object in the datastore
     */
    public void updateObject(ObjectConnection c, Object obj) throws PersistenceException {
        MetaObject mc = getMetaObjectFor(obj);
        timeDbRun(mc, "update", () -> updateObjectInternal(c, obj, mc));
    }

    private void updateObjectInternal(ObjectConnection c, Object obj, MetaObject mc) throws PersistenceException {
        Connection conn = (Connection) c.getDatastoreConnection();

        // Check for a valid transaction if enforced
        checkTransaction(conn, true);

        // Get the metaclass and make sure it is updateable
        requireNotReport(mc, "updateObject");
        requireMutable(mc, "updateObject");
        if (!isUpdateableClass(mc)) {
            throw new PersistenceException("Object of class [" + mc + "] is not writeable");
        }

        // FR-017 TPH: refuse a cross-subtype by-PK update (the driver writes by PK only, so without
        // this a subtype VO could overwrite a sibling subtype's row in the shared table).
        requireInSubtypeScope(c, mc, obj);

        // check the object manager
        //verifyObjectManager( obj );

        // Get the update mapping
        ObjectMappingDB mapping = (ObjectMappingDB) getUpdateMapping(mc);

        // Check whether there are dirty writes
        boolean allowsDirtyWrites = allowsDirtyWrites(mc);

        MetaField dirtyField = null;
        Object dirtyFieldValue = null;

        // If we don't allow dirty writes then get the field we're filtering from
        if (!allowsDirtyWrites) {
            dirtyField = getDirtyField(mc);
            dirtyFieldValue = dirtyField.getObject(obj);
        }

        if (log.isDebugEnabled()) {
            log.debug("Updating object of class [" + mc + "]");
        }

        // Run the pre-peristence methods
        prePersistence(c, mc, obj, UPDATE);

        // Get the modified fields
        Collection<MetaField> fields = mc.getMetaFields(); //mapping.getMetaFields();
        if (mc instanceof StateAwareMetaObject) {
            fields = getModifiedPersistableFields((StateAwareMetaObject) mc, fields, obj);
        }
        // @autoSet: onCreate is write-once on insert — never overwrite it on update.
        java.util.List<MetaField> writableFields = new java.util.ArrayList<>(fields);
        writableFields.removeAll(getOnCreateFields(mc));
        fields = writableFields;

        // If nothing needs to be persisted, then don't bother
        if (fields.size() == 0) {
            if (log.isDebugEnabled()) {
                log.debug("No need to update object of class [" + mc + "]");
            }
            return;
        }

        try {
            // Update the object
            if (!getTypedDatabaseDriver().update(conn, mc, mapping, obj, fields, getPrimaryKeys(mc), dirtyField, dirtyFieldValue)) {

                // If no dirty writes, see if that was the issue
                if (!allowsDirtyWrites) {

                    mapping = (ObjectMappingDB) getReadMapping(mc);

                    // Create the Expression for the Primary Keys
                    Expression exp = buildPrimaryKeyExpressionFromObject(mc, obj);

                    Collection<Object> results = getTypedDatabaseDriver().readMany(conn, mc, mapping, new QueryOptions(exp));
                    if (results.size() > 0) {
                        throw new DirtyWriteException(obj);
                    }
                }

                throw new ObjectNotFoundException(obj);
            }

            postPersistence(c, mc, obj, UPDATE);
        } catch (SQLException e) {
            //log.error( "Unable to update object of class [" + mc + "]: " + e.getMessage() );
            throw new PersistenceException("Unable to update object of class [" + mc + "]: " + kindOf(e), e);
        }
    }

    /**
     * Delete the specified object from the datastore
     */
    public void deleteObject(ObjectConnection c, Object obj) throws PersistenceException {
        MetaObject mc = getMetaObjectFor(obj);
        timeDbRun(mc, "delete", () -> deleteObjectInternal(c, obj, mc));
    }

    private void deleteObjectInternal(ObjectConnection c, Object obj, MetaObject mc) throws PersistenceException {
        Connection conn = (Connection) c.getDatastoreConnection();

        // Check for a valid transaction if enforced
        checkTransaction(conn, true);

        requireNotReport(mc, "deleteObject");
        requireMutable(mc, "deleteObject");

        if (!isDeleteableClass(mc)) {
            throw new PersistenceException("Object of class [" + mc + "] is not deleteable");
        }

        //verifyObjectManager( obj );

        // FR-017 TPH: refuse a cross-subtype by-PK delete (the driver deletes by PK only, so without
        // this a subtype VO could delete a sibling subtype's row in the shared table).
        requireInSubtypeScope(c, mc, obj);

        // Get the update mapping
        ObjectMappingDB mapping = (ObjectMappingDB) getDeleteMapping(mc);

        // Check whether there are dirty writes
        boolean allowsDirtyWrites = allowsDirtyWrites(mc);

        //MetaField dirtyField = null;
        //Object dirtyFieldValue = null;

        // If we don't allow dirty writes then get the field we're filtering from
        //if ( !allowsDirtyWrites ) {
        //dirtyField = getDirtyField( mc );
        //dirtyFieldValue = dirtyField.getObject( obj );
        //}

        prePersistence(c, mc, obj, DELETE);

        if (log.isDebugEnabled()) {
            log.debug("Deleting object of class [" + mc + "]");
        }

        try {
            boolean success = getTypedDatabaseDriver().delete(conn, mc, mapping, obj, getPrimaryKeys(mc));

            if (!success) {

                // If no dirty writes, see if that was the issue
                if (!allowsDirtyWrites) {

                    // Create the Expression for the Primary Keys
                    Expression exp = buildPrimaryKeyExpressionFromObject(mc, obj);

                    Collection<Object> results = getTypedDatabaseDriver().readMany(conn, mc, mapping, new QueryOptions(exp));
                    if (results.size() > 0) {
                        throw new DirtyWriteException(obj);
                    }
                }

                throw new ObjectNotFoundException(obj);
            }

            postPersistence(c, mc, obj, DELETE);
        } catch (SQLException e) {
            //log.error( "Unable to delete object of class [" + mc + "]: " + e.getMessage() );
            throw new PersistenceException("Unable to delete object of class [" + mc + "]: " + kindOf(e), e);
        }
    }

    /**
     * Returns whether a MetaClass allows dirty writes
     */
    @Override
    public boolean allowsDirtyWrites(MetaObject mc) {
        if (!mc.hasMetaAttr(ALLOW_DIRTY_WRITE)
                || !("false".equals(mc.getMetaAttr(ALLOW_DIRTY_WRITE).getValue()))) {
            return true;
        } else {
            return false;
        }
    }

    /**
     * Gets the name of the dirty field of a metaclass
     */
    protected MetaField getDirtyField(MetaObject mc) {
        final String KEY = "getDirtyField()";

        MetaField field = (MetaField) mc.getCacheValue(KEY);

        if (field == null) {
            if (mc.hasMetaAttr(DIRTY_WRITE_CHECK_FIELD)) {
                field = mc.getMetaField(mc.getMetaAttr(DIRTY_WRITE_CHECK_FIELD).getValue().toString());
            } else {
                for (MetaField f : getAutoFields(mc)) {
                    if (isAutoUpdateField(f)) {
                        field = f;
                        break;
                    }
                }
            }

            if (field == null) {
                throw new MetaDataException("No MetaField that is useable to prevent dirty writes was found");
            }

            mc.setCacheValue(KEY, field);
        }

        return field;
    }

    ///**
    // * Retrieves the value of the dirty field for an object
    // */
    //protected Object getDirtyFieldValue( MetaClass mc, Object obj ) {
    //	return getDirtyField( mc ).getObject( obj );
    //}
    //private Cache<String,String> mOQLCache = new Cache<String,String>( true, 900, 3600 );
    protected PreparedStatement getPreparedStatement(Connection c, String query, Collection<?> args) throws MetaDataException, SQLException {
        String sql = query; // (String) mOQLCache.get( query );

        // If it's not in the cache, then parse it and put it there
        //if ( sql == null )
        //{
        //Map<String,MetaClass> m = getMetaClassMap( query );

        //if ( m.size() > 0 ) {
        //	sql = convertToSQL( query, m );
        //}
        //else sql = query;

        //mOQLCache.put( query, sql );
        //}

        PreparedStatement s = c.prepareStatement(sql);

        if (args != null) {
            int i = 1;
            for (Object o : args) {
                if (o instanceof Boolean) {
                    s.setBoolean(i, (Boolean) o);
                } else if (o instanceof Byte) {
                    s.setByte(i, (Byte) o);
                } else if (o instanceof Short) {
                    s.setShort(i, (Short) o);
                } else if (o instanceof Integer) {
                    s.setInt(i, (Integer) o);
                } else if (o instanceof Long) {
                    s.setLong(i, (Long) o);
                } else if (o instanceof Float) {
                    s.setFloat(i, (Float) o);
                } else if (o instanceof Double) {
                    s.setDouble(i, (Double) o);
                } else if (o instanceof Date) {
                    s.setTimestamp(i, new Timestamp(((Date) o).getTime()));
                } else if (o == null) {
                    s.setString(i, null);
                } else {
                    s.setString(i, o.toString());
                }

                // Increment the i
                i++;
            }
        }

        return s;
    }

    /**
     * What a log line or an exception message says of a failed statement: the kind of error, never the
     * driver's own text. A database quotes the row it refused ({@code Key (email)=(a@b.c) already
     * exists}), and a row may hold a credential. The driver's exception stays the cause.
     */
    static String kindOf(SQLException e) {
        return e.getClass().getSimpleName() + ", SQLState " + e.getSQLState() + ", vendor code " + e.getErrorCode();
    }

    private static int countOf(Collection<?> arguments) {
        return arguments == null ? 0 : arguments.size();
    }

    @Override
    public int execute(ObjectConnection c, String query, Collection<?> arguments) throws MetaDataException {
        Connection conn = (Connection) c.getDatastoreConnection();

        // Check for a valid transaction if enforced
        checkTransaction(conn, true);

        try {
            PreparedStatement s = getPreparedStatement(conn, query, arguments);

            try {
                if (log.isDebugEnabled()) {
                    log.debug("SQL (" + conn.hashCode() + ") - execute: [" + query + "] with " + countOf(arguments) + " argument(s)");
                }

                return s.executeUpdate();
            } finally {
                s.close();
            }
        } catch (SQLException e) {
            log.error("Unable to execute object query [" + query + "]: " + kindOf(e));
            throw new MetaDataException("Unable to execute object query [" + query + "]", e);
        }
    }

    protected MetaField getFieldForColumn(MetaObject resultClass, ObjectMapping mapping, String col) throws MetaDataException {

        MetaField rc = null;

        // First check against the read mapping
        if (mapping != null) {
            rc = mapping.getField(col);
        }

        // Next try to match by the metafield name
        if (rc == null) {
            try {
                rc = resultClass.getMetaField(col);
            } catch (MetaDataNotFoundException e) {
            }
        }

        return rc;
    }

    /**
     * The object an OQL query names as its result class ({@code [Name] SELECT ...}).
     * Resolved through the loader registry, as it always was; a seam so a manager wired to
     * a specific loader can resolve the name against it.
     */
    protected MetaObject findResultClass(String className) throws MetaDataNotFoundException {
        return MetaDataUtil.findMetaObjectByName(className, this);
    }

    /**
     * Executes the specified query and maps it to the given object.
     *
     * String oql = "[" + Product.CLASSNAME + "]" + " SELECT {P.*}, {M.name} AS
     * manuName" + " FROM [" + Product.CLASSNAME + "=P]," + " [" +
     * Manufacturer.CLASSNAME + "=M]" + " WHERE {M.id}={P.manuId} AND {M.id} >
     * ?";
     *
     * String oql = "[{min:int,max:int,num:int}]" + " SELECT MIN({extra2}) AS
     * min, MAX({extra2}) AS max, COUNT(1) AS num" + " FROM [" +
     * Product.CLASSNAME + "]";
     */
    @Override
    public Collection<?> executeQuery(ObjectConnection c, String query, Collection<?> arguments) throws MetaDataException {
        Connection conn = (Connection) c.getDatastoreConnection();

        // Check for a valid transaction if enforced
        checkTransaction(conn, false);


        try {
            MetaObject resultClass = null;

            query = query.trim();
            if (query.startsWith("[")) {
                int i = query.indexOf("]");
                if (i <= 0) {
                    throw new MetaDataException("OQL does not contain a closing ']': [" + query + "]");
                }

                String className = query.substring(1, i).trim();
                query = query.substring(i + 1).trim();

                resultClass = findResultClass(className);
            } else {
                throw new MetaDataException("OQL does not contain a result set definition using []'s or {}'s: [" + query + "]");
            }

            PreparedStatement s = getPreparedStatement(conn, query, arguments);

            try {
                if (log.isDebugEnabled()) {
                    log.debug("SQL (" + conn.hashCode() + ") - executeQuery: [" + query + "] with " + countOf(arguments) + " argument(s)");
                }

                ResultSet rs = s.executeQuery();

                LinkedList<Object> data = new LinkedList<Object>();
                try {
                    // FR-044: a declared report has no fields, so its rows are built from its
                    // read model (one field per derived field). In OQL the author supplies the
                    // SQL, so a sourceless report is a legitimate result shape too: it has a
                    // model and simply no mapping, and columns bind by derived field name.
                    if (ReportReadModel.isReport(resultClass)) resultClass = ReportReadModel.of(resultClass);
                    ObjectMappingDB mapping = (ObjectMappingDB) getReadMapping(resultClass);

                    while (rs.next()) {
                        Object o = resultClass.newInstance();

                        for (int i = 1; i <= rs.getMetaData().getColumnCount(); i++) {
                            String col = rs.getMetaData().getColumnName(i);

                            MetaField mf = getFieldForColumn(resultClass, mapping, col);

                            if (mf != null) {
                                parseField(o, mf, rs, i);
                            }
                        }

                        data.add(o);
                    }

                    return data;
                } finally {
                    rs.close();
                }
            } finally {
                s.close();
            }
        } catch (SQLException e) {
            log.error("Unable to execute object query [" + query + "]: " + kindOf(e));
            throw new MetaDataException("Unable to execute object query [" + query + "]: " + kindOf(e), e);
        }
    }

    ///////////////////////////////////////////////////////
    // BULK OPERATIONS OPTIMIZATION
    //
    
    /**
     * Enhanced bulk object creation using database-specific batch operations
     */
    @Override
    public void createObjectsBulk(ObjectConnection c, MetaObject mc, Collection<Object> objects) throws MetaDataException {
        timeDbRun(mc, "createBulk", () -> createObjectsBulkInternal(c, mc, objects));
    }

    private void createObjectsBulkInternal(ObjectConnection c, MetaObject mc, Collection<Object> objects) throws MetaDataException {
        requireNotReport(mc, "createObjectsBulk");
        if (!isCreateableClass(mc)) {
            throw new PersistenceException("Object of class [" + mc + "] is not createable");
        }
        
        Connection conn = (Connection) c.getDatastoreConnection();
        checkTransaction(conn, true);

        ObjectMappingDB mapping = (ObjectMappingDB) getCreateMapping(mc);

        // FR-017 TPH: inject the discriminator on every row before the bulk write (parallel to createObject).
        for (Object obj : objects) injectDiscriminator(mc, obj);

        try {
            // Use database driver for bulk creation if supported
            if (getDatabaseDriver() instanceof BulkOperationSupport bulkDriver) {
                for (Object obj : objects) handleAutoFields(c, mc, obj, AUTO_PRIOR, CREATE);
                bulkDriver.createBulk(conn, mc, mapping, objects);
            } else {
                // Fallback to individual creates inside a single transaction
                createObjectsBatchFallback(c, mc, mapping, objects);
            }
        } catch (SQLException e) {
            throw new PersistenceException("Unable to bulk create objects of class [" + mc + "]: " + kindOf(e), e);
        }
    }
    
    /**
     * Enhanced bulk object updates using database-specific batch operations
     */
    @Override
    public void updateObjectsBulk(ObjectConnection c, MetaObject mc, Collection<Object> objects) throws MetaDataException {
        timeDbRun(mc, "updateBulk", () -> updateObjectsBulkInternal(c, mc, objects));
    }

    private void updateObjectsBulkInternal(ObjectConnection c, MetaObject mc, Collection<Object> objects) throws MetaDataException {
        requireNotReport(mc, "updateObjectsBulk");
        requireMutable(mc, "updateObjectsBulk");
        if (!isUpdateableClass(mc)) {
            throw new PersistenceException("Object of class [" + mc + "] is not updateable");
        }
        
        Connection conn = (Connection) c.getDatastoreConnection();
        checkTransaction(conn, true);
        
        ObjectMappingDB mapping = (ObjectMappingDB) getUpdateMapping(mc);

        // FR-017 TPH: refuse any cross-subtype row up front (covers both the native bulk path and
        // the per-object fallback) so a bulk update can't corrupt a sibling subtype's row by PK.
        for (Object obj : objects) requireInSubtypeScope(c, mc, obj);

        try {
            // Use database driver for bulk updates if supported
            if (getDatabaseDriver() instanceof BulkOperationSupport bulkDriver) {
                boolean hasOnCreate = !getOnCreateFields(mc).isEmpty();
                for (Object obj : objects) {
                    if (hasOnCreate) {
                        Expression exp = scopeToSubtype(mc, buildPrimaryKeyExpressionFromObject(mc, obj));
                        for (Object stored : getTypedDatabaseDriver().readMany(conn, mc, mapping, new QueryOptions(exp))) {
                            keepStoredOnCreate(mc, stored, obj);
                        }
                    }
                    handleAutoFields(c, mc, obj, AUTO_PRIOR, UPDATE);
                }
                bulkDriver.updateBulk(conn, mc, mapping, objects);
            } else {
                // Fallback to individual updates
                for (Object obj : objects) {
                    updateObject(c, obj);
                }
            }
        } catch (SQLException e) {
            throw new PersistenceException("Unable to bulk update objects of class [" + mc + "]: " + kindOf(e), e);
        }
    }
    
    /**
     * Batch fallback for create operations when the driver provides no native
     * bulk support. Runs the whole batch as a single all-or-nothing
     * transaction: any failure rolls back every row, so the datastore is never
     * left with a partially-applied batch. The live {@link ObjectConnection} is
     * passed to the pre/post-persistence hooks (previously {@code null}), so
     * auto-field handlers and event listeners see the same connection a single
     * {@link #createObject} would give them.
     *
     * <p>The per-1000-row mid-commit of the prior implementation was removed:
     * intermediate commits made earlier chunks unextractable on a later
     * failure, defeating atomicity.
     *
     * <p><strong>Transaction ownership.</strong> Commit / rollback / auto-commit
     * restore are performed ONLY when this method opened the transaction (the
     * connection arrived with auto-commit on). When the caller already owns the
     * transaction — e.g. inside an {@code ObjectManager.inTransaction(...)} lambda
     * which sets auto-commit off — this method commits nothing, rolls back nothing,
     * and lets exceptions propagate so the caller's transaction boundary stays
     * authoritative (no premature commit, no double rollback). This mirrors single
     * {@link #createObject}, which never manages a commit of its own.
     */
    private void createObjectsBatchFallback(ObjectConnection c, MetaObject mc, ObjectMappingDB mapping, Collection<Object> objects) throws SQLException {
        Connection conn = (Connection) c.getDatastoreConnection();

        boolean originalAutoCommit = conn.getAutoCommit();
        if (originalAutoCommit) {
            conn.setAutoCommit(false);
        }

        try {
            for (Object obj : objects) {
                prePersistence(c, mc, obj, CREATE);

                if (!getTypedDatabaseDriver().create(conn, mc, mapping, obj)) {
                    throw new PersistenceException("No rows created for object of class [" + mc + "]");
                }

                postPersistence(c, mc, obj, CREATE);
            }

            // Only commit when THIS method opened the transaction. If the caller
            // arrived already non-autocommit (e.g. inside an inTransaction lambda),
            // the boundary is theirs to manage — committing here would prematurely
            // commit the outer unit of work.
            if (originalAutoCommit) {
                conn.commit();
            }
        } catch (SQLException | RuntimeException e) {
            // All-or-nothing: undo every row inserted in this batch — but only when
            // we own the transaction. When the caller owns it, let the exception
            // propagate untouched (the caller rolls back); rolling back here would
            // double-rollback the outer transaction.
            if (originalAutoCommit) {
                try {
                    conn.rollback();
                } catch (SQLException rollbackEx) {
                    e.addSuppressed(rollbackEx);
                }
            }
            throw e;
        } finally {
            // Restore original auto-commit
            if (originalAutoCommit) {
                conn.setAutoCommit(true);
            }
        }
    }

    ///////////////////////////////////////////////////////
    // UTILITY METHODS FOR EXPRESSION BUILDING

    /**
     * Build an Expression chain for primary keys with values from an object reference
     * @param mc MetaObject to get primary keys from
     * @param ref ObjectRef containing the key values
     * @return Expression chain combining all primary key conditions
     * @throws PersistenceException if MetaObject has no primary keys
     */
    protected Expression buildPrimaryKeyExpressionFromRef(MetaObject mc, ObjectRef ref) throws PersistenceException {
        Expression exp = null;
        int i = 0;
        
        for (MetaField mf : getPrimaryKeys(mc)) {
            if (i >= ref.getIds().length) {
                throw new IllegalArgumentException("Invalid object reference for MetaObject [" + mc.getName()
                        + "]: expected " + getPrimaryKeys(mc).size() + " key id(s), got " + ref.getIds().length);
            }
            // A numeric key is read only from canonical decimal text (KeyText); string/uuid keys pass through.
            Expression e = new Expression(mf.getName(), KeyText.coerce(mf, ref.getIds()[i]));
            if (exp == null) {
                exp = e;
            } else {
                exp = exp.and(e);
            }
            i++;
        }
        
        if (exp == null) {
            throw new PersistenceException("MetaObject [" + mc + "] has no primary keys");
        }
        
        return exp;
    }

    /**
     * Build an Expression chain for primary keys with values from an object
     * @param mc MetaClass to get primary keys from
     * @param obj Object containing the key values
     * @return Expression chain combining all primary key conditions
     * @throws PersistenceException if MetaObject has no primary keys
     */
    protected Expression buildPrimaryKeyExpressionFromObject(MetaObject mc, Object obj) throws PersistenceException {
        Expression exp = null;
        
        for (MetaField mf : getPrimaryKeys(mc)) {
            Expression e = new Expression(mf.getName(), mf.getObject(obj));
            if (exp == null) {
                exp = e;
            } else {
                exp = exp.and(e);
            }
        }
        
        if (exp == null) {
            throw new PersistenceException("MetaObject [" + mc + "] has no primary keys");
        }
        
        return exp;
    }

    ///////////////////////////////////////////////////////
    // TO STRING METHOD
    @Override
    public String toString() {
        StringBuilder sb = new StringBuilder();
        sb.append(getClass().getSimpleName())
                .append("[")
                .append(getMappingHandler().getClass().getSimpleName())
                .append("][")
                .append(getDatabaseDriver().getClass().getSimpleName())
                .append("]");
        return sb.toString();
    }
}
