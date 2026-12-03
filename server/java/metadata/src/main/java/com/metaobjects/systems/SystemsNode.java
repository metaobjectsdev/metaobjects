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
package com.metaobjects.systems;

import com.metaobjects.MetaData;

/**
 * Node class shared by every systems-pack type ({@code organization.*}, {@code system.*},
 * {@code app.*}, {@code build.*}, {@code resource.*}, {@code role.*}; ADR-0070). The pack is
 * pure vocabulary on the Java port: the nodes carry no behaviour of their own, so one class
 * serves every (type, subType) pair and the loader constructs it through the 3-argument form.
 */
@SuppressWarnings("serial")
public class SystemsNode extends MetaData {

    public SystemsNode(String type, String subType, String name) {
        super(type, subType, name);
    }

    /**
     * An organization unit nests inside a company or another unit, which is what
     * {@code spec/metamodel/systems.json} declares; {@link MetaData#checkValidChild} refuses a
     * child of the parent's own type, so the one declared self-nesting type is let through.
     * Every other same-type combination still hits the base refusal.
     */
    @Override
    protected void checkValidChild(MetaData data) {
        if (data != null && "organization".equals(getType()) && "organization".equals(data.getType())) {
            return;
        }
        super.checkValidChild(data);
    }
}
