/**
 * @visualautomate/plugin-sdk
 *
 * Three things: the types a plugin is written against, a way to run one on
 * your own machine before it goes anywhere near a canvas, and the checks the
 * platform applies to a plugin's code before it will accept it.
 *
 * Nothing here runs inside the sandbox. Plugin code is plain JavaScript that
 * the platform loads; this package exists so an editor can tell you what
 * `context` has on it, and so `visualautomate test` can call your execute with
 * a context that behaves like the real one.
 */

export * from "./types"
export * from "./simulate"
export * from "./validate"
export * from "./runtime"
export {
    BLOCKED_GLOBAL_NAMES,
    MAX_CODE_LENGTH,
    PLATFORM_NODE_MAJOR,
    PROVIDED_GLOBALS,
    PUSH_CHECK,
    DEFAULT_TIER,
    RETIRED_TIERS,
    SANDBOX_OVERRIDES,
    SANDBOX_TIERS,
    SIGNED_URL_SECONDS,
    STATE_LIMITS,
} from "./platform-rules"
export { ACCOUNTS_ARE_OURS, AI_IS_OURS, accountUseIn, checkManifest, type ManifestCheck, type StepKind } from "./manifest-check"
export { CONTEXT_API, BLOCKED_GLOBALS, type ContextApiEntry } from "./context-api"
