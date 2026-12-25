@file:OptIn(ExperimentalSerializationApi::class)

package tech.playchess.replaychess.core.data.api

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.descriptors.PolymorphicKind
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.SerialKind
import kotlinx.serialization.descriptors.StructureKind
import kotlinx.serialization.descriptors.elementDescriptors
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import tech.playchess.replaychess.core.data.model.WireEnumDescriptor
import java.io.File

/** `docs/api/openapi.json`, which the web app writes from its zod schemas, and the comparison of our types with it. */
internal object ApiContract {
    /** Unit tests of a module run in the folder of the module. */
    val repository = File("../../../..").canonicalFile
    private val document = Json.parseToJsonElement(File(repository, "docs/api/openapi.json").readText()).jsonObject

    class Operation(val method: String, val template: String, val json: JsonObject) {
        val id = "$method $template"
        private val segments = template.trim('/').split('/')
        val auth: String get() = json.getValue("x-auth").jsonPrimitive.content
        val query: Map<String, JsonObject> = json["parameters"]?.jsonArray.orEmpty().map { it.jsonObject }
            .filter { it["in"]?.jsonPrimitive?.content == "query" }.associateBy { it.getValue("name").jsonPrimitive.content }
        val body: JsonElement? = json["requestBody"]?.let { json(it) }
        val success: JsonElement? = json.getValue("responses").jsonObject.entries.firstOrNull { it.key.startsWith("2") }?.value
        val answer: JsonElement? = success?.let(::json)
        /** The frames of an event stream: `{ event, data }`. */
        val frames: List<JsonObject> = success?.jsonObject?.get("content")?.jsonObject?.get("text/event-stream")?.jsonObject
            ?.get("schema")?.jsonObject?.get("anyOf")?.jsonArray.orEmpty().map { it.jsonObject.getValue("properties").jsonObject }
        val isText: Boolean = success?.jsonObject?.get("content")?.jsonObject?.containsKey("text/plain") == true

        private fun json(holder: JsonElement): JsonElement? =
            holder.jsonObject["content"]?.jsonObject?.get("application/json")?.jsonObject?.get("schema")

        fun matches(method: String, path: List<String>) = method == this.method && path.size == segments.size &&
            segments.zip(path).all { (own, given) -> own.startsWith("{") || own == given }

        val exactness = segments.count { !it.startsWith("{") }
    }

    val operations: List<Operation> = document.getValue("paths").jsonObject.flatMap { (path, methods) ->
        methods.jsonObject.map { (method, json) -> Operation(method.uppercase(), path, json.jsonObject) }
    }

    fun operationOf(request: ApiRequest<*>): Operation? {
        val path = request.path.trim('/').split('/')
        return operations.filter { it.matches(request.method.name, path) }.maxByOrNull(Operation::exactness)
    }

    private fun resolve(schema: JsonElement): JsonObject {
        val reference = schema.jsonObject["\$ref"]?.jsonPrimitive?.content ?: return schema.jsonObject
        return resolve(document.getValue("components").jsonObject.getValue("schemas").jsonObject.getValue(reference.substringAfterLast('/')))
    }

    private fun options(schema: JsonElement): List<JsonObject> {
        val own = resolve(schema)
        val any = own["anyOf"] ?: own["oneOf"] ?: return listOf(own)
        return any.jsonArray.flatMap(::options)
    }

    private val JsonObject.type: String? get() = get("type")?.jsonPrimitive?.contentOrNull

    // Types

    /** What is wrong with [type] as a reader of answers of the form [schema]. */
    fun compare(at: String, type: SerialDescriptor, schema: JsonElement): List<String> {
        val all = options(schema)
        val real = all.filter { it.type != "null" }
        if (real.isEmpty()) return emptyList()
        if (type.kind == PolymorphicKind.SEALED) return compareUnion(at, type, real)
        if (real.size > 1 && real.all { it.type == "object" }) {
            // Decoded by what was asked for: one of the forms has to fit.
            val problems = real.map { compare(at, type, it) }
            return if (problems.any { it.isEmpty() }) emptyList() else problems.minBy { it.size }
        }
        return real.flatMap { compareOne(at, type, it) }.distinct()
    }

    private fun compareUnion(at: String, type: SerialDescriptor, options: List<JsonObject>): List<String> {
        val own = type.getElementDescriptor(1).elementDescriptors.associateBy { it.serialName }
        return options.flatMap { option ->
            val tag = option.getValue("properties").jsonObject.entries.first { "const" in it.value.jsonObject }
            val name = tag.value.jsonObject.getValue("const").jsonPrimitive.content
            val sub = own[name] ?: return@flatMap listOf("$at: no class for ${tag.key}=$name")
            compareFields("$at($name)", sub, option, ignore = setOf(tag.key))
        }
    }

    private fun compareOne(at: String, type: SerialDescriptor, schema: JsonObject): List<String> = when (type.kind) {
        StructureKind.CLASS, StructureKind.OBJECT -> if (schema.type == "object") compareFields(at, type, schema) else listOf("$at: ${schema.type}")
        StructureKind.LIST -> when {
            schema.type != "array" -> listOf("$at: list of ${schema.type}")
            "prefixItems" in schema -> schema.getValue("prefixItems").jsonArray.flatMap { compare("$at[]", type.getElementDescriptor(0), it) }
            else -> compare("$at[]", type.getElementDescriptor(0), schema.getValue("items"))
        }
        StructureKind.MAP -> when {
            schema.type != "object" -> listOf("$at: map of ${schema.type}")
            else -> {
                val values = schema["properties"]?.jsonObject?.values ?: listOfNotNull(schema["additionalProperties"] as? JsonObject)
                values.flatMap { compare("$at{}", type.getElementDescriptor(1), it) }.distinct()
            }
        }
        SerialKind.ENUM -> compareValues(at, (0 until type.elementsCount).map(type::getElementName).toSet(), schema)
        PrimitiveKind.STRING -> {
            val known = wireKeys(type)
            if (known != null) compareValues(at, known, schema) else expect(at, schema, "string")
        }
        PrimitiveKind.BOOLEAN -> expect(at, schema, "boolean")
        PrimitiveKind.INT -> if (EPOCH.containsMatchIn(at)) listOf("$at: a time in milliseconds does not fit an Int") else expect(at, schema, "integer")
        PrimitiveKind.LONG -> expect(at, schema, "integer")
        PrimitiveKind.DOUBLE -> expect(at, schema, "number", "integer")
        else -> listOf("$at: ${type.kind}")
    }

    fun isWireEnum(type: SerialDescriptor): Boolean = wireKeys(type) != null

    /** Keys of a `WireKey` enum, also behind `T?`. */
    private fun wireKeys(type: SerialDescriptor): Set<String>? {
        if (type is WireEnumDescriptor) return type.keys
        if (!type.isNullable) return null
        // `SerialDescriptorForNullable` keeps the real one in a field.
        val original = type.javaClass.declaredFields.firstOrNull { SerialDescriptor::class.java.isAssignableFrom(it.type) } ?: return null
        original.isAccessible = true
        return (original.get(type) as? WireEnumDescriptor)?.keys
    }

    private fun compareValues(at: String, own: Set<String>, schema: JsonObject): List<String> {
        val server = (schema["enum"]?.jsonArray ?: listOfNotNull(schema["const"])).map { it.jsonPrimitive.content }.toSet()
        if (server.isEmpty()) return expect(at, schema, "string")
        return (server - own).map { "$at: value \"$it\" is missing" }
    }

    private fun expect(at: String, schema: JsonObject, vararg types: String): List<String> {
        val values = schema["enum"]?.jsonArray ?: listOfNotNull(schema["const"])
        // `z.literal(5)` is a "number" in the document.
        val whole = values.isNotEmpty() && values.all { (it as? JsonPrimitive)?.longOrNull != null }
        val type = if (whole) "integer" else schema.type ?: return if (schema.isEmpty()) emptyList() else listOf("$at: ${schema.keys}")
        return if (type in types) emptyList() else listOf("$at: ${types.first()} here, $type there")
    }

    private fun compareFields(at: String, type: SerialDescriptor, schema: JsonObject, ignore: Set<String> = emptySet()): List<String> {
        val required = schema["required"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }.toSet()
        // A record whose keys are listed has all of them, and is a class here.
        val keys = schema["propertyNames"]?.let(::resolve)?.get("enum")?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
        val fields = schema["properties"]?.jsonObject.orEmpty() - ignore + keys.associateWith { schema.getValue("additionalProperties") }
        val own = (0 until type.elementsCount).associateBy(type::getElementName)
        val problems = fields.flatMap { (name, field) ->
            val index = own[name] ?: return@flatMap listOf("$at.$name: not read")
            val fieldType = type.getElementDescriptor(index)
            val mayMiss = (name !in required && name !in keys) || options(field).any { it.type == "null" }
            val copes = type.isElementOptional(index) || fieldType.isNullable
            compare("$at.$name", fieldType, field) + if (mayMiss && !copes) listOf("$at.$name: may be missing or null") else emptyList()
        }
        return problems + (own.keys - fields.keys - ignore).map { "$at.$it: the server has no such field" }
    }

    // Values

    /** What is wrong with [value] as a body of the form [schema]. */
    fun check(at: String, value: JsonElement, schema: JsonElement): List<String> {
        val options = options(schema)
        if (options.size > 1) {
            val problems = options.map { check(at, value, it) }
            return if (problems.any { it.isEmpty() }) emptyList() else problems.minBy { it.size }
        }
        val own = options.single()
        own["const"]?.let { return if (it == value) emptyList() else listOf("$at: $value instead of $it") }
        own["enum"]?.let { return if (value in it.jsonArray) emptyList() else listOf("$at: $value is not in $it") }
        return when (own.type) {
            null -> emptyList()
            "null" -> if (value is JsonNull) emptyList() else listOf("$at: not null")
            "boolean" -> if ((value as? JsonPrimitive)?.booleanOrNull != null) emptyList() else listOf("$at: no boolean")
            "integer", "number" -> checkNumber(at, value, own)
            "string" -> checkText(at, value, own)
            "array" -> if (value !is JsonArray) {
                listOf("$at: no list")
            } else {
                value.flatMapIndexed { i, item -> check("$at[$i]", item, own.getValue("items")) } + checkSize(at, value.size, own, "Items")
            }
            "object" -> if (value !is JsonObject) listOf("$at: no object") else checkObject(at, value, own)
            else -> listOf("$at: ${own.type}")
        }
    }

    private fun checkObject(at: String, value: JsonObject, schema: JsonObject): List<String> {
        val fields = schema["properties"]?.jsonObject.orEmpty()
        val missing = schema["required"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }.filter { it !in value }
        // Also where the server drops an unknown key without a word: it is still a mistake here.
        val unknown = if ("properties" in schema) value.keys - fields.keys else emptySet()
        return missing.map { "$at.$it: missing" } + unknown.map { "$at.$it: unknown" } +
            value.flatMap { (name, field) -> fields[name]?.let { check("$at.$name", field, it) }.orEmpty() }
    }

    private fun checkNumber(at: String, value: JsonElement, schema: JsonObject): List<String> {
        val number = (value as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull ?: return listOf("$at: no number")
        val low = schema["minimum"]?.jsonPrimitive?.doubleOrNull ?: Double.NEGATIVE_INFINITY
        val high = schema["maximum"]?.jsonPrimitive?.doubleOrNull ?: Double.POSITIVE_INFINITY
        return if (number in low..high) emptyList() else listOf("$at: $number is not in $low..$high")
    }

    private fun checkText(at: String, value: JsonElement, schema: JsonObject): List<String> {
        val text = (value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return listOf("$at: no text")
        val pattern = schema["pattern"]?.jsonPrimitive?.content
        val fits = pattern == null || Regex(pattern).containsMatchIn(text)
        return checkSize(at, text.length, schema, "Length") + if (fits) emptyList() else listOf("$at: \"$text\" does not match $pattern")
    }

    private fun checkSize(at: String, size: Int, schema: JsonObject, unit: String): List<String> {
        val low = schema["min$unit"]?.jsonPrimitive?.doubleOrNull ?: 0.0
        val high = schema["max$unit"]?.jsonPrimitive?.doubleOrNull ?: Double.POSITIVE_INFINITY
        return if (size.toDouble() in low..high) emptyList() else listOf("$at: size $size is not in $low..$high")
    }

    /** Fields that hold epoch milliseconds, by the naming rules of `01` section 6.2. */
    private val EPOCH = Regex("""\.(serverNow|\w+At|at|since|\w+Ms)(\[])?$""")
}
