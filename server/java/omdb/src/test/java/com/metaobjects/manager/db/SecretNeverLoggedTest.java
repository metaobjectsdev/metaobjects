package com.metaobjects.manager.db;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.MetaDataLoaderRegistry;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.QueryOptions;
import com.metaobjects.manager.db.driver.DerbyDriver;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.managed.ManagedObject;
import com.metaobjects.object.mapped.MappedObject;
import com.metaobjects.object.value.ValueObject;
import com.metaobjects.registry.ServiceRegistryFactory;
import org.junit.After;
import org.junit.AfterClass;
import org.junit.Before;
import org.junit.BeforeClass;
import org.junit.Test;
import org.slf4j.LoggerFactory;

import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.SQLNonTransientConnectionException;
import java.sql.Statement;
import java.util.List;
import javax.sql.DataSource;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/** A stored value never reaches a log line, an exception message of ours, or an object's text form. */
public class SecretNeverLoggedTest {

    private static final String PIN = "pin-9471";
    private static final String EMAIL = "ada@example.com";
    private static final String DB = "jdbc:derby:memory:secretlog-" + System.nanoTime();

    private static MetaDataLoader loader;
    private static MetaDataLoaderRegistry registry;
    private static ObjectManagerDB omdb;

    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();
    private final Logger logger = (Logger) LoggerFactory.getLogger("com.metaobjects");
    private Level before;

    @BeforeClass public static void setupDB() throws Exception {
        registry = new MetaDataLoaderRegistry(ServiceRegistryFactory.getDefault());
        loader = MetaDataLoader.fromResources("test-secretlog", List.of("meta.secretlog.json"));
        registry.registerLoader(loader);
        try (Connection c = DriverManager.getConnection(DB + ";create=true"); Statement s = c.createStatement()) {
            s.execute("CREATE TABLE SECRET_LOGIN (id BIGINT PRIMARY KEY, email VARCHAR(100) UNIQUE, pin VARCHAR(20))");
        }
        omdb = new ObjectManagerDB();
        omdb.setDatabaseDriver(new DerbyDriver());
        omdb.setDataSource((DataSource) Proxy.newProxyInstance(SecretNeverLoggedTest.class.getClassLoader(),
            new Class<?>[] {DataSource.class}, (p, m, a) -> {
                if (m.getName().equals("getConnection")) return DriverManager.getConnection(DB);
                throw new UnsupportedOperationException(m.getName());
            }));
        omdb.init();
    }

    @AfterClass public static void teardown() throws Exception {
        try { DriverManager.getConnection(DB + ";drop=true"); }
        catch (SQLNonTransientConnectionException dropped) { /* how Derby reports the drop */ }
        loader.destroy();
    }

    @Before public void attach() {
        before = logger.getLevel();
        logger.setLevel(Level.TRACE);
        appender.start();
        logger.addAppender(appender);
    }

    @After public void detach() {
        logger.detachAppender(appender);
        logger.setLevel(before);
    }

    private static ValueObject login(long id, String email) {
        ValueObject vo = (ValueObject) registry.findMetaObjectByName("secretlog::Login").newInstance();
        vo.setLong("id", id);
        vo.setString("email", email);
        vo.setString("pin", PIN);
        return vo;
    }

    private String logged() {
        StringBuilder all = new StringBuilder();
        for (ILoggingEvent e : appender.list) all.append(e.getFormattedMessage()).append('\n');
        return all.toString();
    }

    private static void assertNoValues(String where, String text) {
        assertFalse(where + " carries the secret: " + text, text.contains(PIN));
        assertFalse(where + " carries a row value: " + text, text.contains(EMAIL));
    }

    @Test public void theLogsAndErrorsNameTheFieldAndTheKindOfErrorOnly() throws Exception {
        MetaObject mc = registry.findMetaObjectByName("secretlog::Login");
        ObjectConnection oc = omdb.getConnection();
        try {
            ValueObject vo = login(1, EMAIL);
            omdb.createObject(oc, vo);
            vo.setString("pin", PIN + "-b");
            omdb.updateObject(oc, vo);
            assertEquals(1, omdb.getObjects(oc, mc, new QueryOptions(new Expression("pin", PIN + "-b", Expression.EQUAL))).size());
            omdb.executeQuery(oc, "SELECT L FROM [secretlog::Login] L WHERE L.pin = ?", List.of(PIN));
        } catch (com.metaobjects.MetaDataException unsupportedQuery) {
            assertNoValues("the query's error", unsupportedQuery.getMessage());
        } finally {
            omdb.releaseConnection(oc);
        }

        ObjectConnection second = omdb.getConnection();
        try {
            Exception refused = assertThrows(Exception.class, () -> omdb.createObject(second, login(2, EMAIL)));
            assertNoValues("the insert's error", refused.getMessage());
            assertTrue(refused.getMessage(), refused.getMessage().contains("SQLState 23505"));
            assertTrue(refused.getMessage(), refused.getMessage().contains("Login"));
            assertNotNull("the driver's exception stays the cause", refused.getCause());
        } finally {
            omdb.releaseConnection(second);
        }

        String log = logged();
        assertTrue("the SQL is still logged: " + log, log.contains("getInsertStatement") && log.contains("pin"));
        assertNoValues("a log line", log);
    }

    @Test public void aFailedTransactionNamesTheKindOfError() {
        Exception e = assertThrows(Exception.class, () -> omdb.inTransaction(c -> {
            throw new SQLException("Key (pin)=(" + PIN + ") already exists", "23505", 7);
        }));
        assertNoValues("the transaction's error", e.getMessage());
        assertTrue(e.getMessage(), e.getMessage().contains("SQLState 23505, vendor code 7"));
    }

    @Test public void aFilterPrintsItsFieldAndCondition() {
        Expression exp = new Expression("pin", PIN, Expression.EQUAL).and(new Expression("email", null, Expression.NOT_EQUAL));
        assertEquals("pin = ? AND email != NULL", exp.toString());
        assertNoValues("query options", new QueryOptions(exp).toString());
    }

    @Test public void anObjectsTextFormLeavesTheSecretOut() {
        ValueObject vo = login(3, "grace");
        assertTrue(vo.toString(), vo.toString().contains("grace"));
        assertFalse(vo.toString(), vo.toString().contains(PIN));

        MappedObject mapped = (MappedObject) registry.findMetaObjectByName("secretlog::MappedLogin").newInstance();
        mapped.put("id", 4L);
        mapped.put("pin", PIN);
        assertFalse(mapped.toString(), mapped.toString().contains(PIN));
        assertEquals("the value itself is kept", PIN, mapped.get("pin"));

        ManagedObject managed = (ManagedObject) registry.findMetaObjectByName("secretlog::ManagedLogin").newInstance();
        managed.setObjectAttribute("pin", PIN);
        assertFalse(managed.toString(), managed.toString().contains(PIN));
        assertEquals("the value itself is kept", PIN, managed.getObjectAttribute("pin"));
    }
}
