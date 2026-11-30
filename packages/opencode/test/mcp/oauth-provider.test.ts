import { test, expect, describe } from "bun:test"
import { determineScope } from "@modelcontextprotocol/sdk/client/auth.js"
import { McpOAuthProvider, OAUTH_CALLBACK_PORT, OAUTH_CALLBACK_PATH } from "../../src/mcp/oauth-provider"
import type { McpAuth } from "../../src/mcp/auth"
import { Effect } from "effect"

// Stub auth — only synchronous getters are exercised in these tests
const stubAuth = {} as McpAuth.Interface

const makeProvider = (config: ConstructorParameters<typeof McpOAuthProvider>[2]) =>
  new McpOAuthProvider("test-server", "https://mcp.example.com/mcp", config, { onRedirect: async () => {} }, stubAuth)

describe("McpOAuthProvider.redirectUrl", () => {
  test("defaults to 127.0.0.1:19876/mcp/oauth/callback", () => {
    const provider = makeProvider({})
    expect(provider.redirectUrl).toBe(`http://127.0.0.1:${OAUTH_CALLBACK_PORT}${OAUTH_CALLBACK_PATH}`)
  })

  test("uses callbackPort when set", () => {
    const provider = makeProvider({ callbackPort: 6620 })
    expect(provider.redirectUrl).toBe(`http://127.0.0.1:6620${OAUTH_CALLBACK_PATH}`)
  })

  test("redirectUri takes precedence over callbackPort", () => {
    const provider = makeProvider({
      callbackPort: 6620,
      redirectUri: "http://127.0.0.1:9999/custom/callback",
    })
    expect(provider.redirectUrl).toBe("http://127.0.0.1:9999/custom/callback")
  })

  test("uses explicit redirectUri when set without callbackPort", () => {
    const provider = makeProvider({ redirectUri: "http://127.0.0.1:8080/oauth/callback" })
    expect(provider.redirectUrl).toBe("http://127.0.0.1:8080/oauth/callback")
  })
})

describe("McpOAuthProvider.clientMetadata", () => {
  test("includes redirect_uris from redirectUrl", () => {
    const provider = makeProvider({ callbackPort: 6620 })
    expect(provider.clientMetadata.redirect_uris).toEqual([`http://127.0.0.1:6620${OAUTH_CALLBACK_PATH}`])
  })

  test("includes scope when set in config", () => {
    const provider = makeProvider({ scope: "openid offline_access" })
    expect(provider.clientMetadata.scope).toBe("openid offline_access")
  })

  test("omits scope when not set in config", () => {
    const provider = makeProvider({})
    expect(provider.clientMetadata.scope).toBeUndefined()
  })

  test("sets token_endpoint_auth_method to client_secret_post when clientSecret provided", () => {
    const provider = makeProvider({ clientSecret: "secret" })
    expect(provider.clientMetadata.token_endpoint_auth_method).toBe("client_secret_post")
  })

  test("sets token_endpoint_auth_method to none when no clientSecret", () => {
    const provider = makeProvider({})
    expect(provider.clientMetadata.token_endpoint_auth_method).toBe("none")
  })
})

describe("MCP OAuth scope selection", () => {
  test("adds offline_access when the authorization server and client support refresh tokens", () => {
    expect(
      determineScope({
        resourceMetadata: {
          resource: "https://mcp.example.com/mcp",
          scopes_supported: ["resource.read"],
        },
        authServerMetadata: {
          issuer: "https://auth.example.com",
          authorization_endpoint: "https://auth.example.com/authorize",
          token_endpoint: "https://auth.example.com/token",
          response_types_supported: ["code"],
          scopes_supported: ["resource.read", "offline_access"],
        },
        clientMetadata: makeProvider({}).clientMetadata,
      }),
    ).toBe("resource.read offline_access")
  })

  test("does not add unsupported authorization server scopes", () => {
    expect(
      determineScope({
        resourceMetadata: {
          resource: "https://mcp.example.com/mcp",
          scopes_supported: ["resource.read"],
        },
        authServerMetadata: {
          issuer: "https://auth.example.com",
          authorization_endpoint: "https://auth.example.com/authorize",
          token_endpoint: "https://auth.example.com/token",
          response_types_supported: ["code"],
          scopes_supported: ["resource.read"],
        },
        clientMetadata: makeProvider({}).clientMetadata,
      }),
    ).toBe("resource.read")
  })
})

describe("McpOAuthProvider issuer binding", () => {
  const issuer = "https://auth.example.com/"

  const makeStoredProvider = (config: ConstructorParameters<typeof McpOAuthProvider>[2]) => {
    const entry: McpAuth.Entry = {}
    const auth = {
      getForUrl: () => Effect.succeed(entry),
      updateTokens: (_name: string, tokens: McpAuth.Tokens) => Effect.sync(() => void (entry.tokens = tokens)),
      updateClientInfo: (_name: string, info: McpAuth.ClientInfo) => Effect.sync(() => void (entry.clientInfo = info)),
    } as unknown as McpAuth.Interface
    const provider = new McpOAuthProvider(
      "test-server",
      "https://mcp.example.com/mcp",
      config,
      { onRedirect: async () => {} },
      auth,
    )
    return { provider, entry }
  }

  test("returns the issuer and the client secret expiry that the SDK saved", async () => {
    const { provider } = makeStoredProvider({})
    const expiry = Math.floor(Date.now() / 1000) + 3600

    await provider.saveClientInformation({
      client_id: "id",
      client_secret_expires_at: expiry,
      redirect_uris: [],
      issuer,
    })
    await provider.saveTokens({ access_token: "token", token_type: "Bearer", issuer })

    expect(await provider.clientInformation()).toMatchObject({ issuer, client_secret_expires_at: expiry })
    expect((await provider.tokens())?.issuer).toBe(issuer)
  })

  test("binds configured credentials to their issuer and keeps the secret out of the store", async () => {
    const { provider, entry } = makeStoredProvider({ clientId: "configured", clientSecret: "secret" })

    await provider.saveClientInformation({
      client_id: "configured",
      client_secret: "secret",
      redirect_uris: [],
      issuer,
    })

    expect(await provider.clientInformation()).toEqual({ client_id: "configured", client_secret: "secret", issuer })
    expect(entry.clientInfo?.clientSecret).toBeUndefined()
  })
})
