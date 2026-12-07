/**
 * Check a manifest before the platform does.
 *
 * The developer portal refuses a push whose manifest does not validate, and a
 * declared step (an `action` block) or a trigger has no code for `vsa test` to
 * run, so until now nothing on a developer's machine looked at one at all. This
 * checks what the platform is known to refuse, in the platform's terms, and
 * warns about what it would silently drop or change.
 *
 * It is the SDK's own reading of those rules, written from the platform's
 * behaviour rather than copied from it, so it is a subset: a manifest that
 * passes here can still be refused by the portal, whose word is final. One
 * that fails here would be refused there.
 */
import { PUSH_CHECK } from "./platform-rules"

/** What a manifest makes a step. */
export type StepKind = "code" | "declared" | "outputs-only" | "trigger"

export interface ManifestCheck {
    /** False when the platform would refuse it. */
    ok: boolean
    kind: StepKind
    /** Why the platform would refuse it. */
    errors: string[]
    /** What the platform would drop, change or regret. */
    warnings: string[]
}

const KNOWN_BLOCKS = new Set([
    "properties", "inputs", "outputs", "outputFields", "auth", "trigger", "action",
    "timeoutMs", "memoryLimitMb", "icon", "color", "description", "version",
])
const PROPERTY_TYPES = new Set([
    "string", "number", "boolean", "select", "multiselect", "json", "code", "color", "date",
    "connection", "file", "path", "paths", "secret",
])
const AUTH_TYPES = new Set(["oauth2", "api_key", "basic", "none"])
const HOST_KEYS = ["url", "baseUrl", "base_url", "host"]
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"])
const BODY_TYPES = new Set(["json", "form", "multipart"])
const PAGINATE_FROM = new Set(["response", "item", "page", "offset"])
const MAX_ITEM_LIMIT = 1000
const MAX_PAGES = 50
const STATE_WRITE_OPS = new Set(["set", "delete", "increment", "setIfAbsent", "max", "append"])
const STORAGE_READ_FIELDS: Record<string, string[]> = {
    read: ["path", "format"],
    info: ["path"],
    list: ["folder", "extensions", "newestFirst", "limit"],
    link: ["path", "minutes"],
}
const STORAGE_WRITE_FIELDS: Record<string, string[]> = {
    save: ["path", "content", "format", "contentType", "optional", "as"],
    delete: ["path", "paths", "as"],
    download: ["url", "path", "contentType", "as"],
}
/** A step reads and writes a handful of values; more is a step that should be code. */
const MAX_READS = 10
const MAX_WRITES = 10
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const KEY_TEXT = /^[A-Za-z0-9._\-/]*$/
const ONE_CONFIG = /^\{\{\s*config\.[A-Za-z0-9_.]+\s*\}\}$/
const ANY_TOKEN = /\{\{\s*([^}|]+?)\s*(?:\|\s*[a-z0-9]+\s*)?\}\}/g
const CURSOR = /\{\{\s*cursor\s*(\||\}\})/

/**
 * What the platform says when a module from the developer portal declares an
 * `ai` block. Only VisualAutomate's own modules may spend a user's credits on AI.
 */
export const AI_IS_OURS = "Only VisualAutomate's own modules can use VisualAutomate AI, and this step is not one of them."
const MAX_MEMORY_MB = 128

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

const isRelativePath = (path: unknown): boolean =>
    typeof path === "string" && path.trim() !== "" && !/^[a-z][a-z0-9+.-]*:/i.test(path) && !path.startsWith("//")

/**
 * Check `raw`, the parsed manifest.json. `hasCode` says whether an index.js
 * (or plugin.ts) sits beside it.
 */
/**
 * Why a developer's step cannot use a connected account, and what to do instead.
 *
 * Only VisualAutomate's own apps act as somebody's mailbox, workspace or store.
 * A step built with this SDK reaches an API at its own address, with a key the
 * user enters in a `secret` property.
 */
export const ACCOUNTS_ARE_OURS =
    'Only VisualAutomate\'s own apps act as a connected account: call the API at its own address instead (action.baseUrl, or fetch in code), with a key the user enters in a property of type "secret"'

/** Each way a manifest would use a connected account, in words. Empty when it uses none. */
export function accountUseIn(manifest: unknown): string[] {
    if (!isObject(manifest)) return []
    const m = manifest as Record<string, unknown>
    const uses: string[] = []
    if (isObject(m.properties)) {
        for (const [key, value] of Object.entries(m.properties)) {
            if (!isObject(value)) continue
            if (value.type === "connection") uses.push(`properties.${key} is a connection: an account to act as`)
            if (value.optionsFrom !== undefined) uses.push(`properties.${key}.optionsFrom reads its options as an account`)
        }
    }
    if (isObject(m.action) && m.action.connection !== undefined) uses.push("action.connection makes the call as an account")
    if (m.trigger !== undefined) uses.push("trigger watches an account")
    if (isObject(m.auth) && typeof m.auth.provider === "string" && m.auth.provider) uses.push(`auth.provider names "${m.auth.provider}"`)
    return uses
}

export function checkManifest(raw: unknown, hasCode: boolean): ManifestCheck {
    const errors: string[] = []
    const warnings: string[] = []

    if (!isObject(raw)) {
        return { ok: false, kind: hasCode ? "code" : "declared", errors: ["manifest.json must be a JSON object."], warnings }
    }
    const m = raw

    const kind: StepKind = isObject(m.trigger)
        ? "trigger"
        : isObject(m.action)
          ? isObject(m.action.request) ? "declared" : "outputs-only"
          : "code"

    for (const key of Object.keys(m)) {
        if (!KNOWN_BLOCKS.has(key)) warnings.push(`"${key}" is not something a manifest can declare, and is dropped when the step is saved.`)
    }

    // ─── Properties ─────────────────────────────────────────────────────────
    const properties = isObject(m.properties) ? m.properties : {}
    if (m.properties !== undefined && !isObject(m.properties)) errors.push("properties must be an object of fields.")
    const typeOf = (name: unknown) => (typeof name === "string" && isObject(properties[name]) ? properties[name].type : undefined)

    for (const [key, value] of Object.entries(properties)) {
        if (!isObject(value)) {
            errors.push(`properties.${key} must be an object with at least a label and a type.`)
            continue
        }
        if (typeof value.type !== "string" || !PROPERTY_TYPES.has(value.type)) {
            warnings.push(`properties.${key} has type ${JSON.stringify(value.type)}, which the platform does not know; it becomes a plain text field.`)
        }
        if (typeof value.label !== "string" || !value.label.trim()) {
            warnings.push(`properties.${key} has no label; the canvas shows "${key}" instead.`)
        }
        if ((value.type === "select" || value.type === "multiselect") && value.options === undefined && value.optionsFrom === undefined) {
            warnings.push(`properties.${key} is a ${value.type} with no options and no optionsFrom; there is nothing to choose.`)
        }
        if (value.options !== undefined) {
            const options = Array.isArray(value.options) ? value.options : null
            if (!options || options.some((o) => !isObject(o) || typeof o.label !== "string" || typeof o.value !== "string")) {
                errors.push(`properties.${key}.options must be a list of { "label": "…", "value": "…" }, both text.`)
            }
        }
        if (value.optionsFrom !== undefined) checkOptionsFrom(key, value, typeOf, errors)
    }

    // ─── Auth, ports, limits ────────────────────────────────────────────────
    if (m.auth !== undefined) {
        if (!isObject(m.auth)) errors.push("auth must be an object.")
        else {
            if (typeof m.auth.type !== "string" || !AUTH_TYPES.has(m.auth.type)) {
                errors.push(`auth.type must be one of ${[...AUTH_TYPES].join(", ")}.`)
            } else if (m.auth.type !== "none" && !m.auth.provider) {
                // The platform wants a provider for every other type, and a
                // provider is an account to act as, which accountUseIn refuses.
                errors.push(`auth.type "${m.auth.type}" needs a provider to sign in to, and only VisualAutomate's own apps name one: use { "type": "none" } and take the user's key in a property of type "secret".`)
            }
            for (const key of HOST_KEYS) {
                if (key in m.auth) errors.push(`auth.${key} is refused: a manifest may not name a host. The provider's base URL belongs to the platform.`)
            }
        }
    }
    for (const ports of ["inputs", "outputs"] as const) {
        if (m[ports] !== undefined && (!Array.isArray(m[ports]) || (m[ports] as unknown[]).some((p) => typeof p !== "string"))) {
            errors.push(`${ports} must be a list of port names.`)
        }
    }
    if (Array.isArray(m.outputs) && m.outputs.length === 0 && kind !== "trigger") {
        warnings.push("outputs is empty: no line can be drawn from this step.")
    }
    if (m.timeoutMs !== undefined) {
        if (typeof m.timeoutMs !== "number" || m.timeoutMs <= 0) errors.push("timeoutMs must be a number of milliseconds.")
        else if (m.timeoutMs > PUSH_CHECK.maxTimeoutMs) warnings.push(`timeoutMs ${m.timeoutMs} is cut to ${PUSH_CHECK.maxTimeoutMs}, the most a step is given.`)
    }
    if (typeof m.memoryLimitMb === "number" && m.memoryLimitMb > MAX_MEMORY_MB) {
        warnings.push(`memoryLimitMb ${m.memoryLimitMb} is cut to ${MAX_MEMORY_MB}.`)
    }

    // ─── Declared steps ─────────────────────────────────────────────────────
    if (m.action !== undefined) {
        if (!isObject(m.action)) errors.push("action must be an object.")
        else checkAction(m.action, properties, typeOf, errors, warnings)
        if (hasCode) errors.push("This step has both an action block and code. A step is one or the other: remove index.js, or the action block.")
    }

    // ─── Triggers ───────────────────────────────────────────────────────────
    if (m.trigger !== undefined) {
        if (!isObject(m.trigger)) errors.push("trigger must be an object.")
        else checkTrigger(m.trigger, typeOf, errors, warnings)
    }

    if (kind === "code" && !hasCode) {
        errors.push("There is no index.js and no action or trigger block, so this step has nothing to run.")
    }

    // Only VisualAutomate's own apps act as a connected account: the platform
    // refuses a developer's step that names one, and the portal will not save
    // or publish it. So each way in is an error here, not a warning.
    for (const use of accountUseIn(m)) errors.push(`${use}. ${ACCOUNTS_ARE_OURS}`)

    return { ok: errors.length === 0, kind, errors, warnings }
}

function checkConnectionName(where: string, name: unknown, typeOf: (n: unknown) => unknown, errors: string[]): void {
    if (typeof name !== "string" || !name) {
        errors.push(`${where} must name one of this step's properties of type "connection".`)
    } else if (typeOf(name) === undefined) {
        errors.push(`${where} names "${name}", which is not one of this step's properties.`)
    } else if (typeOf(name) !== "connection") {
        errors.push(`${where} names "${name}", which is a ${String(typeOf(name))} property rather than a connection.`)
    }
}

function checkAction(
    a: Record<string, unknown>,
    properties: Record<string, unknown>,
    typeOf: (n: unknown) => unknown,
    errors: string[],
    warnings: string[],
): void {
    const request = a.request
    const hasRequest = isObject(request)
    if (request !== undefined && !hasRequest) {
        errors.push("action.request must be an object.")
        return
    }

    // ─── Where it goes ──────────────────────────────────────────────────────
    if (a.ai !== undefined) errors.push(`action.ai: ${AI_IS_OURS} Call a model's own API in action.request instead, with the user's key in a "secret" property.`)
    if (a.wait !== undefined) {
        checkWait(a.wait, errors)
        if (hasRequest || a.connection !== undefined || a.baseUrl !== undefined) errors.push("action.wait cannot go with a request, a connection or a baseUrl: waiting is the whole step.")
    }
    if (a.baseUrl !== undefined && !hasRequest) errors.push("action.baseUrl needs a request: there is nothing to send to it.")
    if (hasRequest) {
        const viaConnection = a.connection !== undefined
        const viaBaseUrl = a.baseUrl !== undefined
        if (viaConnection && viaBaseUrl) errors.push("action has both connection and baseUrl: a request goes as an account or to a named host, never both.")
        if (!viaConnection && !viaBaseUrl) errors.push("action.request needs baseUrl, the https:// host to call.")
        if (viaConnection) checkConnectionName("action.connection", a.connection, typeOf, errors)
        if (viaBaseUrl) {
            const problem = baseUrlProblem(a.baseUrl)
            if (problem) errors.push(`action.baseUrl ${problem}`)
        }
        checkRequest(request, viaBaseUrl, viaConnection, errors, warnings)
    }

    // ─── Before and after ───────────────────────────────────────────────────
    if (a.requires !== undefined) {
        const rq = a.requires
        if (!isObject(rq) || typeof rq.value !== "string" || !/\{\{[^}]+\}\}/.test(rq.value)) errors.push("action.requires.value must be a {{…}} the step cannot do without.")
        else if (typeof rq.error !== "string" || !rq.error.trim() || rq.error.length > 300) errors.push("action.requires.error must say, in at most 300 characters, what is missing.")
    }
    if (a.failOnError !== undefined) {
        if (typeof a.failOnError !== "boolean" && !(typeof a.failOnError === "string" && ONE_CONFIG.test(a.failOnError))) {
            errors.push("action.failOnError must be true, false or exactly one {{config.…}}.")
        } else if (!hasRequest) errors.push("action.failOnError needs a request: there is no answer to fail on.")
    }
    const stateWrites = a.state !== undefined ? checkState(a.state, errors) : 0
    const storageWrites = a.storage !== undefined ? checkStorage(a.storage, errors, warnings) : 0

    // ─── What it hands on ───────────────────────────────────────────────────
    if (a.outputs !== undefined && !isObject(a.outputs)) errors.push("action.outputs must be an object of name to value.")
    const outputCount = isObject(a.outputs) ? Object.keys(a.outputs).length : 0
    if (!hasRequest && a.ai === undefined && a.wait === undefined && outputCount === 0 && stateWrites === 0 && storageWrites === 0) {
        errors.push("action needs a request, some outputs, or a state or storage write: this one does nothing.")
    } else if (a.outputs === undefined) {
        warnings.push("action has no outputs: the step hands nothing on.")
    }
    for (const key of ["errorPath", "okPath", "okValue"] as const) {
        if (a[key] !== undefined && (typeof a[key] !== "string" || (key !== "errorPath" && !a[key]))) errors.push(`action.${key} must be text.`)
    }
    if (a.okValue !== undefined && a.okPath === undefined) errors.push("action.okValue needs an okPath to read.")
    if (a.items !== undefined) {
        if (!hasRequest) errors.push("action.items needs a request: a list comes out of an answer.")
        if (!isObject(a.items) || typeof a.items.path !== "string") errors.push('action.items must be { "path": "…" }, with "" when the answer is the list itself.')
        else if (a.items.limit !== undefined && (!Number.isInteger(a.items.limit) || (a.items.limit as number) < 1 || (a.items.limit as number) > MAX_ITEM_LIMIT)) {
            errors.push(`action.items.limit must be a whole number from 1 to ${MAX_ITEM_LIMIT}.`)
        }
    }
    if (a.paginate !== undefined) checkPaginate(a.paginate, request, a.items !== undefined, errors)

    const text = JSON.stringify({ baseUrl: a.baseUrl, request: a.request, outputs: a.outputs, requires: a.requires, state: a.state, storage: a.storage })
    for (const [, key] of text.matchAll(/\{\{\s*config\.([A-Za-z0-9_$]+)/g)) {
        if (!(key in properties)) warnings.push(`{{config.${key}}} names no property; it is always empty.`)
    }
}

/** Why a baseUrl is refused, or null. */
function baseUrlProblem(value: unknown): string | null {
    if (typeof value !== "string" || !value.trim()) return "must be a URL, like https://api.example.com/v1."
    const text = value.trim()
    for (const match of text.matchAll(ANY_TOKEN)) {
        if (!match[1].trim().startsWith("config.")) {
            return "may read the step's fields ({{config.…}}) but nothing else: what an earlier step hands on must not decide where a key is sent."
        }
    }
    if (ONE_CONFIG.test(text)) return null
    if (!/^https:\/\//i.test(text)) return "must start with https://."
    if (/[?#]/.test(text.replace(ANY_TOKEN, "x"))) return "must not carry a query or a fragment: put those in the request."
    return null
}

function checkRequest(
    request: Record<string, unknown>,
    viaBaseUrl: boolean,
    viaConnection: boolean,
    errors: string[],
    warnings: string[],
): void {
    const path = request.path
    if (typeof path !== "string" || (!path && !viaBaseUrl)) errors.push("action.request.path is required.")
    else if (/^[a-z]+:\/\//i.test(path) || path.startsWith("//") || path.includes("..")) errors.push("action.request.path must be a path relative to the base URL, never a full URL.")

    const chosenMethod = typeof request.method === "string" && request.method.includes("{{")
    const method = chosenMethod ? String(request.method) : String(request.method ?? "GET").toUpperCase()
    if (chosenMethod && !ONE_CONFIG.test(method)) errors.push("action.request.method must be a method, or exactly one {{config.…}} that holds one.")
    else if (!chosenMethod && !METHODS.has(method)) errors.push(`action.request.method must be one of ${[...METHODS].join(", ")}.`)

    if (typeof request.headers === "string" && !ONE_CONFIG.test(request.headers)) {
        errors.push("action.request.headers must be an object of name to value, or exactly one {{config.…}} holding one.")
    }
    if (request.bodyType !== undefined && !BODY_TYPES.has(String(request.bodyType))) {
        errors.push(`action.request.bodyType must be one of ${[...BODY_TYPES].join(", ")}.`)
    }
    if ((request.bodyType === "form" || request.bodyType === "multipart") && request.body !== undefined && !isObject(request.body)) {
        errors.push(`action.request.body must be an object of fields when it is sent as ${request.bodyType}.`)
    }
    if (request.sign !== undefined) {
        const sg = request.sign
        if (!isObject(sg)) errors.push("action.request.sign must be an object: header, secret and an optional prefix.")
        else {
            if (typeof sg.header !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(sg.header)) errors.push("action.request.sign.header must be a header name.")
            if (typeof sg.secret !== "string" || !ONE_CONFIG.test(sg.secret)) errors.push("action.request.sign.secret must be exactly one {{config.…}}: the user's own secret.")
            if (sg.prefix !== undefined && (typeof sg.prefix !== "string" || sg.prefix.length > 32 || /[\r\n]/.test(sg.prefix))) {
                errors.push("action.request.sign.prefix must be a short piece of text, like sha256=.")
            }
        }
    }
    if (request.body !== undefined && method === "GET") warnings.push("action.request has a body on a GET; most APIs ignore it.")
    if (viaConnection && isObject(request.headers)) {
        for (const header of Object.keys(request.headers)) {
            if (header.toLowerCase() === "authorization") warnings.push("action.request sets Authorization while acting as an account; the platform adds the account's credential itself.")
        }
    }
}

function checkPaginate(pg: unknown, request: unknown, hasItems: boolean, errors: string[]): void {
    if (!hasItems) errors.push("action.paginate needs action.items: pages are pages of a list.")
    if (!isObject(pg)) {
        errors.push("action.paginate must be an object.")
        return
    }
    if (!PAGINATE_FROM.has(String(pg.from))) {
        errors.push(`action.paginate.from must be one of ${[...PAGINATE_FROM].join(", ")}.`)
        return
    }
    if ((pg.from === "response" || pg.from === "item") && (typeof pg.path !== "string" || !pg.path)) {
        errors.push(`action.paginate.path must say where the next ${pg.from === "item" ? "item's value" : "value in the answer"} is.`)
    }
    if (pg.as !== undefined && pg.as !== "url" && pg.as !== "value") errors.push("action.paginate.as must be url or value.")
    if (pg.as === "url" && pg.from !== "response") errors.push("action.paginate.as: url only means something for a link in the answer (from: response).")
    if (pg.more !== undefined && (typeof pg.more !== "string" || !pg.more)) errors.push("action.paginate.more must be a path into the answer.")
    if (pg.start !== undefined && !Number.isInteger(pg.start)) errors.push("action.paginate.start must be a whole number.")
    if (pg.maxPages !== undefined && (!Number.isInteger(pg.maxPages) || (pg.maxPages as number) < 1 || (pg.maxPages as number) > MAX_PAGES)) {
        errors.push(`action.paginate.maxPages must be a whole number from 1 to ${MAX_PAGES}.`)
    }
    if (pg.as !== "url" && !CURSOR.test(JSON.stringify(request ?? null))) {
        errors.push("action.paginate needs {{cursor}} in the request, where the API wants the next position.")
    }
}

function checkWait(raw: unknown, errors: string[]): void {
    if (!isObject(raw)) {
        errors.push("action.wait must be an object with seconds.")
        return
    }
    for (const key of Object.keys(raw)) if (key !== "seconds") errors.push(`action.wait.${key} is not part of wait: only seconds.`)
    const seconds = raw.seconds
    if (typeof seconds === "number" ? !(Number.isFinite(seconds) && seconds >= 0) : typeof seconds !== "string" || !seconds.trim()) {
        errors.push("action.wait.seconds must be a number of 0 or more, or a template.")
    }
}

/** Why a state key or storage path is refused, or null. */
function keyProblem(key: unknown, where: string, emptyAllowed = false): string | null {
    if (typeof key !== "string" || (!emptyAllowed && !key.trim())) return `${where} must be a key.`
    for (const match of key.matchAll(ANY_TOKEN)) {
        const token = match[1].trim()
        if (!token.startsWith("config.")) return `${where} may only use {{config.…}}: a key taken from {{${token}}} would let what a run is handed choose which key is used.`
    }
    if (!KEY_TEXT.test(key.replace(ANY_TOKEN, ""))) return `${where} may only contain letters, digits and . _ - / besides {{config.…}}.`
    return null
}

/** Checks action.state; answers with how many writes it declares. */
function checkState(raw: unknown, errors: string[]): number {
    if (!isObject(raw)) {
        errors.push("action.state must be an object with read, write or both.")
        return 0
    }
    for (const part of Object.keys(raw)) if (part !== "read" && part !== "write") errors.push(`action.state.${part} is not part of state: read or write.`)
    if (raw.read === undefined && raw.write === undefined) errors.push("action.state needs read, write or both.")
    if (raw.read !== undefined) {
        if (!isObject(raw.read)) errors.push("action.state.read must be an object of name to key.")
        else {
            const entries = Object.entries(raw.read)
            if (entries.length > MAX_READS) errors.push(`action.state.read may read at most ${MAX_READS} values.`)
            for (const [name, source] of entries) {
                const where = `action.state.read.${name}`
                if (!NAME.test(name)) errors.push(`action.state.read: "${name}" is not a name: letters, digits and _.`)
                if (typeof source === "string") {
                    const problem = keyProblem(source, where)
                    if (problem) errors.push(problem)
                } else if (!isObject(source) || typeof source.list !== "string" || Object.keys(source).some((k) => k !== "list" && k !== "values")) {
                    errors.push(`${where} must be a key, or { "list": prefix }.`)
                } else {
                    if (source.values !== undefined && typeof source.values !== "boolean") errors.push(`${where}.values must be true or false.`)
                    const problem = keyProblem(source.list, `${where}.list`, true)
                    if (problem) errors.push(problem)
                }
            }
        }
    }
    if (raw.write === undefined) return 0
    if (!Array.isArray(raw.write)) {
        errors.push("action.state.write must be a list of operations.")
        return 0
    }
    if (raw.write.length > MAX_WRITES) errors.push(`action.state.write may do at most ${MAX_WRITES} operations.`)
    raw.write.forEach((w, i) => {
        const where = `action.state.write[${i}]`
        if (!isObject(w)) {
            errors.push(`${where} must be an object.`)
            return
        }
        const op = String(w.op)
        if (!STATE_WRITE_OPS.has(op)) {
            errors.push(`${where}.op must be one of ${[...STATE_WRITE_OPS].join(", ")}.`)
            return
        }
        if (w.keys !== undefined) {
            if (op !== "delete") errors.push(`${where}.keys is only for delete.`)
            else if (w.key !== undefined) errors.push(`${where}: a delete names key or keys, not both.`)
            else if (typeof w.keys !== "string" || !ONE_CONFIG.test(w.keys.trim())) errors.push(`${where}.keys must be exactly one {{config.…}}: the list is the user's.`)
        } else {
            const problem = keyProblem(w.key, `${where}.key`)
            if (problem) errors.push(problem)
        }
        const takesValue = op === "set" || op === "setIfAbsent" || op === "max" || op === "append"
        if (takesValue && w.value === undefined) errors.push(`${where} needs a value to ${op}.`)
        if (!takesValue && w.value !== undefined) errors.push(`${where}: ${op} takes no value.`)
        if (w.by !== undefined && op !== "increment") errors.push(`${where}.by is only for increment.`)
        if (w.maxItems !== undefined) {
            if (op !== "append") errors.push(`${where}.maxItems is only for append.`)
            else if (!Number.isInteger(w.maxItems) || (w.maxItems as number) < 1 || (w.maxItems as number) > 10_000) errors.push(`${where}.maxItems must be a whole number from 1 to 10000.`)
        }
        if (w.ttlSeconds !== undefined) {
            if (op === "delete") errors.push(`${where}: a deleted key has nothing to expire.`)
            else if (typeof w.ttlSeconds === "number" ? !(w.ttlSeconds >= 60) : typeof w.ttlSeconds !== "string") {
                errors.push(`${where}.ttlSeconds must be at least 60, or a {{config.…}} that says how long.`)
            }
        }
        if (w.as !== undefined && (typeof w.as !== "string" || !NAME.test(w.as))) errors.push(`${where}.as must be a name: letters, digits and _.`)
    })
    return raw.write.length
}

function storageSpecProblem(spec: unknown, where: string, fields: Record<string, string[]>): string | null {
    if (!isObject(spec)) return `${where} must be an object.`
    const allowed = fields[String(spec.op)]
    if (!allowed) return `${where}.op must be one of ${Object.keys(fields).join(", ")}.`
    for (const key of Object.keys(spec)) if (key !== "op" && !allowed.includes(key)) return `${where}.${key} is not something ${String(spec.op)} takes.`
    if (spec.op === "list") {
        if (spec.folder !== undefined) return keyProblem(spec.folder, `${where}.folder`, true)
    } else if (spec.op === "delete") {
        if ((spec.path === undefined) === (spec.paths === undefined)) return `${where}: a delete names path or paths, one of them.`
        if (spec.path !== undefined) return keyProblem(spec.path, `${where}.path`)
        if (typeof spec.paths !== "string" || !ONE_CONFIG.test(spec.paths.trim())) return `${where}.paths must be exactly one {{config.…}}: the list is the user's.`
    } else if (spec.op === "download") {
        if (spec.url === undefined) return `${where} needs a url to download.`
        if (spec.path !== undefined) return keyProblem(spec.path, `${where}.path`, true)
    } else {
        const problem = keyProblem(spec.path, `${where}.path`)
        if (problem) return problem
    }
    if (spec.op === "save" && spec.content === undefined) return `${where} needs content to save.`
    if (spec.optional !== undefined && typeof spec.optional !== "boolean") return `${where}.optional must be true or false.`
    if (spec.as !== undefined && (typeof spec.as !== "string" || !NAME.test(spec.as))) return `${where}.as must be a name: letters, digits and _.`
    return null
}

/** Checks action.storage; answers with how many writes it declares. */
function checkStorage(raw: unknown, errors: string[], warnings: string[]): number {
    if (!isObject(raw)) {
        errors.push("action.storage must be an object with read, write or both.")
        return 0
    }
    for (const part of Object.keys(raw)) if (part !== "read" && part !== "write") errors.push(`action.storage.${part} is not part of storage: read or write.`)
    if (raw.read === undefined && raw.write === undefined) errors.push("action.storage needs read, write or both.")
    if (raw.read !== undefined) {
        if (!isObject(raw.read)) errors.push("action.storage.read must be an object of name to operation.")
        else {
            const entries = Object.entries(raw.read)
            if (entries.length > MAX_READS) errors.push(`action.storage.read may look at most ${MAX_READS} times.`)
            for (const [name, spec] of entries) {
                if (!NAME.test(name)) errors.push(`action.storage.read: "${name}" is not a name: letters, digits and _.`)
                const problem = storageSpecProblem(spec, `action.storage.read.${name}`, STORAGE_READ_FIELDS)
                if (problem) errors.push(problem)
                if (isObject(spec) && spec.op === "link") {
                    warnings.push(`action.storage.read.${name} makes a share link, which only VisualAutomate's own modules may: on the platform this step fails when it gets there.`)
                }
            }
        }
    }
    let writes = 0
    if (raw.write !== undefined) {
        if (!Array.isArray(raw.write)) errors.push("action.storage.write must be a list of operations.")
        else {
            if (raw.write.length > MAX_WRITES) errors.push(`action.storage.write may do at most ${MAX_WRITES} operations.`)
            raw.write.forEach((spec, i) => {
                const problem = storageSpecProblem(spec, `action.storage.write[${i}]`, STORAGE_WRITE_FIELDS)
                if (problem) errors.push(problem)
            })
            writes = raw.write.length
        }
    }
    return writes
}

function checkTrigger(t: Record<string, unknown>, typeOf: (n: unknown) => unknown, errors: string[], warnings: string[]): void {
    checkConnectionName("trigger.connection", t.connection, typeOf, errors)
    if (!isObject(t.request) || !isRelativePath(t.request.path)) errors.push("trigger.request.path must be a path relative to the provider.")
    else if (t.request.method !== undefined && !["GET", "POST"].includes(String(t.request.method).toUpperCase())) {
        errors.push("trigger.request.method must be GET or POST.")
    }
    if (typeof t.items !== "string") errors.push('trigger.items must be the dotted path to the list in the answer ("" when the answer is the list).')
    if (typeof t.id !== "string" || !t.id) errors.push("trigger.id must be the dotted path, within an item, to what makes it unique.")
    if (t.poll !== undefined && typeof t.poll !== "number" && (typeof t.poll !== "string" || typeOf(t.poll) === undefined)) {
        errors.push("trigger.poll must be a number of minutes, or the name of a property that holds one.")
    }
    if (t.cursor !== undefined) {
        if (!isObject(t.cursor) || !["response", "item"].includes(String(t.cursor.from)) || typeof t.cursor.path !== "string") {
            errors.push('trigger.cursor must be { "from": "response" | "item", "path": "…" }.')
        } else if (t.cursor.initial !== "now") {
            warnings.push('trigger.cursor has no "initial": "now": switching the trigger on starts a run, at the user\'s cost, for every item already there.')
        }
    }
    if (t.hydrate !== undefined && (!isObject(t.hydrate) || !isRelativePath(t.hydrate.path))) {
        errors.push("trigger.hydrate.path must be a path relative to the provider.")
    }
    if (t.maxPerPoll !== undefined && (typeof t.maxPerPoll !== "number" || t.maxPerPoll < 1)) errors.push("trigger.maxPerPoll must be a positive number.")
}

function checkOptionsFrom(
    key: string,
    property: Record<string, unknown>,
    typeOf: (n: unknown) => unknown,
    errors: string[],
): void {
    const where = `properties.${key}.optionsFrom`
    if (property.type !== "select" && property.type !== "multiselect") {
        errors.push(`${where} only means something on a select or multiselect, and ${key} is a ${String(property.type)}.`)
    }
    const o = property.optionsFrom
    if (!isObject(o)) {
        errors.push(`${where} must be an object.`)
        return
    }
    checkConnectionName(`${where}.connection`, o.connection, typeOf, errors)
    if (typeof o.label !== "string" || !o.label.trim()) errors.push(`${where}.label must say what each option shows, e.g. {{item.name}}.`)
    if (typeof o.value !== "string" || !o.value.trim()) errors.push(`${where}.value must say what choosing it stores, e.g. {{item.id}}.`)
    if (!isObject(o.request) || !isRelativePath(o.request.path)) errors.push(`${where}.request.path must be a path relative to the provider.`)
    else {
        if (o.request.method !== undefined && String(o.request.method).toUpperCase() !== "GET") errors.push(`${where}.request must be a GET: options are read whenever somebody opens the step.`)
        if (o.request.body !== undefined) errors.push(`${where}.request cannot have a body: it is a GET.`)
    }
}
