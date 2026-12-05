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
package com.metaobjects.api;

import com.metaobjects.MetaData;

/**
 * One node class for the delivery vocabulary of 1.4.0 (ADR-0030): {@code api.eventing},
 * {@code api.batch}, {@code operation.event|export|import} and {@code binding.messaging|file}.
 * They are vocabulary only on the Java port, so one class serves each type and the loader
 * constructs it through the 3-argument form. Nothing is generated from them.
 */
@SuppressWarnings("serial")
public class DeliveryNode extends MetaData {

    public DeliveryNode(String type, String subType, String name) {
        super(type, subType, name);
    }
}
