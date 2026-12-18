# LWS Implementations

A minimal Linked Web Storage implementations site:

- **Data source:** a [LOKF](https://lokf.nolan-nichols.com/) bundle in
  `knowledge/`, with DCAT `CatalogRecord` entries whose `primaryTopic` is a
  specification or an implementation.
- **HTML:** [Astro](https://astro.build/) + [Starlight](https://starlight.astro.build/),
  built from the bundle before `astro build` (locally and in Workers Builds).
- **RDF:** JSON-LD and Turtle generated from the same bundle with the
  [`lokf`](https://lokf.nolan-nichols.com/) CLI.
- **Hosting:** Cloudflare Workers with static assets (`worker/index.js`,
  deployed at `https://w3id.lws-contrib.workers.dev/`) that negotiates
  representations from the `Accept` header.
- **Canonical URLs:** `https://w3id.org/lws/<uuid>` (303 redirecting to the
  Worker's flat `/<uuid>` routes).

## Layout

```
knowledge/                 LOKF bundle (source of truth)
  index.md                 bundle metadata: base_iri, context, title
  <uuid>.md                one CatalogRecord concept per entry (flat)
schema/
  lws-contrib.yaml         domain vocabulary (Implementation + fields)
  lokf.yaml                pinned LOKF core schema (0.12.0) plus Person `profiles` slot
site/                      Astro Starlight site
  scripts/sync-lokf.mjs    validates bundle, exports RDF, generates pages
  scripts/build.sh         Cloudflare Workers Builds build command
  public/rdf/              generated RDF artifacts (gitignored)
  src/content/docs/        generated Starlight pages (gitignored)
worker/index.js            Cloudflare Worker for content negotiation
.node-version              Node version for Workers Builds (24)
wrangler.toml              Worker, assets binding and content-negotiation config
```

`site/scripts/sync-lokf.mjs` passes `schema/lws-contrib.yaml` explicitly to
the `lokf` CLI. There is deliberately no root `pyproject.toml`: Cloudflare
Workers Builds detects it and tries `pip install .` before running the build
command.

## Local build

Requirements: Node >= 22.23.4, and either an installed `lokf` executable or
[`uv`](https://docs.astral.sh/uv/) on `PATH` (the build runs `uvx --from
'lokf[build]==0.12.0' lokf ...` by default).

```sh
cd site
npm ci
npm run build      # prebuild runs scripts/sync-lokf.mjs, then astro build
npm run preview    # static preview; the Worker only runs on Cloudflare
```

To use an already-installed `lokf` executable instead of `uvx`:

```sh
LOKF_EXECUTABLE=/path/to/lokf npm run build
```

Useful direct commands from the repository root:

```sh
uvx --from 'lokf[build]==0.12.0' lokf validate knowledge --schema schema/lws-contrib.yaml --check-refs --check-ids
uvx --from 'lokf[build]==0.12.0' lokf convert knowledge --schema schema/lws-contrib.yaml --format ttl
uvx --from 'lokf[build]==0.12.0' lokf export knowledge --schema schema/lws-contrib.yaml --out-dir /tmp/lws-export
```

## Representations and content negotiation

`worker/index.js` runs as a Cloudflare Worker with the built Astro files
bound as `ASSETS`. `wrangler.toml` sets `run_worker_first = true` so every
request enters the Worker. On HTML page URLs it looks at `Accept` and serves
the matching representation; otherwise it fetches the static Astro HTML from
`ASSETS`. Routes are flat UUID segments.

| Resource | HTML | `Accept: application/ld+json` | `Accept: text/turtle` |
|---|---|---|---|
| `/` | generated Starlight page | `/rdf/graph.jsonld` | `/rdf/graph.ttl` |
| `/<uuid>` | generated Starlight page | `/rdf/<uuid>.jsonld` | `/rdf/<uuid>.ttl` |

All responses on those URLs carry `Vary: Accept` and `Link` headers with the
alternate representations and the canonical `https://w3id.org/lws/...` URL.
Requests with an unsupported explicit `Accept` type (for example
`application/rdf+xml`) receive `406 Not Acceptable`. Generated RDF is also
directly fetchable under `/rdf/`.

Example (see `knowledge/` for the current UUIDs):

```sh
curl -i -H 'Accept: text/turtle' \
  https://w3id.lws-contrib.workers.dev/249aff02-ff13-4520-82c9-873e3de60631
curl -i -H 'Accept: application/ld+json' \
  https://w3id.lws-contrib.workers.dev/249aff02-ff13-4520-82c9-873e3de60631
```

### w3id.org 303 redirect

The canonical namespace is `https://w3id.org/lws/`. Its `perma-id/w3id.org`
`.htaccess` should redirect any path to the Worker, preserving the path:

```apache
RewriteEngine On
RewriteRule ^(.*)$ https://w3id.lws-contrib.workers.dev/$1 [R=303,L,NE]
```

Thus `https://w3id.org/lws/<uuid>` 303-redirects to
`https://w3id.lws-contrib.workers.dev/<uuid>` (HTML or RDF depending on
`Accept`).

## Connect the repository to Cloudflare Workers Builds

No GitHub Actions workflow is needed. When connecting the repository to a
Worker in the Cloudflare dashboard, configure:

- **Build command:** `bash site/scripts/build.sh`
- **Deploy command:** `npx wrangler deploy`
- **Root directory:** leave empty (repository root)

The Worker is named `w3id` in `wrangler.toml` (giving
`https://w3id.lws-contrib.workers.dev/`). The build command enters `site/`,
runs `npm ci`, and then `npm run build`. Workers Builds includes Node 24 and
`uv`/`uvx` in its build image, so the sync script uses
`uvx --from 'lokf[build]==0.12.0' lokf ...` without extra setup.
`wrangler.toml` points `main` at `worker/index.js` and binds the built
`site/dist` directory as `ASSETS` with `run_worker_first = true` and
`html_handling = "drop-trailing-slash"`. Cloudflare then builds on every
push to the production branch (and runs the preview command on other
branches).

If you change the canonical namespace, update:

- `base_iri` in `knowledge/index.md`, `site` in `site/astro.config.mjs`, and
  the canonical/redirect URLs in `site/scripts/sync-lokf.mjs`, `worker/index.js`
  and `schema/lws-contrib.yaml`
- `name` in `wrangler.toml` if the Worker name changes

## Catalog record model

Each file under `knowledge/` is a `CatalogRecord` concept. The record carries
the catalog metadata (`title`, `description`, `listingDate`, `source`) and an
inline `primaryTopic` describing the thing being catalogued.

```yaml
---
type: CatalogRecord
id: https://w3id.org/lws/249aff02-ff13-4520-82c9-873e3de60631
title: lws-server
primaryTopic:
  id: https://w3id.org/lws/3a13401c-63a8-4009-8874-854380f3c494
  type: Implementation
  title: lws-server
  repository: https://github.com/ebremer/lws-server
  language: [Java]
  contact:
    - type: Person
      id: https://w3id.org/lws/a7fa5d3b-4185-4d78-8a8c-46c5fd87f06b
      name: "@ebremer"
      profiles:
        - id: https://github.com/ebremer
          type: Profile
          title: GitHub
  license: Apache License 2.0
  client: not_applicable
  server: applicable
listingDate: 2026-12-18
source:
  - https://github.com/w3c/lws-protocol/blob/main/Implementations.md
---
```

All three entity kinds have `https://w3id.org/lws/<uuid>` IDs: the
`CatalogRecord`, its `primaryTopic` (`Implementation` or `Specification`), and
`Person` contacts. An `Implementation` keeps its source URL in `repository`;
a `Person` links GitHub/ORCID/etc. `Profile` objects via `profiles`.

`primaryTopic.type` can be `Implementation` (maps to
`schema:SoftwareSourceCode`) or `Specification` (maps to `dcterms:Standard`,
with an optional `publisher` Agent). RDF projection uses DCAT/FOAF/AS terms:

- `CatalogRecord` → `dcat:CatalogRecord`
- `primaryTopic` → `foaf:primaryTopic`
- `listingDate` → `dcterms:issued`
- `repository` → `schema:codeRepository`
- `profiles` → `as:Profile` (each value typed `as:Profile`)

The record IRI comes from `base_iri` plus its file path; explicit `id`s on
records, implementations and people use the same `https://w3id.org/lws/`
namespace. `schema/lokf.yaml` carries one local extension: the `profiles`
slot on `Person` (declared in `schema/lws-contrib.yaml`).

## Updating the list

Edit or add a `CatalogRecord` concept as `knowledge/<uuid>.md`, then rebuild.
Values for `client` and `server` are `applicable` (●), `partial` (◐), or
`not_applicable` (○). The page route is `/<uuid>` and the canonical URL is
`https://w3id.org/lws/<uuid>`.

Currently the software table from `Implementations.md` is modelled as
`CatalogRecord` → `Implementation`; the feature matrix is not included yet.
