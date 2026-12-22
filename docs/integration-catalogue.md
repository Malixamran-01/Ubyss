# Connections catalogue

Open Connections → Add a connection → All apps. Search by service or publisher. Featured lists the curated integrations, and Directory includes remote MCP servers and REST API definitions. Two providers can offer the same service. Check the destination shown before authorizing either one.

## Sources and trust

Ubyss refreshes the [official MCP Registry](https://modelcontextprotocol.io/registry/about) and [APIs.guru](https://apis.guru/about) daily. The initial import runs in the background. Each source has its own database lease. A failed import retains prior records, and MCP pagination resumes from the most recent committed cursor. Set UBYSS_MCP_REGISTRY=off to disable the directory and scheduled public checks. A custom registry URL limits imports to that registry.

Official identifies a curated vendor MCP endpoint. Verified means the endpoint matches the registry publisher's domain. Community includes third-party providers. None of these describes a security audit. A logo alone does not establish identity.

Registry headers supply MCP credential fields. If a connection test requests authorization, use the sign-in option. For REST, the connector reads the selected specification from APIs.guru. It recognizes common key and bearer schemes. APIs that require bespoke authorization, regional URLs or complex security combinations may require Add your own.

Scheduled checks issue credential-free HEAD requests only to curated MCP endpoints. A challenge or method rejection shows that the endpoint responded. It does not prove a tool will work. Active connections also use Ubyss's normal connection tests.

When a directory listing changes address or advertised credential fields, open **Review needed** and compare both versions. An organisation administrator can approve the exact proposal. Leaving it pending blocks setup through that listing. Approval allows new connections and does not alter existing credentials. Review does not cover changes to a provider's internal tool behavior or silent changes inside a specification at an unchanged URL.

## Logos

The app loads artwork from Ubyss. Selected product domains use bundled [SVG Logos](https://github.com/gilbarbara/logos) via Iconify (CC0 collection, trademarks belong to their owners). Other sources include permitted registry artwork, GitHub avatars and cached site icons. A favicon service can see the public domain being requested. A locally generated geometric mark covers missing images.

## Hosted free tiers and trials

Choose Connections → Add a connection → Free. Follow the provider link and enter your own API key. Assign the connection and model to a workflow role. Each person needs their own connection. Ubyss supplies no shared key or automatic fallback.

- Chat uses Groq or OpenRouter Free. Provider rate limits and model availability apply. Grok (xAI) is a separate Featured connection.
- For images and video, use an Alibaba Cloud Model Studio Singapore key. Z-Image Turbo accepts a text prompt and Wan 2.1 Turbo makes five-second clips from text.

Check [trial eligibility](https://www.alibabacloud.com/help/en/model-studio/new-free-quota) and enable **Free Quota Only** before running if you want to avoid charges. Otherwise pay-as-you-go billing can apply after credits expire or run out. Ubyss estimates media spend at list prices and cannot see the provider's remaining trial balance.

## Module marketplace

A server lists reviewed modules from a signed index when its admin sets `UBYSS_MARKETPLACE_URL` (the index.json
address) and `UBYSS_MARKETPLACE_KEYS` (`id:base64` public keys, comma separated). Installing also needs
`UBYSS_MODULE_UPLOADS=on`. The server refuses a list that is unsigned, expired or older than one it has seen, and a
package whose SHA-256 or manifest differs from its entry.

Publishing (`scripts/marketplace-sign.mjs`): `keygen <name>` once, `hash <module.mjs>` per package, list it in
index.json (`version: 1`, `issuedAt`, `expiresAt` at most 90 days ahead, `modules[]` with id, name, version,
publisher, https url, sha256), then `sign <name>.key index.json` and host both files.

### Review rules

A module is listed only when a reviewer has checked all of these against the exact file that is hashed:

1. One self-contained JavaScript file of at most 512 kB, no minified or obfuscated code, no `eval`, `Function` or dynamic `import`.
2. Its manifest names every host it reaches in `permissions.egress`, and every secret it reads in `permissions.secrets`.
3. It sends a secret only to the service that issued it, and logs no secret, brief or output.
4. Writing, sending, paying or deleting tools are marked `sensitive`, so rules ask first by default.
5. It reports cost in its usage where the service charges, and states the period of any figure it shows.
6. The id's publisher part is the publisher's own; a new version keeps the id and raises the version.
7. The publisher answers security reports; a module with a known flaw is removed from the next list.
