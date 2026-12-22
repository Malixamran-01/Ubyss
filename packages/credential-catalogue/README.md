# @ubyss/credential-catalogue

Credential types for 329 APIs, as open data: who issues the credential, which hosts it may be sent to,
how it is sent, and for OAuth apps the authorization and token URLs and scope names. 58 services come
with a brand icon.

| Kind | Entries |
|---|---|
| `key` (one key or token) | 147 |
| `header` (a named header) | 90 |
| `basic` (username and password) | 35 |
| `oauth-app` (client ID and secret) | 57 |

```ts
import { SERVICES, loadIcons } from "@ubyss/credential-catalogue";

const stripe = SERVICES.find((s) => s.id === "stripe");
const icons = await loadIcons(); // { [slug]: { title, hex, path } }, path on a 24 by 24 grid
```

Each entry: `id`, `name`, `kind`, `hosts`, optional `sentAs` (`{ in: "header" | "query", name, prefix? }`), optional
`oauth` (`{ flow, authorizationUrl?, tokenUrl, scopes }`), optional `icon` (`{ slug, color }`) and `source`.

## Sources

- **[APIs.guru openapi-directory](https://github.com/APIs-guru/openapi-directory)**, CC0 1.0. One API per provider;
  only facts are taken from its OpenAPI definitions (server hosts, security scheme types, header and query parameter
  names, OAuth URLs and scope names). No descriptions or other text are copied.
- **[simple-icons](https://github.com/simple-icons/simple-icons) 16.41.0**, CC0 1.0. Slug, brand colour and
  SVG path. Icons that carry a licence of their own are left out; `no-icon.json` lists every service without an icon
  and the icons skipped for their licence.

Regenerate with `node scripts/credential-catalogue.mjs` in the Ubyss repository.

## Licence

The data and code are dedicated to the public domain under [CC0 1.0](./LICENSE). This covers this package only; the rest of the
Ubyss repository is proprietary and under its own licence.

**Logos are trademarks of their respective owners and are shown for identification only.** Their inclusion does not
imply endorsement by, or affiliation with, the brand. Follow each brand's guidelines (`guidelines` in icons.json) when
using a logo. Service names are likewise the property of their owners.

The catalogue is generated from public API definitions and may be incomplete or out of date. Check a service's own
documentation before relying on a host or scope.
