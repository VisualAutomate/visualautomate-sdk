/**
 * Running a plugin on your own machine, with a context that behaves.
 *
 * Storage and state are implemented here, in memory, with the same
 * signatures and the same edge cases the real ones have: `get` on a missing key
 * is `null` rather than a throw, `put` accepts a string or bytes, `list` is
 * prefix-filtered. A plugin that works against these works against the real
 * ones, which is the only property that makes a simulator worth having.
 *
 * WHAT IS DELIBERATELY NOT IMPLEMENTED: connections and media. Both are other
 * people's systems — an OAuth account and an ffmpeg container — and pretending
 * to be them would produce a plugin that passes here and fails on the canvas.
 * They are absent unless you pass a stub, and asking for one you did not stub
 * fails with a sentence saying so rather than with `undefined`.
 */

import type {
    PluginConnections,
    PluginContext,
    PluginExecutionResult,
    PluginMedia,
    PluginModule,
    PluginOutput,
    PluginState,
    PluginStorage,
    StorageListResult,
    StorageResult,
} from "./types"
import { SIGNED_URL_SECONDS, STATE_LIMITS, PUSH_CHECK } from "./platform-rules"
import { executeOf } from "./runtime"

/** A file held in memory, as the local storage keeps it. */
interface LocalFile {
    bytes: Uint8Array
    contentType: string
    uploadedAt: string
}

function toBytes(data: Uint8Array | string): Uint8Array {
    return typeof data === "string" ? new TextEncoder().encode(data) : data
}

/**
 * The account's files, in memory.
 *
 * Seeded from `options.storage` so a test can start with a file already there,
 * and readable afterwards through the returned `files` — which is how you
 * assert that a step wrote what it said it wrote.
 */
export function createLocalStorage(seed: Record<string, Uint8Array | string> = {}): {
    storage: PluginStorage
    files: Map<string, LocalFile>
} {
    const files = new Map<string, LocalFile>()
    for (const [path, data] of Object.entries(seed)) {
        files.set(path, {
            bytes: toBytes(data),
            contentType: "application/octet-stream",
            uploadedAt: new Date().toISOString(),
        })
    }

    const result = (path: string, file: LocalFile): StorageResult => ({
        url: `memory://${path}`,
        size: file.bytes.length,
        contentType: file.contentType,
        uploadedAt: file.uploadedAt,
        // The real one expires; this one does not, and says so rather than
        // inventing a date a test might come to rely on.
        expiresAt: "never (local simulation)",
    })

    const storage: PluginStorage = {
        async put(path, data, contentType = "application/octet-stream") {
            const file: LocalFile = {
                bytes: toBytes(data),
                contentType,
                uploadedAt: new Date().toISOString(),
            }
            files.set(path, file)
            return result(path, file)
        },
        async get(path) {
            return files.get(path)?.bytes ?? null
        },
        async delete(path) {
            files.delete(path)
        },
        async list(prefix) {
            const listed: StorageListResult["files"] = []
            let totalSize = 0
            for (const [path, file] of files) {
                if (prefix && !path.startsWith(prefix)) continue
                listed.push({
                    url: `memory://${path}`,
                    pathname: path,
                    size: file.bytes.length,
                    uploadedAt: file.uploadedAt,
                })
                totalSize += file.bytes.length
            }
            return { files: listed, totalSize }
        },
        async head(path) {
            const file = files.get(path)
            return file ? { size: file.bytes.length, contentType: file.contentType } : null
        },
        async signedUrl(path, seconds) {
            // The platform's clamp, so a test that asks for a day learns it gets an hour.
            const valid = Math.min(Math.max(Number(seconds) || SIGNED_URL_SECONDS.default, SIGNED_URL_SECONDS.min), SIGNED_URL_SECONDS.max)
            return files.has(path) ? `memory://${path}?expires=${valid}` : null
        },
        async shareUrl(path, seconds) {
            const valid = Number(seconds) || SIGNED_URL_SECONDS.default
            return files.has(path) ? `memory://share/${path}?expires=${valid}` : null
        },
        /**
         * Really fetches, because that is the only way to find out whether the
         * URL a plugin builds is the URL it meant. The bytes land in the same
         * in-memory store the rest of these read from.
         */
        async download(url, path, contentType) {
            const res = await fetch(url)
            if (!res.ok) throw new Error(`Downloading ${url} failed with status ${res.status}`)
            const file: LocalFile = {
                bytes: new Uint8Array(await res.arrayBuffer()),
                contentType: contentType ?? res.headers.get("content-type") ?? "application/octet-stream",
                uploadedAt: new Date().toISOString(),
            }
            files.set(path, file)
            return result(path, file)
        },
    }

    return { storage, files }
}

/** Workflow state, in memory. `values` is there so a test can look afterwards. */
export function createLocalState(seed: Record<string, unknown> = {}): {
    state: PluginState
    values: Map<string, unknown>
} {
    const values = new Map<string, unknown>(Object.entries(seed))
    const expiries = new Map<string, number>()
    const expired = (key: string) => {
        const at = expiries.get(key)
        if (at === undefined || at > Date.now()) return false
        values.delete(key)
        expiries.delete(key)
        return true
    }
    // The store's own limits, so a value that is too big or a TTL that is too
    // short fails here as it fails there.
    const encode = (op: string, key: string, value: unknown): string => {
        const encoded = JSON.stringify(value)
        if (encoded === undefined) throw new Error(`state.${op}("${key}"): the value must be JSON-serialisable.`)
        const bytes = new TextEncoder().encode(encoded).length
        if (bytes > STATE_LIMITS.maxValueBytes) {
            throw new Error(
                `state.${op}("${key}"): the value is ${Math.ceil(bytes / 1024)} KB once encoded, and a value may be at most `
                + `${STATE_LIMITS.maxValueBytes / 1024} KB. Put large data in storage and keep its path here.`,
            )
        }
        return encoded
    }
    const checkTtl = (op: string, key: string, ttl: unknown) => {
        if (ttl !== undefined && (typeof ttl !== "number" || ttl < STATE_LIMITS.minTtlSeconds)) {
            throw new Error(`state.${op}("${key}"): ttlSeconds must be at least ${STATE_LIMITS.minTtlSeconds}.`)
        }
    }
    const has = (key: string) => !expired(key) && values.has(key)
    // A TTL resets the expiry; without one, set forgets it and the operations
    // that change a value keep whatever expiry the key had, as the store does.
    const write = (key: string, encoded: string, ttl: number | undefined, keepExpiry: boolean) => {
        values.set(key, JSON.parse(encoded))
        if (ttl !== undefined) expiries.set(key, Date.now() + ttl * 1000)
        else if (!keepExpiry) expiries.delete(key)
    }

    const state: PluginState = {
        async get(key) {
            // `null` for a key that was never set, matching the real one. A
            // plugin that treats `undefined` and `null` differently should find
            // out here rather than on somebody's canvas.
            return has(key) ? values.get(key) : null
        },
        async set(key, value, options) {
            const encoded = encode("set", key, value)
            checkTtl("set", key, options?.ttlSeconds)
            write(key, encoded, options?.ttlSeconds, false)
        },
        async delete(key) {
            values.delete(key)
            expiries.delete(key)
        },
        async list(prefix, options) {
            const withValues = options?.values === true
            const limit = withValues ? STATE_LIMITS.maxListValues : STATE_LIMITS.maxListKeys
            const matching = [...values.keys()].filter((key) => !expired(key) && (!prefix || key.startsWith(prefix))).sort()
            const keys = matching.slice(0, limit).map((key) => {
                const at = expiries.get(key)
                return {
                    key,
                    expiresAt: at === undefined ? null : new Date(at).toISOString(),
                    ...(withValues ? { value: values.get(key) } : {}),
                }
            })
            return { keys, complete: matching.length <= limit }
        },
        async increment(key, by = 1, options) {
            checkTtl("increment", key, options?.ttlSeconds)
            if (typeof by !== "number" || !Number.isFinite(by)) throw new Error(`state.increment("${key}"): by must be a number.`)
            const current = has(key) ? values.get(key) : 0
            if (typeof current !== "number" || !Number.isFinite(current)) throw new Error(`"${key}" does not hold a number`)
            const next = current + by
            if (!Number.isFinite(next)) throw new Error("The result is not a finite number")
            write(key, JSON.stringify(next), options?.ttlSeconds, true)
            return next
        },
        async setIfAbsent(key, value, options) {
            const encoded = encode("setIfAbsent", key, value)
            checkTtl("setIfAbsent", key, options?.ttlSeconds)
            if (has(key)) return false
            write(key, encoded, options?.ttlSeconds, false)
            return true
        },
        async max(key, value, options) {
            checkTtl("max", key, options?.ttlSeconds)
            if (typeof value !== "number" && typeof value !== "string") throw new Error("max takes a number or a string")
            if (has(key)) {
                const stored = values.get(key)
                if (typeof stored !== typeof value) throw new Error(`"${key}" holds a different type than the value given`)
                if (value <= (stored as typeof value)) return stored as typeof value
            }
            write(key, JSON.stringify(value), options?.ttlSeconds, true)
            return value
        },
        async append(key, item, options) {
            checkTtl("append", key, options?.ttlSeconds)
            const current = has(key) ? values.get(key) : []
            if (!Array.isArray(current)) throw new Error(`"${key}" does not hold a list`)
            let list = [...current, JSON.parse(encode("append", key, item))]
            const maxItems = options?.maxItems
            if (maxItems !== undefined && list.length > maxItems) list = list.slice(list.length - maxItems)
            write(key, encode("append", key, list), options?.ttlSeconds, true)
            return list.length
        },
        async update(key, fn, options) {
            checkTtl("update", key, options?.ttlSeconds)
            const before = has(key) ? values.get(key) : null
            const next = await fn(before)
            if (next === undefined) return before as never
            write(key, encode("update", key, next), options?.ttlSeconds, false)
            return next
        },
    }
    return { state, values }
}

/**
 * What context.ai.run throws in a step built with this SDK, worded as the
 * platform's runner words it.
 */
export const AI_REFUSED =
    "context.ai.run is not available in this environment: VisualAutomate AI is only for VisualAutomate's own modules and your own Code step"

/** What a helper says when it is asked for and was not provided. */
function absent(name: string, what: string): never {
    throw new Error(
        `context.${name} is not available locally. ${what} `
        + `Pass a stub to simulate({ ${name}: … }) to test the code around it, `
        + `or run the step on a canvas to exercise the real thing.`,
    )
}

export interface SimulateOptions {
    /** What the steps before this one produced. */
    input?: Record<string, unknown>
    /** The fields somebody filled in on the canvas. */
    config?: Record<string, unknown>
    /** What the plugin was published with. */
    secrets?: Record<string, string>

    /** Files the account already has, as `{ "path/name.txt": "contents" }`. */
    storage?: Record<string, Uint8Array | string>
    /** Workflow state the run starts with. */
    state?: Record<string, unknown>
    /**
     * Stand-ins for the two helpers that cannot be simulated honestly.
     *
     * Give `connections` a fake that answers the requests your plugin makes,
     * and assert on what it was asked for — that is a better test of an
     * integration step than any simulation of a provider would be.
     *
     * @deprecated for `connections`: only VisualAutomate's own apps act as a
     * connected account, so a step you build is never given one. Stub `fetch`
     * through loadPluginCode instead.
     */
    connections?: PluginConnections
    media?: PluginMedia

    workflowId?: string
    nodeId?: string
    userId?: string
    executionId?: string
    /** How long the plugin may take, as the account's plan would cap it. */
    timeoutMs?: number
}

/** What `simulate` gives back: the result, and what the run left behind. */
export interface SimulateResult extends PluginExecutionResult {
    /** The files in storage when the step finished. */
    files: Map<string, LocalFile>
    /** The workflow state when the step finished. */
    state: Map<string, unknown>
}

/**
 * Run a plugin's `execute` the way the sandbox would.
 *
 * Same context shape, same timeout race, same normalising of the return value —
 * so a result that is `success` here is one the platform would also call
 * `success`.
 */
export async function simulate(
    plugin: PluginModule | PluginModule["execute"],
    options: SimulateOptions = {},
): Promise<SimulateResult> {
    const startTime = Date.now()

    const execute = executeOf(plugin)
    const { storage, files } = createLocalStorage(options.storage)
    const { state, values } = createLocalState(options.state)

    if (typeof execute !== "function") {
        return {
            status: "error",
            output: null,
            error:
                "Plugin must export an execute function: `module.exports = { execute }`, "
                + "`module.exports.execute = …`, or a function as `module.exports` or `module.exports.default`.",
            durationMs: Date.now() - startTime,
            files,
            state: values,
        }
    }

    const context: PluginContext = {
        workflowId: options.workflowId ?? "local-workflow",
        nodeId: options.nodeId ?? "local-node",
        userId: options.userId ?? "local-user",
        executionId: options.executionId ?? `local-${Date.now()}`,
        startedAt: new Date(startTime).toISOString(),
        secrets: options.secrets ?? {},
        storage,
        state,
        // Absent unless a stub is given, as on the platform when no account was
        // chosen for the step: the push check runs a step with only the accounts
        // its test file names, and none can be named here.
        connections: options.connections,
        media:
            options.media ??
            ({
                run: async () => absent("media", "It runs ffmpeg in a container of its own."),
            } as PluginMedia),
        // As on the platform for a module from the developer portal.
        ai: {
            run: async () => {
                throw new Error(AI_REFUSED)
            },
        },
    }

    const timeoutMs = options.timeoutMs ?? PUSH_CHECK.defaultTimeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () => reject(new Error(`Plugin execution timed out after ${timeoutMs}ms`)),
            timeoutMs,
        )
    })

    try {
        const raw = await Promise.race([
            Promise.resolve(execute(options.input ?? {}, options.config ?? {}, context)),
            timeout,
        ])

        const durationMs = Date.now() - startTime

        if (!raw || typeof raw !== "object") {
            return {
                status: "error",
                output: null,
                error:
                    "A plugin must return an object like { output: \"success\", data: {} }. "
                    + `This one returned ${raw === undefined ? "undefined" : JSON.stringify(raw)}.`,
                durationMs,
                files,
                state: values,
            }
        }

        const output = raw as PluginOutput
        if (typeof output.output !== "string") {
            return {
                status: "error",
                output: null,
                error:
                    "The returned object has no `output`. That field names which port the run leaves "
                    + "by — usually \"success\" or \"error\" — and it has to be one of the `outputs` "
                    + "in your manifest.",
                durationMs,
                files,
                state: values,
            }
        }

        return {
            status: "success",
            output: { ...output, data: output.data ?? {} },
            durationMs,
            outputPort: output.output,
            logs: output.metadata?.logs,
            files,
            state: values,
        }
    } catch (error) {
        const durationMs = Date.now() - startTime
        // Read as the platform reads it, by duck typing: an error thrown inside a
        // step's own context is not an instance of this realm's Error.
        const message =
            error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string"
                ? (error as { message: string }).message
                : String(error)
        return {
            status: message.includes("timed out") ? "timeout" : "error",
            output: null,
            error: message,
            durationMs,
            files,
            state: values,
        }
    } finally {
        if (timer) clearTimeout(timer)
    }
}
