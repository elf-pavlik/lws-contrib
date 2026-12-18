// Build the RDF representations and Starlight pages from catalog.yaml.
//
// catalog.yaml is parsed to JSON-LD using catalog.context.jsonld. The Starlight
// page at / lists implementations; every catalog record, implementation and
// person also gets a page at /<uuid>.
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

const cell = (value) => String(value ?? '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const link = (label, href) => `[${cell(label)}](${href})`;
const yamlString = (value) => JSON.stringify(String(value).replace(/\s+/g, ' ').trim());
const slugOf = (node) => node.id.split('/').pop();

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

function languages(implementation) {
  const list = asList(implementation.language);
  return list.length ? list.map(cell).join(', ') : '—';
}

function contacts(value, byId) {
  const list = asList(value).map((agent) =>
    typeof agent === 'string' ? (byId.get(agent) ?? { id: agent }) : agent,
  );
  if (!list.length) return '—';
  return list
    .map((person) => {
      if (typeof person === 'string') return cell(person);
      const label = person.name || person.id || 'person';
      const href = person.id ? `/${slugOf(person)}` : null;
      return href ? link(label, href) : cell(label);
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
const allNodes = [...records, ...implementations, ...persons, ...specifications];
const byId = new Map(allNodes.map((node) => [node.id, node]));

const topicOf = (record) =>
  typeof record.primaryTopic === 'string' ? byId.get(record.primaryTopic) : record.primaryTopic;
const recordByTopic = new Map(
  records.map((record) => [typeof record.primaryTopic === 'string' ? record.primaryTopic : record.primaryTopic?.id, record]),
);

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
    add(typeof topic.publisher === 'string' ? byId.get(topic.publisher) : topic.publisher);
  }
  return { '@context': context, '@graph': nodes };
}

function recordPage(record, topic, byId) {
  const slug = slugOf(record);
  const rows = [
    ['Implementation', topic ? link(topic.title, `/${slugOf(topic)}`) : '—'],
    ['Repository', topic?.repository ? link(topic.repository, topic.repository) : '—'],
  ];
  if (topic?.description || record.description) {
    rows.push(['Description', cell(record.description || topic.description)]);
  }
  rows.push(
    ['Language', languages(topic ?? {})],
    ['Contact', contacts(topic?.contact, byId)],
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

function implementationPage(implementation, record, byId) {
  const slug = slugOf(implementation);
  const rows = [];
  if (implementation.description) rows.push(['Description', cell(implementation.description)]);
  rows.push(
    ['Repository', implementation.repository ? link(implementation.repository, implementation.repository) : '—'],
    ['Language', languages(implementation)],
    ['Contact', contacts(implementation.contact, byId)],
    ['License', cell(implementation.license || '—')],
    ['Client', applicability(implementation.client, true)],
    ['Server', applicability(implementation.server, true)],
  );
  if (record) rows.push(['Catalog record', link(record.title, `/${slugOf(record)}`)]);
  return `---
title: ${yamlString(implementation.title)}
${canonicalHead(implementation.id)}
---

${fieldTable(rows)}

${rdfLinks(slug)}
`;
}

function personPage(person) {
  const slug = slugOf(person);
  const profiles = asList(person.profiles)
    .map((profile) => {
      const url = typeof profile === 'string' ? profile : profile?.id;
      const title = (typeof profile === 'object' && profile.title) || url;
      return url ? link(title, url) : cell(title);
    })
    .join(', ');
  const rows = [['Name', cell(person.name || '—')], ['Profiles', profiles || '—']];
  return `---
title: ${yamlString(person.name)}
${canonicalHead(person.id)}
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
  writeFileSync(join(DOCS, `${slugOf(record)}.md`), recordPage(record, topicOf(record), byId));
}

for (const implementation of implementations) {
  const nodes = [implementation];
  const seen = new Set([implementation.id]);
  for (const contact of asList(implementation.contact)) {
    const person = typeof contact === 'string' ? byId.get(contact) : contact;
    if (person && !seen.has(person.id)) {
      seen.add(person.id);
      nodes.push(person);
    }
  }
  await writeRdf(implementation, nodes);
  writeFileSync(
    join(DOCS, `${slugOf(implementation)}.md`),
    implementationPage(implementation, recordByTopic.get(implementation.id), byId),
  );
}

for (const person of persons) {
  await writeRdf(person, [person]);
  writeFileSync(join(DOCS, `${slugOf(person)}.md`), personPage(person));
}

const title = data.title || 'Catalog';
const description = data.description || '';
const canonicalBase = data.base_iri || 'https://w3id.org/lws/';
const tableRows = implementations
  .map((implementation) => {
    const cells = [
      link(implementation.title, `/${slugOf(implementation)}`),
      implementation.repository ? link(implementation.repository, implementation.repository) : '—',
      languages(implementation),
      cell(implementation.license || '—'),
      applicability(implementation.client),
      applicability(implementation.server),
    ];
    return `| ${cells.join(' | ')} |`;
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

| Name | Repository | Language | License | Client | Server |
| --- | --- | --- | --- | --- | --- |
${tableRows}

● Applicable · ◐ Partially Applicable · ○ Not Applicable

Machine-readable representations: ${link('JSON-LD', '/rdf/graph.jsonld')} · ${link('Turtle', '/rdf/graph.ttl')}. Both are also available through content negotiation on this page (\`Accept: application/ld+json\` or \`Accept: text/turtle\`).
`;
writeFileSync(join(DOCS, 'index.md'), indexPage);

console.log(`sync: ${implementations.length} implementations, ${records.length} records, ${persons.length} persons → RDF + HTML pages`);
