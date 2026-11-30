# `@openllmsh/sdk` architecture

One workspace package, eight internal layers. Boundaries that used to be
enforced by separate `package.json` deps are enforced by
`tests/sdk/layering.test.ts`.

```
protocol  ←  wire
          ←  tunnel  ←  vault
          ←  openapi
openapi + protocol  ←  mcp
any SDK layer       ←  client   (no node:*)
vault/crypto + vault/public-key-seal + wire SSE  ←  connect
```

| Folder | May import | Detail |
| --- | --- | --- |
| `protocol/` | `effect` only | Public Effect-Schema contracts. See `protocol/README.md`. |
| `wire/` | `effect`, `@openllmsh/sdk/protocol` | Pure wire transforms. See `wire/ARCHITECTURE.md`. |
| `tunnel/` | `@openllmsh/sdk/protocol`, `effect` | Sans-I/O mux / RTC / Noise. See `tunnel/ARCHITECTURE.md`. |
| `tunnel/codec*`, `tunnel/channel-envelope` | nothing outside themselves | Relay-safe subpaths. |
| `vault/` | `@openllmsh/sdk/protocol`, `@openllmsh/sdk/tunnel`, `@noble/ed25519`, `@scure/bip39`, `hash-wasm` | Zero-knowledge crypto. See `vault/ARCHITECTURE.md`. |
| `openapi/` | `@openllmsh/sdk/protocol` (+ committed JSON) | Spec + operations table + `callOperation`. |
| `mcp/` | `@openllmsh/sdk/openapi`, `@openllmsh/sdk/protocol`, `@openllmsh/sdk/client`, `@modelcontextprotocol/server` | Tool defs + `createMcpServer`; no `node:*`. |
| `client/` | any SDK layer; no `node:*` | I/O-injected facade (`createClient`): vault session, HTTP (`callOperation`), device tunnel (relay-mux + open ladder). |
| `connect/` | `@openllmsh/sdk/vault/crypto`, `@openllmsh/sdk/vault/public-key-seal`, `@openllmsh/sdk/wire/lib/streaming/sse` only | Server-side "Connect with OpenLLM" for third-party apps (`createConnect`, `connectRoutes`, `encryptedConnectionStore`): OAuth + PKCE, key pickup, token refresh, chat streaming, Fetch-API routes. Never the vault barrel (argon2 WASM). |

Rules that apply to every folder:

- Never `@openllm/{schema,core,db,api}`.
- No `node:*` outside the allow-list (`protocol/url-locality-dns.ts`,
  `tunnel/rtc-ice.ts`).
- No nested `package.json` under `packages/sdk/*/`.
- BUSL folders (`wire/`, `tunnel/`, `vault/`) each keep their own `LICENSE`.

Intra-SDK imports use the package's own name (`@openllmsh/sdk/protocol`) so
the public mirror is byte-identical to `packages/sdk` apart from the version
stamp. There is no `"."` root export — a root barrel would re-couple the
layers and drag vault's WASM into the relay bundle.

Published as one mirror (`openllmsh/sdk`) by `git subtree split
--prefix=packages/sdk`. The CLI mirror pins a single
`"@openllmsh/sdk": "github:openllmsh/sdk#<tag>"`.

## Tool access (issue #1120)

Four `protocol/` modules and one decoder folder carry the tool-access model:

- `tool-kinds.ts` is DATA only: `TOOL_KINDS` (kind → scope `public | account |
  caller`, families per wire, `why` + `evidence`, overrides). Families match the
  name, an optional `_preview`, an optional date. Client-executed shapes
  (`bash`, `text_editor`, `computer`, `shell`, `local_shell`, `apply_patch`,
  functions) are `client_tool`: caller-owned, never judged.
- `wire/lib/tool-kinds/` decodes a RAW body (`decodeToolKinds(wire, body)` →
  `{hits, callerOwned, kinds, needsAccount, wantsStore}`) and strips kinds from
  it (`stripToolKinds`, `forceStoreOff`). A typed tool outside every family
  fails closed (`unknown`); a typeless NAMED tool is the caller's own.
- `tool-access.ts` decides access from the key's permissions
  (`provider_account.use` for layer 3); `variant-adapter.ts` is the per-route
  capability and enable/isolate/approve/records contract (adapters are data in
  `wire/providers/*`, `STRIPPED_TOOLS_HEADER` and the dropped-record header are
  defined here once); `provider-tool-record.ts` is the canonical record of a
  provider-run tool and its per-wire encode/drop table.
- `permission-claim.ts` is the HMAC-signed claim a device checks (`aud` = its
  key id, `consumer`, `perms`, `policy_rev`, `exp` capped at the key's own
  expiry). `provider-tools.ts` and `mcp/tools/provider-tools.ts` are the
  CLI-only `/v1/provider-tools/{list,call}` contract and the MCP tools that
  call it upstream.
