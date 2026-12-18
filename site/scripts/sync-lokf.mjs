// Build the Starlight pages and RDF representations from the LOKF bundle.
//
// `knowledge/` is the source of truth. This script:
//   1. validates the bundle with the LOKF toolkit,
//   2. exports the graph (JSON-LD, graph data) with `lokf export`,
//   3. converts the bundle and each concept to Turtle with `lokf convert`,
//   4. writes Starlight docs pages from the exported concepts.
//
// Run before `astro dev` / `astro build` (see package.json).
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = resolve(HERE, '..');
const REPO = resolve(SITE, '..');
const KNOWLEDGE = resolve(REPO, 'knowledge');
const SCHEMA = resolve(REPO, 'schema/lws-contrib.yaml');
const DOCS = resolve(SITE, 'src/content/docs');
const PUBLIC_RDF = resolve(SITE, 'public/rdf');

// Order of the Software table in w3c/lws-protocol Implementations.md.
const ORDER = [
  '249aff02-ff13-4520-82c9-873e3de60631', // lws-server
  '95106b43-6edf-4b0d-9cb1-a777d657f6d8', // lws-authn
  'ecd728b2-d670-41b1-babc-6e79bae2e332', // Halcyon
  '4984a743-d08a-4abf-8cf2-e64a0c90ad7f', // sparq
  '18a836d1-b667-4306-bf59-3f198e31d853', // Community Solid Server
  'd0b401ad-5538-4c6b-a07c-91f5879acaa4', // sai-js
  'a94aa444-5388-47a5-9332-042ad61e8cb8', // lws-client
  'be0aa2cf-41a8-4241-9e9d-0a24892ebcc9', // Hypersona
];

const CANONICAL_BASE = 'https://w3id.org/lws';

const APPLICABILITY = {
  applicable: { symbol: '●', label: 'Applicable' },
  partial: { symbol: '◐', label: 'Partially Applicable' },
  not_applicable: { symbol: '○', label: 'Not Applicable' },
};

const local = process.env.LOKF_EXECUTABLE;
const toolkit = process.env.LOKF_TOOLKIT_SPEC || 'lokf[build]==0.12.0';

function lokf(args) {
  const base = local ? [local] : ['uvx', '--from', toolkit, 'lokf'];
  const [command, ...prefix] = base;
  const result = spawnSync(command, [...prefix, ...args], { stdio: 'inherit', cwd: REPO });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

function yamlString(value) {
  return JSON.stringify(String(value).replace(/\s+/g, ' ').trim());
}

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

function parseIndex(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split('\n')) {
    const field = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (field) meta[field[1]] = field[2].trim().replace(/^["']|["']$/g, '');
  }
  return { meta, body: text.slice(match[0].length) };
}

const asList = (value) => {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
};

// CatalogRecord entries carry the described resource under primaryTopic. Older
// plain-concept entries fall back to the record itself.
const topicOf = (record) => {
  const topic = asList(record.primaryTopic)[0];
  return topic && typeof topic === 'object' ? topic : record;
};

const cell = (value) => String(value ?? '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const link = (label, href) => `[${cell(label)}](${href})`;

function agents(value) {
  const list = asList(value);
  if (!list.length) return '—';
  return list
    .map((agent) => {
      if (typeof agent === 'string') return /^https?:\/\//.test(agent) ? link(agent, agent) : cell(agent);
      const label = agent.name || agent.id || 'agent';
      const profiles = asList(agent.profiles);
      const profileUrl = (profile) =>
        typeof profile === 'string' ? profile : profile?.id;
      const primaryUrl = profileUrl(profiles[0]) || agent.id;
      const parts = [primaryUrl ? link(label, primaryUrl) : cell(label)];
      for (const [index, profile] of profiles.slice(1).entries()) {
        const url = profileUrl(profile);
        if (!url) continue;
        const profileTitle = (typeof profile === 'object' && profile.title) || `Profile ${index + 2}`;
        parts.push(link(profileTitle, url));
      }
      return parts.join(', ');
    })
    .join(', ');
}

function contacts(record) {
  return agents(topicOf(record).contact);
}

function applicability(value, long = false) {
  const entry = APPLICABILITY[value];
  if (!entry) return cell(value || '—');
  return long ? `${entry.symbol} ${entry.label}` : entry.symbol;
}

function languages(record) {
  const list = asList(topicOf(record).language);
  return list.length ? list.map(cell).join(', ') : '—';
}

function sources(record) {
  const list = asList(record.source);
  if (!list.length) return '—';
  return list
    .map((url) => (typeof url === 'string' && /^https?:\/\//.test(url) ? link(url, url) : cell(url)))
    .join(', ');
}

function conceptPage(record, conceptId, index) {
  const topic = topicOf(record);
  const rows = [];
  if (record.description) rows.push(['Description', cell(record.description)]);
  rows.push(
    ['Repository', topic.repository
      ? link(topic.repository, topic.repository)
      : topic.id ? link(topic.id, topic.id) : '—'],
    ['Language', languages(record)],
    ['Contact', contacts(record)],
    ['License', cell(topic.license || '—')],
    ['Client', applicability(topic.client, true)],
    ['Server', applicability(topic.server, true)],
  );
  if (topic.publisher) rows.push(['Publisher', agents(topic.publisher)]);
  if (record.listingDate) rows.push(['Listed', cell(record.listingDate)]);
  rows.push(['Source', sources(record)]);
  const body = String(record.body || '').trim();
  return `---
title: ${yamlString(record.title)}
sidebar:
  order: ${index + 1}
${canonicalHead(`${CANONICAL_BASE}/${conceptId}`)}
---

| Field | Value |
| --- | --- |
${rows.map(([label, value]) => `| ${label} | ${value} |`).join('\n')}

RDF representations: ${link('JSON-LD', `/rdf/${conceptId}.jsonld`)} · ${link('Turtle', `/rdf/${conceptId}.ttl`)}

${body ? `${body}\n` : ''}`;
}

// 1. Validate the LOKF source bundle.
lokf(['validate', 'knowledge', '--schema', SCHEMA, '--check-refs', '--check-ids']);

const stage = mkdtempSync(join(tmpdir(), 'lws-lokf-'));
try {
  // 2. Export the bundle's static-site artifacts.
  lokf(['export', 'knowledge', '--schema', SCHEMA, '--out-dir', stage]);
  const graph = JSON.parse(readFileSync(join(stage, 'graph.json'), 'utf8'));
  const graphJsonLdPath = join(stage, 'concepts.jsonld');
  const graphJsonLd = JSON.parse(readFileSync(graphJsonLdPath, 'utf8'));
  const conceptIds = new Map(graph.nodes.map((node) => [node.data.id, node.data.concept_id]));

  // 3. Prepare generated destinations.
  rmSync(DOCS, { recursive: true, force: true });
  mkdirSync(DOCS, { recursive: true });
  rmSync(PUBLIC_RDF, { recursive: true, force: true });
  mkdirSync(PUBLIC_RDF, { recursive: true });

  // Whole-graph RDF.
  cpSync(graphJsonLdPath, join(PUBLIC_RDF, 'graph.jsonld'));
  lokf(['convert', 'knowledge', '--schema', SCHEMA, '--format', 'ttl', '--output', join(PUBLIC_RDF, 'graph.ttl')]);

  // 4. Per-concept RDF and Starlight pages.
  const order = new Map(ORDER.map((slug, index) => [slug, index]));
  const concepts = graphJsonLd['@graph']
    .map((implementation) => {
      const iri = implementation.id ?? implementation['@id'];
      const conceptId = conceptIds.get(iri);
      if (!conceptId) throw new Error(`No concept path found for ${iri}`);
      return { node: implementation, conceptId, slug: conceptId.split('/').pop() };
    })
    .sort((a, b) => {
      const aOrder = order.get(a.slug) ?? Number.MAX_SAFE_INTEGER;
      const bOrder = order.get(b.slug) ?? Number.MAX_SAFE_INTEGER;
      return aOrder - bOrder || String(a.node.title).localeCompare(String(b.node.title));
    });

  for (const [index, { node: implementation, conceptId }] of concepts.entries()) {
    const jsonLdOut = join(PUBLIC_RDF, `${conceptId}.jsonld`);
    mkdirSync(dirname(jsonLdOut), { recursive: true });
    writeFileSync(
      jsonLdOut,
      `${JSON.stringify({ '@context': graphJsonLd['@context'], '@graph': [implementation] }, null, 2)}\n`,
    );

    lokf([
      'convert',
      join('knowledge', `${conceptId}.md`),
      '--schema',
      SCHEMA,
      '--format',
      'ttl',
      '--output',
      join(PUBLIC_RDF, `${conceptId}.ttl`),
    ]);

    const pageOut = join(DOCS, `${conceptId}.md`);
    mkdirSync(dirname(pageOut), { recursive: true });
    writeFileSync(pageOut, conceptPage(implementation, conceptId, index));
  }

  // Home page: the Implementations.md list, driven by the bundle's index.md.
  const { meta, body } = parseIndex(readFileSync(join(KNOWLEDGE, 'index.md'), 'utf8'));
  const title = meta.title || 'LWS Implementations';
  const description = meta.description || '';
  const intro = body.replace(/^\s*#\s+.*\n+/, '').trim();
  const tableRows = concepts
    .map(({ node: implementation, conceptId }) => {
      const topic = topicOf(implementation);
      const name = link(implementation.title, `/${conceptId}`);
      const cells = [
        name,
        languages(implementation),
        contacts(implementation),
        cell(topic.license || '—'),
        applicability(topic.client),
        applicability(topic.server),
      ];
      return `| ${cells.join(' | ')} |`;
    })
    .join('\n');

  const indexPage = `---
title: ${yamlString(title)}
description: ${yamlString(description)}
${canonicalHead(`${CANONICAL_BASE}/`)}
template: splash
hero:
  tagline: ${yamlString(description)}
  actions:
    - text: Implementations.md
      link: https://github.com/w3c/lws-protocol/blob/main/Implementations.md
      icon: external
      variant: minimal
---

${intro}

| Name | Language | Contact | License | Client | Server |
| --- | --- | --- | --- | --- | --- |
${tableRows}

● Applicable · ◐ Partially Applicable · ○ Not Applicable

Machine-readable representations: ${link('JSON-LD', '/rdf/graph.jsonld')} · ${link('Turtle', '/rdf/graph.ttl')}. Both are also available through content negotiation on this page (\`Accept: application/ld+json\` or \`Accept: text/turtle\`).
`;
  writeFileSync(join(DOCS, 'index.md'), indexPage);

  if (!existsSync(join(PUBLIC_RDF, 'graph.ttl'))) throw new Error('Missing graph.ttl');
  console.log(`sync-lokf: ${concepts.length} concepts → ${concepts.length} Starlight pages + RDF`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
