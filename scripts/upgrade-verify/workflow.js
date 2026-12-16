// Knowledge workflow driver of the upgrade and release-readiness verification (card v0.2-12).
//
// Dependency-free Node (fetch only). It talks to a running Noetelia over HTTP as the owner, exactly
// as the browser does, and is run INSIDE the `app` container by scripts/upgrade-verify.sh
// (`docker compose exec -T app node - <command>` with this file on stdin), so the host needs no Node.
//
//   run     exercises the integrated knowledge workflows, prints the state that must survive a
//           backup/restore (identifiers, content digests, served media digests) as JSON on stdout
//   write   a minimal write on a restored instance: a folder and an article (checks that it is writable)
//   verify  re-reads that state (env STATE, the JSON printed by `run`) from another instance and checks
//           that every piece of content and every media byte is retained
//
// Environment: BASE (default http://127.0.0.1:3000), ORIGIN (the configured PUBLIC_ORIGIN),
// OWNER_PASSWORD. Progress goes to stderr; the exit status is 1 when any check failed. Only
// synthetic content is used.
import { createHash, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3000';
const ORIGIN = process.env.ORIGIN ?? 'http://localhost:3000';
const PASSWORD = process.env.OWNER_PASSWORD ?? '';
const command = process.argv.at(-1);

const checks = [];
const findings = [];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const log = (text) => process.stderr.write(`${text}\n`);

function check(name, ok, detail) {
  checks.push({
    name,
    ok: Boolean(ok),
    ...(ok ? {} : { detail: String(detail ?? '').slice(0, 600) }),
  });
  log(
    `${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` -- ${String(detail).slice(0, 300)}`}`,
  );
  return Boolean(ok);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------- HTTP

let cookie = '';
let csrf = '';

async function call(method, path, { body, headers = {}, raw } = {}) {
  const h = { origin: ORIGIN, ...headers };
  if (cookie !== '') h.cookie = cookie;
  if (csrf !== '' && method !== 'GET' && method !== 'HEAD') h['x-csrf-token'] = csrf;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) {
    payload = JSON.stringify(body);
    h['content-type'] ??= 'application/json';
  }
  const response = await fetch(BASE + path, {
    method,
    headers: h,
    body: payload,
    redirect: 'manual',
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  let json;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    json = undefined;
  }
  return {
    status: response.status,
    headers: response.headers,
    bytes,
    json,
    text: bytes.toString('utf8'),
  };
}
const get = (path, headers) => call('GET', path, { headers });
const post = (path, body, headers) => call('POST', path, { body, headers });
const patch = (path, body, ifMatch) =>
  call('PATCH', path, {
    body,
    headers: { 'content-type': 'application/merge-patch+json', 'if-match': `"${ifMatch}"` },
  });

function must(response, status, what) {
  if (response.status !== status) {
    throw new Error(
      `${what}: expected ${status}, got ${response.status} ${response.text.slice(0, 500)}`,
    );
  }
  return response.json;
}

async function login() {
  const response = await call('POST', '/api/v1/auth/login', {
    body: { username: 'owner', password: PASSWORD },
  });
  const body = must(response, 200, 'login');
  cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  csrf = body.csrf_token;
}

// ---------------------------------------------------------------- fixtures

function uuidv7() {
  const b = randomBytes(16);
  const t = BigInt(Date.now());
  for (let i = 0; i < 6; i += 1) b[i] = Number((t >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** A small valid RGB PNG whose pixels depend on `seed`, so each upload is a different file. */
function png(width, height, seed) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    rows.push(Buffer.from([0]));
    const row = Buffer.alloc(width * 3);
    for (let x = 0; x < width; x += 1) {
      row[x * 3] = (x * 7 + seed) % 256;
      row[x * 3 + 1] = (y * 5 + seed * 3) % 256;
      row[x * 3 + 2] = 128;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function upload(seed) {
  const response = await call('POST', '/api/v1/media', {
    raw: png(96, 64, seed),
    headers: {
      'content-type': 'image/png',
      'idempotency-key': `verify-${seed}-${randomBytes(6).toString('hex')}`,
    },
  });
  return must(response, 201, 'media.upload');
}

/** The served bytes of every rendition of a media item: digests only. */
async function servedDigests(media) {
  const digests = {};
  for (const rendition of media.renditions) {
    const query = rendition.rendition === 'original' ? '' : `?rendition=${rendition.rendition}`;
    const response = await get(`/api/v1/media/${media.id}${query}`);
    digests[rendition.rendition] =
      response.status === 200 ? sha256(response.bytes) : `HTTP ${response.status}`;
  }
  return digests;
}

const claimId = uuidv7();
const citeId = uuidv7();

function enDocument(sourceId, mediaId, claim, cite) {
  return [
    'Plants turn light into stored chemical energy.',
    '',
    '# Photosynthesis',
    '',
    `:claim[Photosynthesis converts light energy into chemical energy. :cite{id=${cite} kind=paraphrase src="noetelia:source/${sourceId}"}]{id=${claim}}`,
    '',
    `::image{media=${mediaId} alt="A synthetic leaf diagram"}`,
    '',
    '## Light reactions',
    '',
    `The light reactions happen in the thylakoid membranes; see [the source](noetelia:source/${sourceId}).`,
    '',
    '## Calvin cycle',
    '',
    'The Calvin cycle fixes carbon dioxide into sugars.',
    '',
  ].join('\n');
}

const deDocument = [
  'Pflanzen wandeln Sonnenlicht in Zucker um.',
  '',
  '# Die Photosynthese',
  '',
  'Die Chloroplasten der Blätter enthalten das Chlorophyll. Häuser aus Holz speichern Kohlenstoff.',
  '',
].join('\n');

// ---------------------------------------------------------------- workflows

const items = (response) => response.json?.items ?? [];

async function searchIds(query, extra = '') {
  const response = await get(`/api/v1/search?q=${encodeURIComponent(query)}${extra}`);
  if (response.status !== 200) return { status: response.status, ids: [], hits: [] };
  const hits = items(response);
  // a section or claim hit names its article: the ids hold both, so an article is found by any of its parts
  return {
    status: 200,
    ids: hits.flatMap((hit) => [hit.id, hit.article?.id].filter(Boolean)),
    hits,
  };
}

async function runWorkflows() {
  const state = {};

  // 1. Organisation and provenance inputs: folders, a tag with an alias, a source, media.
  const parent = must(await post('/api/v1/folders', { name: 'Biology' }), 201, 'folder.create');
  const child = must(
    await post('/api/v1/folders', { name: 'Botany', parent_id: parent.id }),
    201,
    'folder.create child',
  );
  check(
    'folder tree: child path names its ancestors',
    same(
      child.path.map((p) => p.name),
      ['Biology', 'Botany'],
    ),
  );
  const tag = must(
    await post('/api/v1/tags', { name: 'Plants', aliases: ['Pflanzen'] }),
    201,
    'tag.create',
  );
  const source = must(
    await post('/api/v1/sources', {
      type: 'book',
      csl: {
        id: 'raven-2013',
        type: 'book',
        title: 'Biology of Plants',
        author: [{ family: 'Raven', given: 'Peter' }],
        issued: { 'date-parts': [[2013]] },
        language: 'en',
      },
      tag_ids: [tag.id],
    }),
    201,
    'source.create',
  );
  const media = await upload(1);
  check(
    'media upload: a raster image is stored with an original rendition',
    media.kind === 'raster' && media.renditions.some((r) => r.rendition === 'original'),
    JSON.stringify(media),
  );
  const mediaDigests = await servedDigests(media);
  check(
    'media read: every rendition is served',
    Object.values(mediaDigests).every((d) => /^[0-9a-f]{64}$/.test(d)),
    JSON.stringify(mediaDigests),
  );

  // 2. An English article from a whole document: claim, citation, image, internal link, tag, folder.
  const documentSource = enDocument(source.id, media.id, claimId, citeId);
  const created = await post('/api/v1/articles', {
    title: 'Photosynthesis',
    description: 'How plants turn light into sugar.',
    language: 'en',
    home_folder_id: child.id,
    tag_ids: [tag.id],
    document: { source: documentSource },
  });
  const article = must(created, 201, 'article.create');
  check(
    'article.create: three sections from three headings',
    article.sections.length === 3,
    JSON.stringify(article.sections?.map((s) => s.title)),
  );
  const articleGet = must(await get(`/api/v1/articles/${article.id}`), 200, 'article.get');
  check(
    'article.get: cited source and media descriptor are included',
    articleGet.included?.sources?.some((s) => s.id === source.id) === true &&
      JSON.stringify(articleGet.included ?? {}).includes(media.id),
  );
  const claims = must(await get('/api/v1/claims'), 200, 'claim.list');
  const claim = claims.items.find((c) => c.id === claimId);
  check(
    'claim.list: the directive became a claim with its citation',
    claim !== undefined && JSON.stringify(claim).includes(citeId),
    JSON.stringify(claims).slice(0, 400),
  );
  const sourceGet = must(await get(`/api/v1/sources/${source.id}`), 200, 'source.get');
  check(
    'source.get: citation and claim counts follow the article',
    sourceGet.citation_count >= 1 && sourceGet.claim_count >= 1,
    JSON.stringify(sourceGet),
  );
  const folderGet = must(await get(`/api/v1/folders/${child.id}`), 200, 'folder.get');
  check(
    'folder.get: the home folder counts the article',
    folderGet.article_count === 1,
    JSON.stringify(folderGet),
  );
  const document = must(
    await get(`/api/v1/articles/${article.id}?include=document`),
    200,
    'article.get include=document',
  );
  state.documentSha256 = sha256(document.document?.source ?? '');

  // 3. A German article, to exercise the second search language.
  const germanArticle = must(
    await post('/api/v1/articles', {
      title: 'Die Photosynthese',
      language: 'de',
      home_folder_id: parent.id,
      tag_ids: [tag.id],
      document: { source: deDocument },
    }),
    201,
    'article.create de',
  );

  // 4. Revisioned editing and per-change revert.
  const light = article.sections.find((s) => s.title === 'Light reactions');
  const lightBefore = must(await get(`/api/v1/sections/${light.id}`), 200, 'section.get');
  const originalBody = lightBefore.body.source;
  const edited = must(
    await patch(
      `/api/v1/sections/${light.id}`,
      {
        body_source: `${originalBody}\n\nChlorophyll absorbs mostly red and blue light.`,
        change_class: 'editorial',
      },
      lightBefore.revision,
    ),
    200,
    'section.update',
  );
  check('section.update: the section token changes', edited.revision !== lightBefore.revision);
  const refined = must(
    await patch(
      `/api/v1/sections/${light.id}`,
      {
        summary_source: 'Where light is absorbed.',
        change_class: 'refined',
        reason: 'Adds a summary for readers.',
      },
      edited.revision,
    ),
    200,
    'section.update refined',
  );
  const history = must(
    await get(`/api/v1/revisions?entity_type=section&entity_id=${light.id}`),
    200,
    'revision.list',
  );
  check(
    'revision.list: creation plus two edits are kept',
    history.items.length >= 3,
    `${history.items.length} revisions`,
  );
  const oldest = history.items.at(-1);
  must(
    await post(
      `/api/v1/revisions/${oldest.id}/revert`,
      { change_class: 'refined', reason: 'Checking the revert.' },
      { 'if-match': `"${refined.revision}"` },
    ),
    200,
    'revision.revert',
  );
  const lightAfter = must(
    await get(`/api/v1/sections/${light.id}`),
    200,
    'section.get after revert',
  );
  check(
    'revision.revert: the section body is the original again',
    lightAfter.body.source === originalBody,
    lightAfter.body.source,
  );
  const changes = must(await get('/api/v1/changes'), 200, 'change.list');
  check(
    'change.list: edits and the revert are listed',
    changes.items.length >= 3,
    `${changes.items.length} changes`,
  );
  state.revisionCount = must(
    await get(`/api/v1/revisions?entity_type=section&entity_id=${light.id}`),
    200,
    'revision.list 2',
  ).items.length;
  check(
    'revision.revert: history grew by one restoring revision, nothing rewritten',
    state.revisionCount === history.items.length + 1,
    `${state.revisionCount} vs ${history.items.length}`,
  );

  // 5. Relationships between knowledge objects.
  const secondArticle = must(
    await post('/api/v1/articles', {
      title: 'Chloroplast structure',
      language: 'en',
      home_folder_id: child.id,
      document: {
        source: 'Where photosynthesis happens.\n\n# Thylakoids\n\nStacks of membranes.\n',
      },
    }),
    201,
    'article.create second',
  );
  const related = must(
    await post('/api/v1/relationships', {
      type: 'related',
      source: { entity_type: 'article', id: article.id },
      target: { entity_type: 'article', id: secondArticle.id },
    }),
    201,
    'relationship.create',
  );
  const relationships = must(
    await get(`/api/v1/relationships?entity_id=${article.id}`),
    200,
    'relationship.list',
  );
  check(
    'relationship.list: the edge is listed with its ends',
    relationships.items.some((r) => r.id === related.id),
    JSON.stringify(relationships).slice(0, 300),
  );

  // 6. Search, German and English, with a tag filter and an exclusion.
  const english = await searchIds('photosynthesis');
  check(
    'search: an English query finds the article',
    english.ids.includes(article.id),
    JSON.stringify(english.ids),
  );
  const stemmed = await searchIds('Haus');
  check(
    'search: German stemming finds "Häuser" for "Haus"',
    stemmed.ids.includes(germanArticle.id) ||
      stemmed.hits.some((h) => h.article?.id === germanArticle.id),
    JSON.stringify(stemmed.ids),
  );
  const tagged = await searchIds('photosynthesis', `&tag_id=${tag.id}`);
  check('search: the tag filter keeps tagged articles', tagged.ids.includes(article.id));
  // The exclusion is only proven if the same query without it DOES return the section (positive control).
  // The "Light reactions" section holds "thylakoid" in its body and "light" in its title.
  const isLightSection = (h) => h.entity_type === 'section' && h.id === light.id;
  const withoutExclusion = await searchIds('light');
  check(
    'search: the control query "light" returns the section "Light reactions" (200)',
    withoutExclusion.status === 200 && withoutExclusion.hits.some(isLightSection),
    `status ${withoutExclusion.status}: ${JSON.stringify(withoutExclusion.hits.map((h) => [h.entity_type, h.matched_field])).slice(0, 400)}`,
  );
  const excluded = await searchIds('light -thylakoid');
  check(
    'search: "light -thylakoid" answers 200 and no longer returns that section',
    excluded.status === 200 && !excluded.hits.some(isLightSection),
    `status ${excluded.status}: ${JSON.stringify(excluded.hits.map((h) => [h.entity_type, h.matched_field])).slice(0, 300)}`,
  );

  // 7. Trash and restore: gone from search and lists, back after the restore with its relationship.
  check(
    'search: the article is found by its section before it is trashed',
    (await searchIds('Thylakoids')).ids.includes(secondArticle.id),
  );
  const trashedDry = await call('DELETE', `/api/v1/articles/${secondArticle.id}?dry_run=true`, {
    headers: { 'if-match': `"${secondArticle.revision}"` },
  });
  const token = trashedDry.json?.confirmation_token;
  const deleted = await call('DELETE', `/api/v1/articles/${secondArticle.id}`, {
    headers: {
      'if-match': `"${secondArticle.revision}"`,
      'x-delete-reason': 'verification%20trash',
      ...(token ? { 'x-confirmation-token': token } : {}),
    },
  });
  const trashItem = must(deleted, 200, 'article.delete');
  const trashedSearch = await searchIds('Thylakoids');
  check(
    'search: a trashed article is no longer found (status 200)',
    trashedSearch.status === 200 && !trashedSearch.ids.includes(secondArticle.id),
    `status ${trashedSearch.status}`,
  );
  const restored = must(
    await post(`/api/v1/trash/${secondArticle.id}/restore`, undefined, {
      'if-match': `"${trashItem.revision}"`,
    }),
    200,
    'trash.restore',
  );
  check(
    'trash.restore: the relationship comes back with the article',
    (restored.relationships_restored ?? 0) >= 1,
    JSON.stringify(restored).slice(0, 300),
  );
  check(
    'search: the restored article is found again',
    (await searchIds('Thylakoids')).ids.includes(secondArticle.id),
  );

  // 8. A third article stays in the trash across the backup; a fourth is purged with its own media.
  const parked = must(
    await post('/api/v1/articles', {
      title: 'Parked draft',
      language: 'en',
      home_folder_id: parent.id,
      document: { source: 'Parked.\n\n# Parked section\n\nKept in the trash.\n' },
    }),
    201,
    'article.create parked',
  );
  const parkedTrash = must(
    await call('DELETE', `/api/v1/articles/${parked.id}`, {
      headers: { 'if-match': `"${parked.revision}"`, 'x-delete-reason': 'parked%20for%20recovery' },
    }),
    200,
    'article.delete parked',
  );
  const doomedMedia = await upload(2);
  const doomed = must(
    await post('/api/v1/articles', {
      title: 'Doomed draft',
      language: 'en',
      home_folder_id: parent.id,
      document: {
        source: `Doomed.\n\n# Doomed section\n\n::image{media=${doomedMedia.id} alt="Doomed"}\n`,
      },
    }),
    201,
    'article.create doomed',
  );
  const doomedTrash = must(
    await call('DELETE', `/api/v1/articles/${doomed.id}`, {
      headers: { 'if-match': `"${doomed.revision}"` },
    }),
    200,
    'article.delete doomed',
  );
  const purgeDry = must(
    await call('DELETE', `/api/v1/trash/${doomed.id}?dry_run=true`, {
      headers: { 'if-match': `"${doomedTrash.revision}"` },
    }),
    200,
    'trash.purge dry run',
  );
  check(
    'trash.purge dry run: discloses the media withdrawal and the earliest unlink time',
    purgeDry.counts?.media_withdrawn === 1 && typeof purgeDry.earliest_unlink_at === 'string',
    JSON.stringify(purgeDry).slice(0, 400),
  );
  const purged = must(
    await call('DELETE', `/api/v1/trash/${doomed.id}`, {
      headers: { 'if-match': `"${doomedTrash.revision}"` },
    }),
    200,
    'trash.purge',
  );
  check(
    'trash.purge: the article is gone and its media is withdrawn',
    (await get(`/api/v1/articles/${doomed.id}`)).status === 404 &&
      (await get(`/api/v1/media/${doomedMedia.id}`)).status === 404,
    JSON.stringify(purged).slice(0, 300),
  );

  // 9. The built web UI and the instance metadata.
  const page = await get('/library');
  // a source checkout without a web build (EXPECT_WEB=0) serves the API only; the image always has it
  if (process.env.EXPECT_WEB !== '0') {
    check(
      'web UI: the document is served with a nonce-bearing policy',
      page.status === 200 &&
        /style-src 'self' 'nonce-/.test(page.headers.get('content-security-policy') ?? ''),
      `${page.status}`,
    );
  }
  // Known gap, reported and not failed: `meta.get` is in the contract (D-057) but has no route yet.
  const meta = await get('/api/meta');
  if (meta.status !== 200)
    findings.push(
      `GET /api/meta (operation meta.get, D-057) answers ${meta.status}: specified, not implemented`,
    );

  Object.assign(state, {
    folderIds: [parent.id, child.id],
    tagId: tag.id,
    sourceId: source.id,
    sourceRevision: sourceGet.revision,
    media: { id: media.id, digests: mediaDigests },
    articleId: article.id,
    articleSections: article.sections.map((s) => ({ id: s.id, title: s.title })),
    lightSectionId: light.id,
    lightBodySha256: sha256(originalBody),
    claimId,
    citeId,
    germanArticleId: germanArticle.id,
    secondArticleId: secondArticle.id,
    relationshipId: related.id,
    parkedArticleId: parked.id,
    parkedTrashRevision: parkedTrash.revision,
    purgedArticleId: doomed.id,
    purgedMediaId: doomedMedia.id,
  });
  return state;
}

// ---------------------------------------------------------------- verification of retained content

async function verifyState(state) {
  const article = (await get(`/api/v1/articles/${state.articleId}`)).json;
  check(
    'retained: the article and its three sections',
    article?.id === state.articleId &&
      same(
        article.sections?.map((s) => s.id),
        state.articleSections.map((s) => s.id),
      ),
    JSON.stringify(article).slice(0, 300),
  );
  const document = (await get(`/api/v1/articles/${state.articleId}?include=document`)).json;
  check(
    'retained: the whole-article document is byte-identical',
    sha256(document?.document?.source ?? '') === state.documentSha256,
  );
  const light = (await get(`/api/v1/sections/${state.lightSectionId}`)).json;
  check(
    'retained: an edited and reverted section keeps its body',
    sha256(light?.body?.source ?? '') === state.lightBodySha256,
  );
  const history = (
    await get(`/api/v1/revisions?entity_type=section&entity_id=${state.lightSectionId}`)
  ).json;
  check(
    'retained: the section history is complete',
    history?.items?.length === state.revisionCount,
    `${history?.items?.length} vs ${state.revisionCount}`,
  );
  const claims = (await get('/api/v1/claims')).json;
  const claim = claims?.items?.find((c) => c.id === state.claimId);
  check(
    'retained: the claim and its citation',
    claim !== undefined && JSON.stringify(claim).includes(state.citeId),
  );
  const source = (await get(`/api/v1/sources/${state.sourceId}`)).json;
  check(
    'retained: the source with its citation counts',
    source?.id === state.sourceId && source.citation_count >= 1 && source.claim_count >= 1,
  );
  const tags = (await get('/api/v1/tags')).json;
  check(
    'retained: the tag and its alias',
    tags?.items?.some((t) => t.id === state.tagId && t.aliases?.includes('Pflanzen')) === true,
  );
  const folder = (await get(`/api/v1/folders/${state.folderIds[1]}`)).json;
  check(
    'retained: the folder tree',
    same(
      folder?.path?.map((p) => p.id),
      state.folderIds,
    ),
  );
  const relationship = await get(`/api/v1/relationships/${state.relationshipId}`);
  check('retained: the relationship', relationship.status === 200);
  check(
    'retained: the German article',
    (await get(`/api/v1/articles/${state.germanArticleId}`)).status === 200,
  );

  const digests = {};
  for (const rendition of Object.keys(state.media.digests)) {
    const query = rendition === 'original' ? '' : `?rendition=${rendition}`;
    const response = await get(`/api/v1/media/${state.media.id}${query}`);
    digests[rendition] =
      response.status === 200 ? sha256(response.bytes) : `HTTP ${response.status}`;
  }
  check(
    'retained: every media rendition is served with identical bytes',
    same(digests, state.media.digests),
    JSON.stringify(digests),
  );

  const trash = (await get('/api/v1/trash')).json;
  const parked = trash?.items?.find(
    (item) => item.entity_id === state.parkedArticleId || item.id === state.parkedArticleId,
  );
  check(
    'retained: the trashed article is still in the trash and restorable',
    parked !== undefined && parked.restorable !== false,
    JSON.stringify(trash).slice(0, 300),
  );
  check(
    'retained: the purged article stays purged',
    (await get(`/api/v1/articles/${state.purgedArticleId}`)).status === 404,
  );
  check(
    'retained: the purged article’s media stays withdrawn',
    (await get(`/api/v1/media/${state.purgedMediaId}`)).status === 404,
  );

  const english = await searchIds('photosynthesis');
  check(
    'retained: search finds the article (index survived)',
    english.ids.includes(state.articleId),
  );
  const german = await searchIds('Haus');
  check(
    'retained: German search still stems',
    german.ids.includes(state.germanArticleId) ||
      german.hits.some((h) => h.article?.id === state.germanArticleId),
  );
  const trashedSearch = await searchIds('Parked section');
  check(
    'retained: a trashed article stays out of search (status 200)',
    trashedSearch.status === 200 && !trashedSearch.ids.includes(state.parkedArticleId),
    `status ${trashedSearch.status}`,
  );
  const restored = await post(`/api/v1/trash/${state.parkedArticleId}/restore`, undefined, {
    'if-match': `"${state.parkedTrashRevision}"`,
  });
  check(
    'retained: the trash entry still restores',
    restored.status === 200,
    restored.text.slice(0, 300),
  );
  const parkedFound = await searchIds('Parked section');
  check(
    'retained: the restored article is found by search',
    parkedFound.status === 200 && parkedFound.ids.includes(state.parkedArticleId),
    `status ${parkedFound.status}: ${JSON.stringify(parkedFound.ids)}`,
  );
  check(
    'retained: the restored article is readable',
    (await get(`/api/v1/articles/${state.parkedArticleId}`)).status === 200,
  );
}

// ---------------------------------------------------------------- main

try {
  if (PASSWORD === '') throw new Error('OWNER_PASSWORD is not set');
  await login();
  if (command === 'run') {
    const state = await runWorkflows();
    process.stdout.write(`${JSON.stringify({ state, checks, findings })}\n`);
  } else if (command === 'write') {
    const suffix = randomBytes(4).toString('hex');
    const folder = must(
      await post('/api/v1/folders', { name: `After recovery ${suffix}` }),
      201,
      'folder.create',
    );
    const article = must(
      await post('/api/v1/articles', {
        title: `After recovery ${suffix}`,
        language: 'en',
        home_folder_id: folder.id,
        document: { source: 'Written after the restore.\n\n# Section\n\nText.\n' },
      }),
      201,
      'article.create',
    );
    check(
      'write: a folder and an article are created on the recovered instance',
      article.sections.length === 1,
    );
    process.stdout.write(`${JSON.stringify({ checks, findings })}\n`);
  } else if (command === 'verify') {
    await verifyState(JSON.parse(process.env.STATE ?? '{}'));
    process.stdout.write(`${JSON.stringify({ checks, findings })}\n`);
  } else {
    throw new Error('usage: workflow.js run|verify|write');
  }
} catch (error) {
  check('driver completed', false, error instanceof Error ? error.message : String(error));
  process.stdout.write(`${JSON.stringify({ checks, findings })}\n`);
}
process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
