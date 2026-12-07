# Declared steps: the `action` block

One HTTP request described in the manifest, made by the platform. No `index.js`, no sandbox, and reviewable at a glance. Use it whenever a step is a single call (or no call at all), optionally reading and writing the workflow's state and files around it. It cannot combine two calls or do arithmetic beyond the filters below. That needs code.

**Where it lives.** A declared module is not published from GitHub: a push publishes only code. It is created on the developer portal with **New module → Call an API**, and its `manifest.json` is edited on the module's action page, as a form or as JSON (both edit the same file). So write the manifest, keep a copy in the repository if you like (`modules/<slug>/manifest.json`), check it with `vsa test`, and paste it into the portal.

`vsa test` checks the manifest by the portal's rules (an `https://` `baseUrl` with no `{{input}}`, a relative path, items and pages, `state`, `storage`, `wait`, `sign`) but does not run it. The action page runs it with **Test the call** ("Save and test" while there are unsaved changes), with a real key filled in for the test. Publishing needs a test that came back on the success port, on the saved version. `$map` and `$if` cannot be edited in the form; paste them in the JSON.

## Shape

```json
"action": {
  "baseUrl": "https://api.example.com/v1",
  "request": {
    "method": "POST",
    "path": "messages",
    "query": {},
    "headers": { "Authorization": "Bearer {{config.apiKey}}" },
    "body": {
      "subject": "{{config.subject}}",
      "format": { "$if": "{{config.isHtml}}", "then": "html", "else": "text" },
      "content": "{{config.body}}",
      "recipients": { "$map": "{{config.to | list}}", "to": { "email": "{{item}}" } }
    }
  },
  "errorPath": "error.message",
  "outputs": { "sent": true, "to": "{{config.to | list}}", "statusCode": "{{status}}" }
}
```

| Key | Notes |
| --- | --- |
| `baseUrl` | The API's host, e.g. `"https://api.example.com/v1"`. `https://` only. May use `{{config.…}}`, never `{{input.…}}`. Required when there is a request: only VisualAutomate's own apps make a call as a connected account (`connection`) |
| `request.method` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, or exactly one `{{config.…}}` when the user picks it |
| `request.path` | Relative to the base URL. Never a full URL, never `..` |
| `request.query`, `request.headers`, `request.body` | Values may contain tokens. `headers` may also be exactly one `{{config.…}}` holding an object |
| `request.bodyType` | `json` (default), `form` (urlencoded, nested as `a[b]=c`: Stripe, Twilio), `multipart` (a `file` property becomes a file part) |
| `request.sign` | `{ "header": "X-Signature", "secret": "{{config.signingSecret}}", "prefix": "sha256=" }`: an HMAC-SHA256 of the body as sent, in hex. `secret` is exactly one `{{config.…}}` |
| `requires` | `{ "value": "{{input.id}}", "error": "Nothing to send yet." }`: fail with that sentence when the value is missing, before anything is sent |
| `failOnError` | Whether a non-2xx answer fails the step. `true` unless said; may be exactly one `{{config.…}}` so the user can turn it off |
| `outputs` | What the step hands on. Literals stay literal (`"sent": true` is a boolean) |
| `errorPath` | Where the provider puts its refusal reason, e.g. `error.message`. Absent: the whole body |
| `okPath` / `okValue` | For APIs that answer 200 to a failure. `"okPath": "ok"` (Slack); `"okPath": "status", "okValue": "OK"` (Google Places) |
| `items` | `{ "path": "data", "limit": 50 }`: the answer is a list at `path`; each item goes through `outputs` reading `{{item.…}}`, and the step hands on `{ items, count }`. `limit` default 100, max 1000 |
| `paginate` | See below |
| `state` | The workflow's values, read before the request and written after it. See below |
| `storage` | Files in the workflow's storage, read before and written after. See below |
| `wait` | `{ "seconds": 30 }` (or a token): a pause instead of a request, at most 240 seconds. `{{response}}` is `{ waitedSeconds, requestedSeconds, cut }` |

`ai` (VisualAutomate AI) is for VisualAutomate's own modules only: a module from the portal that declares it is refused. Call a model's own API in `request` with the user's key.

Leave out `request` for a step that only reshapes its fields (or only writes state or files):

```json
"action": { "outputs": { "recipients": "{{config.to | list}}", "howMany": "{{config.to | length}}" } }
```

## Tokens

| Token | Is |
| --- | --- |
| `{{config.x}}` | a field |
| `{{input.step_name.field}}` | data from an earlier step |
| `{{response.a.b}}` | the answer (in `outputs`) |
| `{{status}}` | HTTP status |
| `{{item}}`, `{{item.id}}` | the current item in `$map` or with `items` |
| `{{cursor}}` | the next page's cursor, with `paginate` |
| `{{headers.x-request-id}}` | a header of the answer (names in lower case) |
| `{{state.name}}`, `{{storage.name}}` | what a `state` or `storage` read (or a write's `as`) produced |
| `{{now}}` | the current time, ISO |
| `{{workflow.id}}`, `{{step.id}}` | the workflow and this step |

A string that is exactly one token keeps its type (`"{{config.isHtml}}"` sends a boolean). Text around a token makes it a string.

**Empty values:** a field of `query`, `headers`, `body` or `outputs` that resolves to nothing (`""`, `null`, missing, an empty list) is left out, so a field the user left blank is not sent. Dotted paths try a key containing dots first, so `{{response.@odata.nextLink}}` works.

Filters after a bar: `list` (value or comma-separated text to a list), `length`, `first`, `last`, `upper`, `lower`, `trim`, `number`, `json` (to text), `parse` (text that reads as JSON to what it means), `base64`, `urlencode` (for a value inside a URL the step builds itself, e.g. `"https://x/c.mp4?token={{response.token | urlencode}}"`; a request's `query` is encoded already), `exists` (true unless missing or `null`), `keys` (an object's keys), `range` (the numbers 1 to n, at most 1000).

Operators: `{ "$map": "<list token>", "to": <template using {{item}}> }` builds one entry per item; `{ "$if": "<token>", "then": a, "else": b }` picks by truthiness, or with `"equals": "html"` by comparing as text. In `outputs`, `"$merge": "{{response}}"` hands on an object's fields as they are, next to the named outputs (which win).

## An API with the user's own key

```json
{
  "description": "Get the current weather for a city",
  "auth": { "type": "none" },
  "properties": {
    "apiKey": { "label": "API key", "type": "secret", "required": true },
    "city": { "label": "City", "type": "string", "required": true }
  },
  "outputs": ["success", "error"],
  "outputFields": { "temperature": "Degrees Celsius", "summary": "In words" },
  "action": {
    "baseUrl": "https://api.example.com/v1",
    "request": {
      "method": "GET",
      "path": "weather",
      "query": { "q": "{{config.city}}" },
      "headers": { "Authorization": "Bearer {{config.apiKey}}" }
    },
    "errorPath": "error.message",
    "outputs": { "temperature": "{{response.current.temp}}", "summary": "{{response.current.summary}}" }
  }
}
```

## Pagination

```json
"request": { "method": "GET", "path": "v1/customers", "query": { "limit": "100", "starting_after": "{{cursor}}" } },
"items": { "path": "data", "limit": 500 },
"paginate": { "from": "item", "path": "id", "more": "has_more" }
```

| `from` | Next page from |
| --- | --- |
| `response` | a value in the answer (`response_metadata.next_cursor`, `paging.next.after`). With `"as": "url"` a next link becomes the next request (`@odata.nextLink`) |
| `item` | a value on the last item (Stripe `id` for `starting_after`) |
| `page` | a page number from `start` |
| `offset` | items so far |

Stops at `limit`, an empty page, `more` false, no next value, or `maxPages` (default 10, max 50).

## State: values between runs

```json
"state": {
  "read":  { "cursor": "cursor", "seen": { "list": "seen/", "values": true } },
  "write": [
    { "op": "max", "key": "cursor", "value": "{{response.next_cursor}}" },
    { "op": "increment", "key": "calls", "as": "calls" }
  ]
}
```

Reads happen before the request and are `{{state.<name>}}` in the request and outputs. Writes happen in order, only once the step succeeded (a failed call does not move a cursor); a write's result is `{{state.<as>}}` in the outputs. At most 10 reads and 10 writes.

| `op` | Takes |
| --- | --- |
| `set`, `setIfAbsent`, `max`, `append` | `value`; `append` also `maxItems` |
| `increment` | `by` (1 unless given) |
| `delete` | `key`, or `keys`: exactly one `{{config.…}}` holding the user's list |

Every write may have `ttlSeconds` (at least 60) and `as`. Keys: letters, digits and `. _ - /`, and only `{{config.…}}` tokens, never `{{input}}`, `{{response}}` or `{{item}}`. A key you write out yourself (`"cursor"`) is your module's own and stored under your plugin's id, so it cannot collide with another module's. A key that is exactly one `{{config.…}}` is the user's, used as it stands, for values other steps share.

## Storage: files without code

```json
"storage": {
  "read":  { "previous": { "op": "read", "path": "last.json", "format": "json" } },
  "write": [{ "op": "save", "path": "last.json", "content": "{{response}}", "format": "json", "as": "saved" }]
}
```

Reads: `read` (`path`, `format`: auto, text, json, base64), `info` (`path`), `list` (`folder`, `extensions`, `newestFirst`, `limit`). Writes: `save` (`path`, `content`, `format`, `contentType`, `optional`), `delete` (`path`, or `paths` as exactly one `{{config.…}}`), `download` (`url`, `path`, `contentType`: straight into storage at any size). Reading and saving stop at 3 MB. At most 10 of each.

A module from the portal works in a folder of its own, `modules/<plugin id>/` in the workflow's storage: every path it names lands there, one the user typed included. It cannot reach other files, and cannot make share links (`link`). Paths follow the same rule as state keys: never from `{{input}}`, `{{response}}`, `{{item}}`, `{{state}}` or `{{storage}}`.

## Checklist (nothing runs it for you)

- The JSON parses, and every `{{config.x}}` names a property that exists.
- `baseUrl` is `https://` and reads no `input`; there is no `connection`.
- `path` is relative, and the key goes in a header from a `secret` property.
- `outputs` covers every key in `outputFields`, and `errorPath`/`okPath` match the provider's documented error shape.
- Lists have `items` with a `limit`.
