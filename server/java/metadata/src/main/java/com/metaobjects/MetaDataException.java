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

package com.metaobjects;

import com.metaobjects.source.ErrorSource;
import com.metaobjects.util.MetaDataPath;

import java.time.Instant;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * Enhanced MetaDataException with structured context information for better error reporting.
 * Maintains full backward compatibility while providing rich contextual information.
 * 
 * <p>Basic usage (backward compatible):</p>
 * <pre>
 * throw new MetaDataException("Something went wrong");
 * </pre>
 * 
 * <p>Enhanced usage with context:</p>
 * <pre>
 * throw new MetaDataException("Validation failed", metaField, "validation", 
 *     Map.of("expectedType", "string", "actualValue", value));
 * </pre>
 * 
 * @since 1.0 (enhanced in 5.2.0)
 */
@SuppressWarnings("serial")
public class MetaDataException extends RuntimeException {

    private final MetaDataPath metaDataPath;
    private final String operation;
    private final Map<String, Object> context;
    private final long timestamp;
    private final String threadName;

    /**
     * Structured error code — {@code null} when the exception was constructed via one of
     * the legacy message-only constructors (backward-compatible callers that embed the code
     * string in the message).  Migration of those sites is incremental; only the enum
     * validation path sets this in the first phase.
     */
    private final ErrorCode code;

    /**
     * FR5a / ADR-0009 — Loader error envelope provenance.
     *
     * <p>Populated when the exception is constructed via the envelope-aware
     * constructor. Loader phases that have a node in scope pass
     * {@code node.getSource()} here so consumers can report file path + JSONPath
     * for the offending location. {@code null} when the exception was raised
     * outside a loader context (legacy / runtime callers).</p>
     */
    private final ErrorSource envelope;

    /**
     * A provider's own error code, as it spelled it, when the code is not one of
     * {@link ErrorCode}'s (a reference facet's {@code errorCode}, for instance); {@code code} is
     * then {@link ErrorCode#ERR_UNKNOWN}. {@code null} otherwise.
     */
    private final String providerCode;

    /** Sentences added after the message once the whole model was known; {@code ""} when none. */
    private String messageSuffix = "";

    private static final String DETAILS_HEADER = "\n\n--- Error Details ---";

    /**
     * Put a sentence after this error's message, ahead of any "Error Details" block. The loader
     * uses it to say what an old name quoted by the message is called now.
     *
     * @param hint given the message without its details block, the text to add ({@code ""} for none)
     */
    public void addHint(java.util.function.UnaryOperator<String> hint) {
        String message = getMessage();
        if (message == null) return;
        int at = message.indexOf(DETAILS_HEADER);
        messageSuffix += hint.apply(at < 0 ? message : message.substring(0, at));
    }

    @Override
    public String getMessage() {
        String message = super.getMessage();
        if (message == null || messageSuffix.isEmpty()) return message;
        int at = message.indexOf(DETAILS_HEADER);
        return at < 0 ? message + messageSuffix : message.substring(0, at) + messageSuffix + message.substring(at);
    }

    /**
     * Creates a MetaDataException with a simple message.
     * Backward compatible constructor.
     *
     * @param msg the error message
     */
    public MetaDataException(String msg) {
        this(msg, (ErrorCode) null);
    }

    /**
     * Creates a MetaDataException with a message and a structured error code.
     *
     * <p>Use this constructor in new code that needs machine-readable error codes.
     * The {@code code} is accessible via {@link #getCode()}.</p>
     *
     * @param msg  the error message (may still embed the code string for backward compat)
     * @param code the structured {@link ErrorCode}; {@code null} if not applicable
     */
    public MetaDataException(String msg, ErrorCode code) {
        this(msg, null, null, null, Collections.emptyMap(), code);
    }

    /**
     * Creates a MetaDataException with a message and cause.
     * Backward compatible constructor.
     *
     * @param msg the error message
     * @param cause the underlying cause
     */
    public MetaDataException(String msg, Throwable cause) {
        this(msg, null, null, cause, Collections.emptyMap(), null);
    }

    /**
     * Creates a MetaDataException with enhanced context information.
     *
     * @param message the error message
     * @param source the MetaData object where the error occurred (may be null)
     * @param operation the operation being performed when the error occurred (may be null)
     */
    public MetaDataException(String message, MetaData source, String operation) {
        this(message, source, operation, null, Collections.emptyMap(), null);
    }

    /**
     * Creates a MetaDataException with full context information.
     *
     * @param message the error message
     * @param source the MetaData object where the error occurred (may be null)
     * @param operation the operation being performed when the error occurred (may be null)
     * @param cause the underlying cause (may be null)
     * @param additionalContext additional context information (may be empty)
     */
    public MetaDataException(String message, MetaData source, String operation,
                           Throwable cause, Map<String, Object> additionalContext) {
        this(message, source, operation, cause, additionalContext, null);
    }

    /**
     * Full internal constructor — all fields including the structured error code.
     *
     * @param message           the error message
     * @param source            the MetaData object where the error occurred (may be null)
     * @param operation         the operation being performed when the error occurred (may be null)
     * @param cause             the underlying cause (may be null)
     * @param additionalContext additional context information (may be empty)
     * @param code              the structured {@link ErrorCode}; {@code null} if not applicable
     */
    public MetaDataException(String message, MetaData source, String operation,
                           Throwable cause, Map<String, Object> additionalContext,
                           ErrorCode code) {
        this(message, source, operation, cause, additionalContext, code, null);
    }

    /**
     * FR5a / ADR-0009 — Full internal constructor with the loader error envelope.
     *
     * <p>When a loader phase has a node in scope, pass {@code node.getSource()} as
     * {@code envelope} so consumers can report file path + JSONPath for the
     * offending location.</p>
     *
     * @param message           the error message
     * @param source            the MetaData object where the error occurred (may be null)
     * @param operation         the operation being performed when the error occurred (may be null)
     * @param cause             the underlying cause (may be null)
     * @param additionalContext additional context information (may be empty)
     * @param code              the structured {@link ErrorCode}; {@code null} if not applicable
     * @param envelope          the loader error envelope provenance; {@code null} if not applicable
     */
    public MetaDataException(String message, MetaData source, String operation,
                           Throwable cause, Map<String, Object> additionalContext,
                           ErrorCode code, ErrorSource envelope) {
        super(buildEnhancedMessage(message, source, operation, additionalContext), cause);

        this.code = code;
        this.providerCode = null;
        this.envelope = envelope;
        this.metaDataPath = source != null ? MetaDataPath.buildPath(source) : null;
        this.operation = operation;
        this.context = new LinkedHashMap<>(additionalContext != null ? additionalContext : Collections.emptyMap());
        this.timestamp = System.currentTimeMillis();
        this.threadName = Thread.currentThread().getName();

        // Add automatic context if source is available
        if (source != null) {
            this.context.put("sourceClass", source.getClass().getSimpleName());
            this.context.put("sourceType", source.getType());
            this.context.put("sourceSubType", source.getSubType());
            this.context.put("sourceName", source.getName());
        }
    }

    /**
     * FR5a / ADR-0009 — Convenience constructor for loader sites: message + code +
     * envelope.
     *
     * @param message  the error message
     * @param code     the structured {@link ErrorCode}
     * @param envelope the loader error envelope provenance; {@code null} permitted
     *                 but defeats the purpose
     */
    public MetaDataException(String message, ErrorCode code, ErrorSource envelope) {
        this(message, null, null, null, Collections.emptyMap(), code, envelope);
    }

    /**
     * A loader finding raised under a code that may be a provider's own: an {@link ErrorCode}
     * member sets {@link #getCode()}; any other code is kept as {@link #getProviderCode()}, with
     * {@link #getCode()} {@link ErrorCode#ERR_UNKNOWN}.
     *
     * @param message  the error message
     * @param codeName the code as raised
     * @param envelope the loader error envelope provenance; {@code null} permitted
     */
    public static MetaDataException ofCodeName(String message, String codeName, ErrorSource envelope) {
        return new MetaDataException(message, codeName, envelope, true);
    }

    private MetaDataException(String message, String codeName, ErrorSource envelope, boolean byName) {
        super(buildEnhancedMessage(message, null, null, Collections.emptyMap()), null);
        ErrorCode known = null;
        if (codeName != null) {
            try {
                known = ErrorCode.valueOf(codeName);
            } catch (IllegalArgumentException ex) {
                known = null;
            }
        }
        this.code = known != null ? known : ErrorCode.ERR_UNKNOWN;
        this.providerCode = known == null ? codeName : null;
        this.envelope = envelope;
        this.metaDataPath = null;
        this.operation = null;
        this.context = new LinkedHashMap<>();
        this.timestamp = System.currentTimeMillis();
        this.threadName = Thread.currentThread().getName();
    }

    /**
     * Builds an enhanced error message with context information.
     * 
     * @param message the base message
     * @param source the source MetaData object
     * @param operation the operation being performed
     * @param context additional context
     * @return enhanced message with context details
     */
    private static String buildEnhancedMessage(String message, MetaData source,
                                             String operation, Map<String, Object> context) {
        StringBuilder enhanced = new StringBuilder();
        enhanced.append(message);

        // Only add details if we have enhanced context
        if (source != null || operation != null || (context != null && !context.isEmpty())) {
            enhanced.append(DETAILS_HEADER);

            if (source != null) {
                enhanced.append("\nPath: ").append(MetaDataPath.buildPath(source).toHierarchicalString());
            }

            if (operation != null) {
                enhanced.append("\nOperation: ").append(operation);
            }

            enhanced.append("\nThread: ").append(Thread.currentThread().getName());
            enhanced.append("\nTimestamp: ").append(Instant.ofEpochMilli(System.currentTimeMillis()));

            if (context != null && !context.isEmpty()) {
                enhanced.append("\nContext:");
                context.forEach((key, value) ->
                    enhanced.append("\n  ").append(key).append(": ").append(value));
            }
        }

        return enhanced.toString();
    }

    /**
     * Returns the structured error code attached to this exception.
     *
     * <p>Returns {@code Optional.empty()} for exceptions constructed via the legacy
     * message-only constructors that embed the code string in the message text.
     * Migration to structured codes is incremental.</p>
     *
     * @return Optional containing the {@link ErrorCode}, or empty if none was set
     */
    public Optional<ErrorCode> getCode() {
        return Optional.ofNullable(code);
    }

    /**
     * A provider's own error code that is not an {@link ErrorCode} member, as the provider
     * spelled it (a reference facet's {@code errorCode}, for instance), or empty.
     *
     * @return Optional containing the provider's code, or empty
     */
    public Optional<String> getProviderCode() {
        return Optional.ofNullable(providerCode);
    }

    /**
     * The code as raised: {@link #getProviderCode()} when set, else {@link #getCode()}'s name,
     * else empty.
     *
     * @return Optional containing the code's name, or empty
     */
    public Optional<String> getCodeName() {
        return providerCode != null ? Optional.of(providerCode) : getCode().map(Enum::name);
    }

    /**
     * FR5a / ADR-0009 — Returns the loader error envelope provenance, if any.
     *
     * <p>{@code Optional.empty()} for exceptions raised outside a loader context
     * (legacy / runtime callers); a populated value for envelope-aware loader
     * sites.</p>
     *
     * @return Optional containing the {@link ErrorSource} envelope, or empty if none
     */
    public Optional<ErrorSource> getEnvelope() {
        return Optional.ofNullable(envelope);
    }

    /**
     * Returns the hierarchical path to the MetaData object where this error occurred.
     *
     * @return Optional containing the MetaDataPath, or empty if no source was provided
     */
    public Optional<MetaDataPath> getMetaDataPath() {
        return Optional.ofNullable(metaDataPath);
    }

    /**
     * Returns the operation being performed when this error occurred.
     * 
     * @return Optional containing the operation name, or empty if no operation was provided
     */
    public Optional<String> getOperation() {
        return Optional.ofNullable(operation);
    }

    /**
     * Returns the context information associated with this error.
     * Includes both user-provided context and automatic context from the source MetaData.
     * 
     * @return unmodifiable map of context information
     */
    public Map<String, Object> getContext() {
        return Collections.unmodifiableMap(context);
    }

    /**
     * Returns the timestamp when this error occurred.
     * 
     * @return timestamp in milliseconds since epoch
     */
    public long getTimestamp() {
        return timestamp;
    }

    /**
     * Returns the name of the thread where this error occurred.
     * 
     * @return thread name
     */
    public String getThreadName() {
        return threadName;
    }

    /**
     * Returns a specific context value by key.
     * 
     * @param key the context key
     * @return Optional containing the value, or empty if not found
     */
    public Optional<Object> getContextValue(String key) {
        return Optional.ofNullable(context.get(key));
    }

    /**
     * Checks if this exception has enhanced context information.
     * 
     * @return true if this exception has enhanced context (path, operation, or additional context)
     */
    public boolean hasEnhancedContext() {
        return metaDataPath != null || operation != null || !context.isEmpty();
    }
}
