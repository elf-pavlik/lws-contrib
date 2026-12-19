// Build the RDF representations and Starlight pages from catalog.yaml.
//
// catalog.yaml is parsed to JSON-LD using catalog.context.jsonld. The Starlight
// page at / lists implementations, specifications, and programming languages;
// catalog records get pages at /<slug>, while topic IDs (implementations,
// specifications, languages, persons) 303-redirect to their catalog record.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import jsonld from 'jsonld';
import { Parser, Writer } from 'n3';
import { parse as parseYaml } from 'yaml';

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = resolve(HERE, '..');
const REPO = resolve(SITE, '..');
const CATALOG = resolve(REPO, 'catalog.yaml');
const CONTEXT = resolve(REPO, 'catalog.context.jsonld');
const DOCS = resolve(SITE, 'src/content/docs');
const PUBLIC = resolve(SITE, 'public');
const PUBLIC_RDF = resolve(PUBLIC, 'rdf');

const PREFIXES = {
  as: 'https://www.w3.org/ns/activitystreams#',
  dcat: 'http://www.w3.org/ns/dcat#',
  dcterms: 'http://purl.org/dc/terms/',
  foaf: 'http://xmlns.com/foaf/0.1/',
  lws: 'https://w3id.org/lws/vocab/',
  schema: 'http://schema.org/',
  wd: 'http://www.wikidata.org/entity/',
  wdt: 'http://www.wikidata.org/prop/direct/',
  wikibase: 'http://wikiba.se/ontology#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
};

const APPLICABILITY = {
  applicable: { symbol: '●', label: 'Applicable' },
  partial: { symbol: '◐', label: 'Partially Applicable' },
  not_applicable: { symbol: '○', label: 'Not Applicable' },
};

const asList = (value) => {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
};
const hasType = (node, type) => asList(node?.type).includes(type);

const cell = (value) => String(value ?? '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const link = (label, href) => `[${cell(label)}](${href})`;
const yamlString = (value) => JSON.stringify(String(value).replace(/\s+/g, ' ').trim());
const slugOf = (node) =>
  String(typeof node === 'string' ? node : node.id).replace(/\/+$/, '').split('/').pop();

function canonicalHead(canonicalUrl) {
  return `head:
  - tag: link
    attrs:
      rel: canonical
      href: ${yamlString(canonicalUrl)}
  - tag: meta
    attrs:
      property: og:url
      content: ${yamlString(canonicalUrl)}`;
}

function applicability(value, long = false) {
  const entry = APPLICABILITY[value];
  if (!entry) return cell(value || '—');
  return long ? `${entry.symbol} ${entry.label}` : entry.symbol;
}

function languagesOf(value, byId, recordByTopic) {
  const list = asList(value).map((language) =>
    typeof language === 'string' ? (byId.get(language) ?? { id: language }) : language,
  );
  if (!list.length) return '—';
  return list
    .map((language) => {
      if (typeof language === 'string') return cell(language);
      const label = language.title || language.name || language.id || 'language';
      const record = language.id ? recordByTopic.get(language.id) : null;
      return record ? link(label, `/${slugOf(record)}`) : cell(label);
    })
    .join(', ');
}

function contacts(value, byId, recordByTopic) {
  const list = asList(value).map((agent) =>
    typeof agent === 'string' ? (byId.get(agent) ?? { id: agent }) : agent,
  );
  if (!list.length) return '—';
  return list
    .map((person) => {
      if (typeof person === 'string') return cell(person);
      const label = person.name || person.id || 'person';
      const record = person.id ? recordByTopic.get(person.id) : null;
      return record ? link(label, `/${slugOf(record)}`) : cell(label);
    })
    .join(', ');
}

function rdfLinks(slug) {
  return `RDF representations: ${link('JSON-LD', `/rdf/${slug}.jsonld`)} · ${link('Turtle', `/rdf/${slug}.ttl`)}`;
}

function fieldTable(rows) {
  return `| Field | Value |
| --- | --- |
${rows.map(([label, value]) => `| ${label} | ${value} |`).join('\n')}`;
}

function asyncToTurtle(document) {
  return (async () => {
    const nquads = await jsonld.toRDF(document, { format: 'application/n-quads' });
    const quads = new Parser({ format: 'N-Quads' }).parse(nquads);
    const writer = new Writer({ prefixes: PREFIXES });
    writer.addQuads(quads);
    return await new Promise((resolvePromise, reject) => {
      writer.end((error, result) => (error ? reject(error) : resolvePromise(result)));
    });
  })();
}

const data = parseYaml(readFileSync(CATALOG, 'utf8'));
const contextDocument = JSON.parse(readFileSync(CONTEXT, 'utf8'));
const context = contextDocument['@context'] ?? contextDocument;

const records = data.records ?? [];
const implementations = data.implementations ?? [];
const persons = data.persons ?? [];
const specifications = data.specifications ?? [];
const languages = data.languages ?? [];
const allNodes = [...records, ...implementations, ...persons, ...specifications, ...languages];
const byId = new Map(allNodes.map((node) => [node.id, node]));

const topicOf = (record) =>
  typeof record.primaryTopic === 'string' ? byId.get(record.primaryTopic) : record.primaryTopic;
const recordByTopic = new Map(
  records.map((record) => [typeof record.primaryTopic === 'string' ? record.primaryTopic : record.primaryTopic?.id, record]),
);

const addToIndex = (index, key, value) => {
  if (!key) return;
  const list = index.get(key) ?? [];
  list.push(value);
  index.set(key, list);
};

const implementationsByLanguage = new Map();
const implementationsByPerson = new Map();
for (const implementation of implementations) {
  for (const language of asList(implementation.language)) {
    addToIndex(
      implementationsByLanguage,
      typeof language === 'string' ? language : language?.id,
      implementation,
    );
  }
  for (const contact of asList(implementation.contact)) {
    addToIndex(
      implementationsByPerson,
      typeof contact === 'string' ? contact : contact?.id,
      implementation,
    );
  }
}

const graphDocument = { '@context': context, '@graph': allNodes };

// A record representation carries the record plus the nodes it references.
function recordDocument(record) {
  const nodes = [record];
  const seen = new Set([record.id]);
  const add = (node) => {
    if (node && typeof node === 'object' && !seen.has(node.id)) {
      seen.add(node.id);
      nodes.push(node);
    }
  };
  const topic = topicOf(record);
  add(topic);
  if (topic) {
    for (const contact of asList(topic.contact)) {
      add(typeof contact === 'string' ? byId.get(contact) : contact);
    }
    for (const language of asList(topic.language)) {
      add(typeof language === 'string' ? byId.get(language) : language);
    }
    add(typeof topic.publisher === 'string' ? byId.get(topic.publisher) : topic.publisher);
  }
  return { '@context': context, '@graph': nodes };
}

function profilesList(person) {
  return asList(person.profiles)
    .map((profile) => {
      const url = typeof profile === 'string' ? profile : profile?.id;
      const title = (typeof profile === 'object' && profile.title) || url;
      return url ? link(title, url) : cell(title);
    })
    .join(', ') || '—';
}

function implementationLinks(list, recordByTopic) {
  if (!list?.length) return '—';
  return list
    .map((implementation) => {
      const record = recordByTopic.get(implementation.id);
      return record
        ? link(implementation.title, `/${slugOf(record)}`)
        : cell(implementation.title);
    })
    .join(', ');
}

function recordPage(record, topic, byId, recordByTopic) {
  const slug = slugOf(record);
  if (hasType(topic, 'ProgrammingLanguage')) {
    const rows = [
      ['Wikidata', link(slugOf(topic), topic.id)],
    ];
    if (topic.description || record.description) {
      rows.push(['Description', cell(record.description || topic.description)]);
    }
    if (topic.instanceOf) {
      rows.push(['Instance of', link('programming language (Q9143)', topic.instanceOf)]);
    }
    rows.push([
      'Implementations',
      implementationLinks(implementationsByLanguage.get(topic.id), recordByTopic),
    ]);
    if (record.listingDate) rows.push(['Listed', cell(record.listingDate)]);
    return `---
title: ${yamlString(record.title)}
${canonicalHead(record.id)}
---

${fieldTable(rows)}

${rdfLinks(slug)}
`;
  }
  if (hasType(topic, 'Specification')) {
    const localPrefix = data.base_iri || 'https://w3id.org/lws/';
    const specTitle = topic.title || record.title;
    const specHref =
      topic.id && !String(topic.id).startsWith(localPrefix) ? topic.id : null;
    const rows = [
      ['Specification', specHref ? link(specTitle, specHref) : cell(specTitle)],
    ];
    if (topic.editorDraft) {
      rows.push(["Editor's Draft", link(topic.editorDraft, topic.editorDraft)]);
    }
    if (topic.description || record.description) {
      rows.push(['Description', cell(record.description || topic.description)]);
    }
    if (record.listingDate) rows.push(['Listed', cell(record.listingDate)]);
    return `---
title: ${yamlString(record.title)}
${canonicalHead(record.id)}
---

${fieldTable(rows)}

${rdfLinks(slug)}
`;
  }
  if (hasType(topic, 'Person')) {
    const rows = [
      ['Name', cell(topic.name || record.title)],
      ['Profiles', profilesList(topic)],
      [
        'Implementations',
        implementationLinks(implementationsByPerson.get(topic.id), recordByTopic),
      ],
    ];
    if (record.listingDate) rows.push(['Listed', cell(record.listingDate)]);
    return `---
title: ${yamlString(record.title)}
${canonicalHead(record.id)}
---

${fieldTable(rows)}

${rdfLinks(slug)}
`;
  }
  const implementationRecord = topic ? recordByTopic.get(topic.id) : null;
  const rows = [
    ['Implementation', topic
      ? implementationRecord ? link(topic.title, `/${slugOf(implementationRecord)}`) : cell(topic.title)
      : '—'],
    ['Repository', topic?.repository ? link(topic.repository, topic.repository) : '—'],
  ];
  if (topic?.description || record.description) {
    rows.push(['Description', cell(record.description || topic.description)]);
  }
  rows.push(
    ['Language', languagesOf(topic?.language, byId, recordByTopic)],
    ['Contact', contacts(topic?.contact, byId, recordByTopic)],
    ['License', cell(topic?.license || '—')],
    ['Client', applicability(topic?.client, true)],
    ['Server', applicability(topic?.server, true)],
  );
  if (record.listingDate) rows.push(['Listed', cell(record.listingDate)]);
  return `---
title: ${yamlString(record.title)}
${canonicalHead(record.id)}
---

${fieldTable(rows)}

${rdfLinks(slug)}
`;
}

async function writeRdf(node, nodes) {
  const document = { '@context': context, '@graph': nodes };
  const slug = slugOf(node);
  writeFileSync(join(PUBLIC_RDF, `${slug}.jsonld`), `${JSON.stringify(document, null, 2)}\n`);
  writeFileSync(join(PUBLIC_RDF, `${slug}.ttl`), await asyncToTurtle(document));
}

rmSync(DOCS, { recursive: true, force: true });
mkdirSync(DOCS, { recursive: true });
rmSync(PUBLIC_RDF, { recursive: true, force: true });
mkdirSync(PUBLIC_RDF, { recursive: true });

// Publish the context alongside the generated RDF.
cpSync(CONTEXT, join(PUBLIC, 'catalog.context.jsonld'));

writeFileSync(join(PUBLIC_RDF, 'graph.jsonld'), `${JSON.stringify(graphDocument, null, 2)}\n`);
writeFileSync(join(PUBLIC_RDF, 'graph.ttl'), await asyncToTurtle(graphDocument));

for (const record of records) {
  if (!topicOf(record)) throw new Error(`primaryTopic not found for record ${record.id}`);
  await writeRdf(record, recordDocument(record)['@graph']);
  writeFileSync(join(DOCS, `${slugOf(record)}.md`), recordPage(record, topicOf(record), byId, recordByTopic));
}

// Topic IDs (persons, implementations, specifications) 303-redirect to the
// catalog record whose primaryTopic is that topic.
const redirects = {};
for (const record of records) {
  const topicId = typeof record.primaryTopic === 'string' ? record.primaryTopic : record.primaryTopic?.id;
  if (topicId && topicId !== record.id) redirects[slugOf(topicId)] = slugOf(record);
}
writeFileSync(
  resolve(REPO, 'worker/redirects.js'),
  `// Generated by site/scripts/sync.mjs from catalog.yaml. Do not edit.\nexport default ${JSON.stringify(redirects, null, 2)};\n`,
);

const title = data.title || 'Catalog';
const description = data.description || '';
const canonicalBase = data.base_iri || 'https://w3id.org/lws/';
const tableRows = implementations
  .map((implementation) => {
    const record = recordByTopic.get(implementation.id);
    const cells = [
      record ? link(implementation.title, `/${slugOf(record)}`) : cell(implementation.title),
      implementation.repository ? link(implementation.repository, implementation.repository) : '—',
      languagesOf(implementation.language, byId, recordByTopic),
      cell(implementation.license || '—'),
      applicability(implementation.client),
      applicability(implementation.server),
    ];
    return `| ${cells.join(' | ')} |`;
  })
  .join('\n');

const languageRows = languages
  .map((language) => {
    const record = recordByTopic.get(language.id);
    const name = record
      ? link(language.title, `/${slugOf(record)}`)
      : cell(language.title);
    return `| ${name} | ${cell(language.description || '—')} |`;
  })
  .join('\n');

const specificationRows = specifications
  .map((specification) => {
    const record = recordByTopic.get(specification.id);
    const name = record
      ? link(specification.title, `/${slugOf(record)}`)
      : cell(specification.title);
    return `| ${name} | ${cell(specification.description || '—')} |`;
  })
  .join('\n');

const indexPage = `---
title: ${yamlString(title)}
description: ${yamlString(description)}
${canonicalHead(canonicalBase.endsWith('/') ? canonicalBase : `${canonicalBase}/`)}
template: splash
hero:
  tagline: ${yamlString(description)}
---

${description}

## Implementations

| Name | Repository | Language | License | Client | Server |
| --- | --- | --- | --- | --- | --- |
${tableRows}

● Applicable · ◐ Partially Applicable · ○ Not Applicable

## Programming Languages

| Language | Description |
| --- | --- |
${languageRows}

## Specifications

| Specification | Description |
| --- | --- |
${specificationRows}

Machine-readable representations: ${link('JSON-LD', '/rdf/graph.jsonld')} · ${link('Turtle', '/rdf/graph.ttl')}. Both are also available through content negotiation on this page (\`Accept: application/ld+json\` or \`Accept: text/turtle\`).
`;
writeFileSync(join(DOCS, 'index.md'), indexPage);

console.log(`sync: ${implementations.length} implementations, ${specifications.length} specifications, ${languages.length} languages, ${records.length} records, ${persons.length} persons → RDF + HTML pages`);
