# LWS Implementations

A minimal Linked Web Storage catalog of specifications and implementations:

- **Data:** a single [`catalog.yaml`](./catalog.yaml) file with DCAT
  `CatalogRecord` entries, specifications, programming languages,
  software, and people.
- **RDF:** parsed to JSON and combined with
  [`catalog.context.jsonld`](./catalog.context.jsonld); served as JSON-LD and
  Turtle through content negotiation.
- **HTML:** [Astro](https://astro.build/) + [Starlight](https://starlight.astro.build/),
  generated from the same catalog data.
- **Hosting:** Cloudflare Workers with static assets (`worker/index.js`,
  deployed at `https://w3id.lws-contrib.workers.dev/`).
- **Canonical URLs:** catalog records use `https://w3id.org/lws/<uuid>` (303
  redirecting to the Worker's flat `/<uuid>` routes); specifications use their
  W3C TR URL when published; programming languages use their Wikidata entity
  IRIs (`http://www.wikidata.org/entity/Q...`). Draft specs without a TR URL
  use a `https://w3id.org/lws/<uuid>` ID.

## Layout

```
catalog.yaml               all catalog data (records, specifications, languages, implementations, persons)
catalog.context.jsonld     custom JSON-LD context
site/                      Astro Starlight site
  scripts/sync.mjs         parses YAML, builds RDF, generates the / page
  scripts/build.sh         Cloudflare Workers Builds build command
  public/rdf/              generated JSON-LD and Turtle assets for the Worker (gitignored)
  src/content/docs/        generated Starlight pages (gitignored)
worker/index.js            Cloudflare Worker for content negotiation
.node-version              Node version for Workers Builds (24)
wrangler.toml              Worker, assets binding and content-negotiation config
```

## Local build

Requirements: Node >= 22.23.4.

```sh
cd site
npm ci
npm run build      # prebuild runs scripts/sync.mjs, then astro build
npm run preview    # static preview; the Worker only runs on Cloudflare
```

`scripts/sync.mjs` parses `catalog.yaml` with `yaml`, expands it with the
custom context using `jsonld`, writes Turtle with `n3`, and generates the
Starlight page at `/` listing software, specifications, programming languages,
and people from the same data.

## Catalog model

`catalog.yaml` has five top-level lists: `records`, `specifications`,
`languages`, `implementations`, and `persons`. Software entries under
`implementations` have `type: Software`; catalog records, software, and persons
use `https://w3id.org/lws/<uuid>` identifiers.
Specifications with a W3C TR URL use that TR shortlink as their identifier;
drafts without a TR URL use a UUID under `https://w3id.org/lws/`. Programming
languages use Wikidata entity IRIs (`wd:` = `http://www.wikidata.org/entity/`)
and follow the [Wikibase RDF dump format](https://www.mediawiki.org/wiki/Wikibase/Indexing/RDF_Dump_Format):
they are typed as `ProgrammingLanguage`. Software `language`
values reference those Wikidata IDs.

```yaml
records:
  - id: https://w3id.org/lws/249aff02-ff13-4520-82c9-873e3de60631
    type: CatalogRecord
    title: lws-server
    primaryTopic: https://w3id.org/lws/3a13401c-63a8-4009-8874-854380f3c494

  - id: https://w3id.org/lws/6579e486-bebd-41e8-abcf-2721921bd2d4
    type: CatalogRecord
    title: Linked Web Storage Protocol 1.0
    primaryTopic: https://www.w3.org/TR/lws10-core/

  - id: https://w3id.org/lws/95d4e15a-a558-4868-b282-95664fe58d83
    type: CatalogRecord
    title: Java
    primaryTopic: http://www.wikidata.org/entity/Q251

specifications:
  - id: https://www.w3.org/TR/lws10-core/
    type: Specification
    title: Linked Web Storage Protocol 1.0
    description: >-
      The Linked Web Storage Protocol specification aims to provide applications
      with secure and permissioned access to externally stored data in an
      interoperable way.

languages:
  - id: http://www.wikidata.org/entity/Q251
    type: ProgrammingLanguage
    title: Java
    description: object-oriented programming language

implementations:
  - id: https://w3id.org/lws/3a13401c-63a8-4009-8874-854380f3c494
    type: Software
    title: lws-server
    repository: https://github.com/ebremer/lws-server
    language: [http://www.wikidata.org/entity/Q251]
    contact: https://w3id.org/lws/a7fa5d3b-4185-4d78-8a8c-46c5fd87f06b
    license: Apache License 2.0
    client: not_applicable
    server: applicable

persons:
  - id: https://w3id.org/lws/a7fa5d3b-4185-4d78-8a8c-46c5fd87f06b
    type: Person
    name: Erich Bremer
    profiles:
      - id: https://github.com/ebremer
        type: Profile
        title: GitHub
```

The custom context maps:

- `CatalogRecord` → `dcat:CatalogRecord`, `primaryTopic` → `foaf:primaryTopic`
- `editorDraft` → `schema:url`
- `Specification` → `dcterms:Standard`
- `ProgrammingLanguage` → `schema:ComputerLanguage`
- `Software` → `sd:Software` (`https://w3id.org/okn/o/sd#Software`), `repository` →
  `schema:codeRepository`, `language` → `schema:programmingLanguage` (IRI)
- `contact` → `schema:maintainer`, `client`/`server` → `lws:client`/`lws:server`
- `Person` → `schema:Person`, `Profile` → `as:Profile`
- `profiles` uses JSON-LD `@reverse` on `as:describes`, so each profile is
  emitted as `<profile> as:describes <person>`

`catalog.context.jsonld` is also copied to `/catalog.context.jsonld` in the
built site. Generated JSON-LD documents embed the context inline.

## Representations and content negotiation

`worker/index.js` runs as a Cloudflare Worker with the built Astro files
bound as `ASSETS`. `wrangler.toml` sets `run_worker_first = true` so every
request enters the Worker. Record routes are flat UUID segments; topic slugs
include specification TR shortnames such as `/lws10-core`.

| Resource | `Accept: text/html` | `Accept: application/ld+json` | `Accept: text/turtle` |
|---|---|---|---|
| `/` | software, specifications, programming languages, and people lists | catalog graph as JSON-LD | catalog graph as Turtle |
| `/<record-uuid>` | catalog record page | catalog record as JSON-LD | catalog record as Turtle |
| `/<topic-slug>` | `303` to its catalog record | `303` to its catalog record | `303` to its catalog record |

Every catalog record has an HTML page and RDF representations on the same URL.
Only topic IDs in the local `https://w3id.org/lws/` namespace have redirects:
a request to `/<topic-uuid>` 303-redirects to the catalog record whose
`primaryTopic` is that topic. External IDs (W3C TR shortlinks, Wikidata
language IDs, and independent person URLs) are not redirected by the Worker.
The mapping is generated from `catalog.yaml` into `worker/redirects.js`.

All responses on those URLs carry `Vary: Accept` and a `Link` header with the
canonical `https://w3id.org/lws/...` URL. Requests with an unsupported explicit
`Accept` type (for example `application/rdf+xml`) receive `406 Not Acceptable`.
Only content negotiation is supported: internal `/rdf/` assets are not exposed
as `.jsonld` or `.ttl` routes.

Example:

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
`https://w3id.lws-contrib.workers.dev/<uuid>`, which serves HTML or RDF
depending on the `Accept` header (topic IDs redirect once more to their
catalog record).

## Connect the repository to Cloudflare Workers Builds

When connecting the repository to a Worker in the Cloudflare dashboard,
configure:

- **Build command:** `bash site/scripts/build.sh`
- **Deploy command:** `npx wrangler deploy`
- **Root directory:** leave empty (repository root)

The Worker is named `w3id` in `wrangler.toml` (giving
`https://w3id.lws-contrib.workers.dev/`). The build command enters `site/`,
runs `npm ci`, and then `npm run build`. `wrangler.toml` points `main` at
`worker/index.js` and binds the built `site/dist` directory as `ASSETS` with
`run_worker_first = true` and `html_handling = "drop-trailing-slash"`.
Cloudflare builds on every push to the production branch.

If you change the canonical namespace, update:

- `base_iri` and record/implementation/person/specification IDs in `catalog.yaml`
  (language IDs come from Wikidata)
- `site` in `site/astro.config.mjs`
- `site/scripts/sync.mjs` and `worker/index.js` canonical URLs
- `name` in `wrangler.toml` if the Worker name changes

## Updating the catalog

Edit `catalog.yaml` and rebuild. `records` reference specifications,
languages, software, or persons via `primaryTopic`; software entries reference
languages via `language` and people via `contact`; `client`/`server`
values are `applicable` (●), `partial` (◐), or `not_applicable` (○). The HTML
page at `/` lists software, specifications, programming languages, and people. Every catalog record has an HTML page and negotiated RDF representations at
`/<record-uuid>`; implementation, specification, language, and person IDs
303-redirect to their catalog record.

Every record page shows a type paragraph under the title (`Person`, `Software`,
`Programming Language`, or `Specification`). When the topic has an external ID
(TR shortlink, Wikidata entity, or independent person URL), the title also
links to it with an open-in-new-tab icon. Related records are linked on HTML
pages: a programming language page lists the software that uses it, and a
person page has the name as its main header with profiles and software as
unordered lists.
