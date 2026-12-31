<!-- @generated — DO NOT EDIT.
     Concern-provider ownership index — which provider owns each type and contributes each attribute.
     Regenerate with your port's gen command (the metamodel-docs generator) -->

# MetaObjects Metamodel — Providers

The metamodel is composed from concern providers. Each **owns** the
type/subtypes it registers and may **contribute** attributes to types another
provider owns. This is the ownership lens over the same vocabulary
[INDEX.md](INDEX.md) lists by type.

## metaobjects-core-types

Core metaobjects metamodel types and subtypes.

**Owns (registers):** `attr.base`, `attr.boolean`, `attr.class`, `attr.double`, `attr.expression`, `attr.filter`, `attr.int`, `attr.intMap`, `attr.long`, `attr.properties`, `attr.string`, `field.base`, `field.boolean`, `field.currency`, `field.date`, `field.decimal`, `field.double`, `field.duration`, `field.enum`, `field.float`, `field.inet`, `field.int`, `field.long`, `field.map`, `field.object`, `field.string`, `field.time`, `field.timestamp`, `field.uri`, `field.uuid`, `identity.primary`, `identity.reference`, `identity.secondary`, `index.lookup`, `layout.base`, `layout.dataGrid`, `object.base`, `object.entity`, `object.projection`, `object.value`, `origin.aggregate`, `origin.base`, `origin.computed`, `origin.first`, `origin.passthrough`, `relationship.aggregation`, `relationship.association`, `relationship.base`, `relationship.composition`, `source.base`, `source.rdb`, `template.base`, `template.output`, `template.prompt`, `template.toolcall`, `validator.array`, `validator.atLeastOne`, `validator.base`, `validator.comparison`, `validator.exactlyOne`, `validator.length`, `validator.numeric`, `validator.presentIff`, `validator.regex`, `validator.required`, `validator.requiredWhen`, `view.base`, `view.checkbox`, `view.currency`, `view.date`, `view.dropdown`, `view.hidden`, `view.hotlink`, `view.image`, `view.month`, `view.number`, `view.password`, `view.radio`, `view.text`, `view.textarea`, `view.web`

**Contributes attributes:**

- `field.base`: `@default`, `@jsonName`, `@mutability`, `@required`, `@secret`, `@unique`
- `field.currency`: `@currency`
- `field.decimal`: `@precision`, `@scale`
- `field.enum`: `@intValueMap`, `@maxLength`, `@provided`, `@stringValueMap`, `@values`
- `field.inet`: `@lenient`
- `field.map`: `@objectRef`, `@valueType`
- `field.object`: `@objectRef`
- `field.string`: `@maxLength`, `@stringFormat`
- `field.uri`: `@lenient`
- `identity.primary`: `@fields`, `@generation`
- `identity.reference`: `@enforce`, `@fields`, `@references`
- `identity.secondary`: `@fields`
- `index.lookup`: `@fields`
- `object.base`: `@object`, `@objectAdapter`
- `object.entity`: `@appendOnly`, `@collectionName`, `@discriminator`, `@discriminatorValue`
- `object.projection`: `@collectionName`, `@filter`
- `object.value`: `@provided`
- `origin.aggregate`: `@agg`, `@distinct`, `@filter`, `@of`, `@orderBy`, `@via`
- `origin.computed`: `@expr`
- `origin.first`: `@filter`, `@of`, `@orderBy`, `@via`
- `origin.passthrough`: `@convert`, `@from`, `@via`
- `relationship.aggregation`: `@cardinality`, `@objectRef`, `@onDelete`, `@onUpdate`, `@sourceRefField`, `@symmetric`, `@through`
- `relationship.association`: `@cardinality`, `@objectRef`, `@onDelete`, `@onUpdate`, `@sourceRefField`, `@symmetric`, `@through`
- `relationship.base`: `@cardinality`, `@objectRef`, `@onDelete`, `@onUpdate`, `@sourceRefField`, `@symmetric`, `@through`
- `relationship.composition`: `@cardinality`, `@objectRef`, `@onDelete`, `@onUpdate`, `@sourceRefField`, `@symmetric`, `@through`
- `template.output`: `@format`, `@htmlBodyRef`, `@kind`, `@maxChars`, `@owner`, `@payloadRef`, `@requiredTags`, `@since`, `@subjectRef`, `@textBodyRef`, `@textRef`
- `template.prompt`: `@format`, `@maxChars`, `@maxTokens`, `@model`, `@owner`, `@payloadRef`, `@promptStyle`, `@requiredSlots`, `@requiredTags`, `@responseFormat`, `@responseRef`, `@since`, `@textRef`
- `template.toolcall`: `@maxTokens`, `@owner`, `@payloadRef`, `@since`, `@toolName`
- `validator.array`: `@max`, `@min`
- `validator.atLeastOne`: `@condition`, `@fields`
- `validator.base`: `@max`, `@min`
- `validator.comparison`: `@condition`, `@left`, `@op`, `@right`
- `validator.exactlyOne`: `@condition`, `@fields`
- `validator.length`: `@max`, `@min`
- `validator.numeric`: `@max`, `@min`
- `validator.presentIff`: `@condition`, `@equals`, `@field`, `@when`
- `validator.regex`: `@max`, `@min`, `@pattern`
- `validator.requiredWhen`: `@condition`, `@equals`, `@field`, `@when`

## metaobjects-db

DB-domain attributes — @column / @db.indexed / @dbColumnType / @dbDefault on every field, @storage on field.object, @autoSet on temporal fields, @table/@kind/@role/@schema on source.rdb.

**Contributes attributes:**

- `field.base`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.boolean`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.currency`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.date`: `@autoSet`, `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.decimal`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.double`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.duration`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.enum`: `@column`, `@constraintName`, `@db.indexed`, `@dbCheck`, `@dbColumnType`, `@dbDefault`
- `field.float`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.inet`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.int`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.long`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.map`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.object`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`, `@flattenedColumnPrefix`, `@storage`
- `field.string`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.time`: `@autoSet`, `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.timestamp`: `@autoSet`, `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`, `@localTime`
- `field.uri`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `field.uuid`: `@column`, `@db.indexed`, `@dbColumnType`, `@dbDefault`
- `identity.primary`: `@sequenceName`, `@sequenceStart`
- `identity.reference`: `@constraintName`, `@onDelete`, `@onUpdate`
- `identity.secondary`: `@expr`, `@orders`, `@using`, `@where`
- `index.lookup`: `@expr`, `@orders`, `@using`, `@where`
- `source.rdb`: `@function`, `@kind`, `@materializedView`, `@parameterRef`, `@proc`, `@role`, `@schema`, `@sql`, `@table`, `@unmanaged`, `@view`
- `validator.atLeastOne`: `@constraintName`, `@dbCheck`
- `validator.comparison`: `@constraintName`, `@dbCheck`
- `validator.exactlyOne`: `@constraintName`, `@dbCheck`
- `validator.length`: `@constraintName`, `@dbCheck`
- `validator.numeric`: `@constraintName`, `@dbCheck`
- `validator.presentIff`: `@constraintName`, `@dbCheck`
- `validator.regex`: `@constraintName`, `@dbCheck`
- `validator.requiredWhen`: `@constraintName`, `@dbCheck`

## metaobjects-documentation

Universal documentation common attrs (description / title / notes / deprecated / replacedBy / seeAlso / aliases) accepted on every metatype.

**Universal attributes (every node):** `@aliases`, `@deprecated`, `@description`, `@notes`, `@replacedBy`, `@seeAlso`, `@summary`, `@title`

## metaobjects-prompt

Prompt / AI + serialization domain — @xmlText / @example / @instruction field markers on every field subtype, the @enumAlias/@enumDoc/@coerceDefault/@normalize tolerant-extract overlays on field.enum, and the object-level @normalize default on object.value.

**Contributes attributes:**

- `field.base`: `@example`, `@instruction`, `@xmlText`
- `field.boolean`: `@example`, `@instruction`, `@xmlText`
- `field.currency`: `@example`, `@instruction`, `@xmlText`
- `field.date`: `@example`, `@instruction`, `@xmlText`
- `field.decimal`: `@example`, `@instruction`, `@xmlText`
- `field.double`: `@example`, `@instruction`, `@xmlText`
- `field.duration`: `@example`, `@instruction`, `@xmlText`
- `field.enum`: `@coerceDefault`, `@enumAlias`, `@enumDoc`, `@example`, `@instruction`, `@normalize`, `@xmlText`
- `field.float`: `@example`, `@instruction`, `@xmlText`
- `field.inet`: `@example`, `@instruction`, `@xmlText`
- `field.int`: `@example`, `@instruction`, `@xmlText`
- `field.long`: `@example`, `@instruction`, `@xmlText`
- `field.map`: `@example`, `@instruction`, `@xmlText`
- `field.object`: `@example`, `@instruction`, `@xmlText`
- `field.string`: `@example`, `@instruction`, `@xmlText`
- `field.time`: `@example`, `@instruction`, `@xmlText`
- `field.timestamp`: `@example`, `@instruction`, `@xmlText`
- `field.uri`: `@example`, `@instruction`, `@xmlText`
- `field.uuid`: `@example`, `@instruction`, `@xmlText`
- `object.value`: `@normalize`

## metaobjects-renames

The rename record: the universal @renamedFrom attribute, accepted on every metatype.

**Universal attributes (every node):** `@renamedFrom`

## metaobjects-reporting

Reporting (FR-044): object.report, dimension / measure / segment on an entity, and @segment on origin.aggregate and origin.first.

**Owns (registers):** `dimension.attribute`, `dimension.time`, `measure.aggregate`, `measure.derived`, `measure.ratio`, `object.report`, `segment.filter`

**Contributes attributes:**

- `dimension.attribute`: `@of`, `@via`
- `dimension.time`: `@grains`, `@of`, `@via`
- `measure.aggregate`: `@agg`, `@default`, `@distinct`, `@filter`, `@of`, `@segment`
- `measure.derived`: `@expr`
- `measure.ratio`: `@default`, `@denominator`, `@numerator`
- `object.report`: `@collectionName`, `@dimensions`, `@filter`, `@from`, `@measures`, `@segment`, `@spine`
- `origin.aggregate`: `@segment`
- `origin.first`: `@segment`
- `segment.filter`: `@filter`

## metaobjects-requirements

Requirements: requirement.functional and requirement.architectural, declared at the document root and checked by meta verify.

**Owns (registers):** `requirement.architectural`, `requirement.functional`

**Contributes attributes:**

- `requirement.architectural`: `@counterexample`, `@disposition`, `@implementedBy`, `@level`, `@statement`, `@status`, `@supersededBy`, `@trackedBy`
- `requirement.functional`: `@counterexample`, `@disposition`, `@implementedBy`, `@level`, `@statement`, `@status`, `@supersededBy`, `@trackedBy`

## metaobjects-rules

Business rules (ADR-0066, experimental): the declared API surface (api / operation / binding) and lifecycle moves (transition on a field.enum).

**Owns (registers):** `api.base`, `api.batch`, `api.eventing`, `api.operational`, `binding.base`, `binding.file`, `binding.messaging`, `binding.rest`, `operation.base`, `operation.command`, `operation.event`, `operation.export`, `operation.import`, `operation.query`, `transition.action`, `transition.base`

**Contributes attributes:**

- `binding.file`: `@completion`, `@compression`, `@encryption`, `@fileName`, `@format`, `@path`, `@transport`
- `binding.messaging`: `@protocol`
- `binding.rest`: `@method`, `@path`
- `operation.command`: `@errors`, `@inputRef`, `@objectRef`, `@outputRef`, `@permission`, `@public`, `@transitions`
- `operation.event`: `@key`, `@outputRef`
- `operation.export`: `@availableBy`, `@frequency`, `@outputRef`
- `operation.import`: `@frequency`, `@inputRef`
- `operation.query`: `@inputRef`, `@many`, `@objectRef`, `@outputRef`, `@permission`, `@public`
- `transition.action`: `@condition`, `@from`, `@to`
- `transition.base`: `@permission`, `@public`

## metaobjects-screens

Screens (ADR-0075): named view groups (`group.views`) on objects, validators under views, places (`place.page`) at root or nested as steps, `@opens` on places, links and actions, and `@confirm` on actions.

**Owns (registers):** `group.views`, `place.page`

**Contributes attributes:**

- `group.views`: `@views`
- `operation.command`: `@confirm`, `@opens`
- `place.page`: `@opens`
- `transition.action`: `@confirm`, `@opens`
- `view.hotlink`: `@opens`

## metaobjects-systems-core

Systems (ADR-0070, experimental): organization, system.software, app (service, client, job), build.image, resource, role, grant and credential, and the resource reference on source.rdb, source.document and source.search.

**Owns (registers):** `app.base`, `app.client`, `app.job`, `app.service`, `build.base`, `build.image`, `credential.base`, `credential.secret`, `grant.api`, `grant.base`, `grant.document`, `grant.keyValue`, `grant.objectStore`, `grant.queue`, `grant.rdb`, `grant.search`, `grant.stream`, `grant.volume`, `organization.base`, `organization.company`, `organization.unit`, `resource.base`, `resource.document`, `resource.keyValue`, `resource.objectStore`, `resource.queue`, `resource.rdb`, `resource.search`, `resource.stream`, `resource.volume`, `role.base`, `role.group`, `role.service`, `role.token`, `role.user`, `source.document`, `source.search`, `system.base`, `system.software`

**Contributes attributes:**

- `app.base`: `@runsAs`
- `app.client`: `@shell`
- `app.job`: `@extracts`, `@onEvents`, `@onFiles`, `@onMessages`, `@provides`, `@schedule`, `@timeZone`
- `app.service`: `@provides`, `@public`
- `build.image`: `@repository`
- `credential.base`: `@issuerOrganization`, `@issuerSystem`, `@maxAge`
- `grant.api`: `@api`, `@credential`, `@operations`
- `grant.document`: `@access`, `@collection`, `@credential`, `@resource`
- `grant.keyValue`: `@access`, `@credential`, `@keyPrefix`, `@resource`
- `grant.objectStore`: `@access`, `@credential`, `@prefix`, `@resource`
- `grant.queue`: `@access`, `@credential`, `@resource`
- `grant.rdb`: `@access`, `@credential`, `@maintain`, `@resource`, `@schema`
- `grant.search`: `@access`, `@credential`, `@index`, `@resource`
- `grant.stream`: `@access`, `@credential`, `@resource`
- `grant.volume`: `@access`, `@resource`
- `resource.base`: `@residency`
- `resource.keyValue`: `@volatile`
- `resource.objectStore`: `@carries`, `@publicRead`
- `resource.queue`: `@carries`, `@deadLetter`, `@ordered`
- `resource.rdb`: `@schemas`
- `resource.stream`: `@carries`
- `role.base`: `@credential`, `@memberOf`
- `role.service`: `@holds`
- `role.token`: `@heldBy`
- `source.document`: `@collection`, `@resource`
- `source.rdb`: `@resource`
- `source.search`: `@index`, `@resource`
- `system.base`: `@owner`

## metaobjects-ui

UI/query-surface domain — @filterable / @sortable / @sortableDefaultOrder field markers driving generated CRUD filter + sort allowlists (Project D).

**Contributes attributes:**

- `field.base`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.boolean`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.currency`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.date`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.decimal`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.double`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.duration`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.enum`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.float`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.inet`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.int`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.long`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.map`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.object`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.string`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.time`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.timestamp`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.uri`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `field.uuid`: `@filterable`, `@formExclude`, `@sortable`, `@sortableDefaultOrder`
- `layout.dataGrid`: `@columns`, `@defaultSortField`, `@defaultSortOrder`, `@filter`, `@filterable`, `@pageSize`, `@textSortCase`
- `view.currency`: `@locale`

## metaobjects-ui-web

Web presentation view attrs — @rows (view.textarea) and the view.image control attrs. Every port applies this provider and loads them strictly; only TypeScript acts on them so far.

**Contributes attributes:**

- `view.image`: `@accept`, `@aspectRatio`, `@maxBytes`, `@maxEdge`, `@store`
- `view.textarea`: `@rows`

## metaobjects-view-expressions

View expressions (rc.21): origin.function plus the projection @union / @unionAll / @grain / @grainOrdinal attributes.

**Owns (registers):** `origin.function`

**Contributes attributes:**

- `object.projection`: `@grain`, `@grainOrdinal`, `@union`, `@unionAll`
- `origin.function`: `@args`, `@function`, `@params`, `@returns`, `@schema`

