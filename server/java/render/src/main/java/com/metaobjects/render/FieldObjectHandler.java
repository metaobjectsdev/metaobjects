package com.metaobjects.render;

import com.github.mustachejava.reflect.ReflectionObjectHandler;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.Map;

/**
 * The engine's member lookup, narrowed to the fields of the data: a template name must be a field
 * of the data. A map offers its keys; an object offers what its own classes declare. A member a
 * platform class declares (every object's, a string's, a list's, a date's) is not a field, nor is a
 * method the Kotlin compiler writes for a data class. A map entry or a Kotlin pair is data in
 * itself, so its parts are fields.
 *
 * <p>The engine looks a name up as a method, then {@code getX} / {@code isX}, then a field, and moves
 * on when one is not there; a refused member reads as not there, so a property whose name is also a
 * platform method's still resolves.
 */
class FieldObjectHandler extends ReflectionObjectHandler {

    @Override
    protected Method getMethod(Class<?> type, String name, Class<?>... parameters) throws NoSuchMethodException {
        Method method = super.getMethod(type, name, parameters);
        if (!isDeclared(method)) throw new NoSuchMethodException(name);
        return method;
    }

    @Override
    @SuppressWarnings("rawtypes") // the engine's own signature
    protected Field getField(Class type, String name) throws NoSuchFieldException {
        Field field = super.getField(type, name);
        if (isPlatform(field.getDeclaringClass())) throw new NoSuchFieldException(name);
        return field;
    }

    private static boolean isDeclared(Method method) {
        Class<?> owner = method.getDeclaringClass();
        if (Proxy.isProxyClass(owner)) return isDeclaredByAnInterface(owner, method.getName());
        if (isPlatform(owner)) return isPair(owner) && method.getName().startsWith("get");
        return !isWrittenByKotlin(owner, method.getName());
    }

    /** A proxy stands for its interfaces: what they declare is its data. */
    private static boolean isDeclaredByAnInterface(Class<?> proxy, String name) {
        for (Class<?> type : proxy.getInterfaces()) {
            try {
                if (!isPlatform(type.getMethod(name).getDeclaringClass())) return true;
            } catch (NoSuchMethodException e) {
                // the next interface may declare it
            }
        }
        return false;
    }

    private static boolean isPlatform(Class<?> type) {
        ClassLoader loader = type.getClassLoader();
        return loader == null || loader == ClassLoader.getPlatformClassLoader() || type.getName().startsWith("kotlin.");
    }

    private static boolean isPair(Class<?> type) {
        return Map.Entry.class.isAssignableFrom(type)
            || type.getName().equals("kotlin.Pair") || type.getName().equals("kotlin.Triple");
    }

    /** {@code toString}, {@code hashCode} and {@code componentN} of a Kotlin data class. */
    private static boolean isWrittenByKotlin(Class<?> type, String name) {
        if (!name.equals("toString") && !name.equals("hashCode") && !name.matches("component\\d+")) return false;
        for (Method method : type.getDeclaredMethods()) {
            if (method.getName().equals("copy$default")) return true;
        }
        return false;
    }
}
