/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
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
package com.metaobjects.field;

import com.metaobjects.MetaData;
import com.metaobjects.view.MetaView;
import com.metaobjects.view.PresentationView;

/** Which fields hold a credential. ADR-0039: both reads resolve, so an inherited mark counts. */
public final class CredentialFields {

    private CredentialFields() {}

    /** Whether {@code field} carries an effective {@code @secret: true}. */
    public static boolean isSecret(MetaData field) {
        return field.hasMetaAttr(MetaField.ATTR_SECRET, true)
                && "true".equalsIgnoreCase(field.getMetaAttr(MetaField.ATTR_SECRET, true).getValueAsString());
    }

    /**
     * #484 — a credential: the field carries {@code @secret: true} or declares (or inherits) a child
     * {@code view.password}. A generated route neither returns nor writes one, and no text form of a
     * row shows one.
     */
    public static boolean isCredential(MetaData field) {
        if (isSecret(field)) return true;
        for (MetaView view : field.getChildren(MetaView.class, true)) {
            if (PresentationView.SUBTYPE_PASSWORD.equals(view.getSubType())) return true;
        }
        return false;
    }
}
