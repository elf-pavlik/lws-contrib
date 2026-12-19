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
  sd: 'https://w3id.org/okn/o/sd#',
  wd: 'http://www.wikidata.org/entity/',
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
const slugOf = (node) => {
  const value = String(typeof node === 'string' ? node : node.id);
  const cleaned = value.replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (/^https?:\/\//.test(cleaned)) {
    const url = new URL(cleaned);
    const path = url.pathname.replace(/\/+$/, '');
    return path.split('/').pop() || url.hostname;
  }
  return cleaned.split('/').pop();
};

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

function externalIdField(topic) {
  const base = data.base_iri || 'https://w3id.org/lws/';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  if (!topic?.id || String(topic.id).startsWith(prefix)) return '';
  return `externalId: ${yamlString(topic.id)}\n`;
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

const GITHUB_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="display:inline-block;flex:none"><path d="M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57L9 21.07c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.08-.74.09-.73.09-.73 1.2.09 1.83 1.24 1.83 1.24 1.08 1.83 2.81 1.3 3.5 1 .1-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.63-5.48 5.92.42.36.81 1.1.81 2.22l-.01 3.29c0 .31.2.69.82.57A12 12 0 0 0 12 .3Z"/></svg>';

const ORCID_ICON =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="#A6CE39" aria-hidden="true" style="display:inline-block;flex:none"><path d="M12 0C5.372 0 0 5.372 0 12s5.372 12 12 12 12-5.372 12-12S18.628 0 12 0zM7.369 4.378c.525 0 .947.431.947.947s-.422.947-.947.947a.95.95 0 0 1-.947-.947c0-.525.422-.947.947-.947zm-.722 3.038h1.444v10.041H6.647V7.416zm3.562 0h3.9c3.712 0 5.344 2.653 5.344 5.025 0 2.578-2.016 5.025-5.325 5.025h-3.919V7.416zm1.444 1.303v7.444h2.297c3.272 0 4.022-2.484 4.022-3.722 0-2.016-1.284-3.722-4.097-3.722h-2.222z"/></svg>';

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function iconLink(url, label, icon) {
  return `<a href="${escapeHtml(url)}" style="display:inline-flex;align-items:center;gap:0.25em;white-space:nowrap;vertical-align:middle">${icon}<span>${escapeHtml(label)}</span></a>`;
}

function profileItems(person) {
  return asList(person.profiles).map((profile) => {
    const url = typeof profile === 'string' ? profile : profile?.id;
    const title = (typeof profile === 'object' && profile.title) || url;
    if (!url) return cell(title);
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return link(title, url);
    }
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'github.com') {
      const username = parsed.pathname.split('/').filter(Boolean)[0];
      const label = username ? `@${decodeURIComponent(username)}` : title;
      return iconLink(url, label, GITHUB_ICON);
    }
    if (host === 'orcid.org') {
      return iconLink(url, title, ORCID_ICON);
    }
    return link(title, url);
  });
}

function implementationItems(list, recordByTopic) {
  return (list ?? []).map((implementation) => {
    const record = recordByTopic.get(implementation.id);
    return record
      ? link(implementation.title, `/${slugOf(record)}`)
      : cell(implementation.title);
  });
}

function implementationLinks(list, recordByTopic) {
  const items = implementationItems(list, recordByTopic);
  return items.length ? items.join(', ') : '—';
}

function bulletList(items) {
  return items.length ? items.map((item) => `- ${item}`).join('\n') : '—';
}

function recordPage(record, topic, byId, recordByTopic) {
  const externalIdLine = externalIdField(topic);
  if (hasType(topic, 'ProgrammingLanguage')) {
    const rows = [
      ['Wikidata', link(slugOf(topic), topic.id)],
    ];
    if (topic.description || record.description) {
      rows.push(['Description', cell(record.description || topic.description)]);
    }
    return `---
title: ${yamlString(record.title)}
${externalIdLine}${canonicalHead(record.id)}
---

<em>Programming Language</em>

${fieldTable(rows)}

## Software

${bulletList(implementationItems(implementationsByLanguage.get(topic.id), recordByTopic))}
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
    return `---
title: ${yamlString(record.title)}
${externalIdLine}${canonicalHead(record.id)}
---

<em>Specification</em>

${fieldTable(rows)}
`;
  }
  if (hasType(topic, 'Person')) {
    const name = topic.name || record.title;
    return `---
title: ${yamlString(name)}
${externalIdLine}${canonicalHead(record.id)}
---

<em>Person</em>

## Profiles

${bulletList(profileItems(topic))}

## Software

${bulletList(implementationItems(implementationsByPerson.get(topic.id), recordByTopic))}
`;
  }
  const rows = [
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
  return `---
title: ${yamlString(record.title)}
${externalIdLine}${canonicalHead(record.id)}
---

<em>Software</em>

${fieldTable(rows)}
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

const canonicalBase = data.base_iri || 'https://w3id.org/lws/';
const canonicalPrefix = canonicalBase.endsWith('/') ? canonicalBase : `${canonicalBase}/`;

// Only topic IDs in the local w3id.org/lws namespace 303-redirect to their
// catalog record. External IDs (TR shortlinks, Wikidata IDs, independent
// person URLs) are not redirected by the Worker.
const redirects = {};
for (const record of records) {
  const topicId = typeof record.primaryTopic === 'string' ? record.primaryTopic : record.primaryTopic?.id;
  if (topicId && topicId !== record.id && topicId.startsWith(canonicalPrefix)) {
    redirects[slugOf(topicId)] = slugOf(record);
  }
}
writeFileSync(
  resolve(REPO, 'worker/redirects.js'),
  `// Generated by site/scripts/sync.mjs from catalog.yaml. Do not edit.\nexport default ${JSON.stringify(redirects, null, 2)};\n`,
);

const title = data.title || 'Catalog';
const subtitle = data.subtitle || '';
const description = data.description || '';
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

const personRows = persons
  .map((person) => {
    const record = recordByTopic.get(person.id);
    const name = record
      ? link(person.name, `/${slugOf(record)}`)
      : cell(person.name);
    const profiles = profileItems(person).join(' · ') || '—';
    return `| ${name} | ${profiles} |`;
  })
  .join('\n');

const indexPage = `---
title: ${yamlString(title)}
description: ${yamlString(description)}
${canonicalHead(canonicalBase.endsWith('/') ? canonicalBase : `${canonicalBase}/`)}
template: splash
hero:
  tagline: ${yamlString(subtitle)}
---

## Software

${description}

| Name | Repository | Language | License | Client | Server |
| --- | --- | --- | --- | --- | --- |
${tableRows}

● Applicable · ◐ Partially Applicable · ○ Not Applicable

## Specifications

| Specification | Description |
| --- | --- |
${specificationRows}

## Programming Languages

| Language | Description |
| --- | --- |
${languageRows}

## People

| Person | Profiles |
| --- | --- |
${personRows}

Machine-readable representations are available through content negotiation on this page (\`Accept: application/ld+json\` or \`Accept: text/turtle\`).
`;
writeFileSync(join(DOCS, 'index.md'), indexPage);

console.log(`sync: ${implementations.length} implementations, ${specifications.length} specifications, ${languages.length} languages, ${records.length} records, ${persons.length} persons → RDF + HTML pages`);
