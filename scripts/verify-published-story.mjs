/** Read-only post-deploy gate. Checks actual app URLs, not just Worker health. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const files = ['story', 'characters', 'world', 'scenes', 'memory'];
// Default native size for dynamic-continuous media. A story whose artwork was
// generated at other native sizes opts in explicitly with
// --native-size=WIDTHxHEIGHT[,WIDTHxHEIGHT...]: every media file must then be
// exactly one of the listed sizes. Every invocation without the flag keeps
// this single-size gallery check; a media-expanding portrait cover has its own
// explicit 848x1264 check below and never relaxes gallery-image dimensions.
const expectedDynamicMediaDimensions = { width: 1376, height: 768 };
const defaultNativeSizes = [expectedDynamicMediaDimensions];

function parseNativeSizes(arg) {
  const usage = `invalid ${arg}: expected --native-size=WIDTHxHEIGHT[,WIDTHxHEIGHT...]`;
  const value = /^--native-size=(.+)$/.exec(arg ?? '')?.[1];
  assert(value, usage);
  return value.split(',').map((part) => {
    const match = /^(\d+)x(\d+)$/.exec(part);
    assert(match, usage);
    const size = { width: Number(match[1]), height: Number(match[2]) };
    assert(size.width > 0 && size.height > 0, `invalid ${arg}: dimensions must be positive`);
    return size;
  });
}

const formatSizes = (sizes) => sizes.map(({ width, height }) => `${width}x${height}`).join(' or ');
// A full catalog verification makes more requests than the Worker’s 120/min
// per-IP limit. Pace every remote call below the limit so the verifier cannot
// rate-limit itself while checking all ten packages and their media.
const remoteRequestIntervalMs = 600;
let nextRemoteRequestAt = 0;

async function waitForRemoteRequestSlot() {
  const now = Date.now();
  const slot = Math.max(now, nextRemoteRequestAt);
  nextRemoteRequestAt = slot + remoteRequestIntervalMs;
  if (slot > now) await delay(slot - now);
}

function jpegDimensions(bytes, label) {
  assert(bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8, `${label}: not a JPEG`);
  let offset = 2;
  while (offset + 8 < bytes.length) {
    if (bytes[offset] !== 0xff) { offset++; continue; }
    const marker = bytes[offset + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + length + 2 > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      assert(width > 0 && height > 0, `${label}: invalid native dimensions`);
      return { width, height, aspectRatio: Number((width / height).toFixed(6)) };
    }
    offset += length + 2;
  }
  throw new Error(`${label}: JPEG dimensions not found`);
}
const manifest = readJson(join(ROOT, 'content/manifest.json'));

function entriesFor(ids = []) {
  const requested = ids.length ? ids : [manifest.stories.at(-1)?.id];
  return requested.map((id) => {
    const entry = manifest.stories.find((story) => story.id === id || story.storyDir === id);
    assert(entry, `story ${id} is missing from the local manifest`);
    return entry;
  });
}

function validateLocalEntry(entry, nativeSizes = defaultNativeSizes) {
  const dir = join(ROOT, 'content/stories', entry.storyDir);
  const expected = Object.fromEntries(files.map((file) => [file, readJson(join(dir, `${file}.json`))]));
  const media = expected.story.media;
  assert(media && Array.isArray(media.gallery), `${entry.id}: missing Media Library metadata`);
  const refs = media.gallery.map((item) => item.file);
  assert.equal(new Set(refs).size, refs.length, `${entry.id}: duplicate media references`);
  assert(refs.includes(media.cover), `${entry.id}: cover not registered in gallery`);
  if (entry.tags?.includes('dynamic-continuous')) {
    const mediaExpanding = entry.tags?.includes('media-expanding');
    // Existing launches keep one cover plus 7–49 gallery images. A package
    // explicitly tagged media-expanding may launch with only its cover; later
    // gallery additions still use every byte, uniqueness and native-size check.
    if (mediaExpanding) {
      assert(refs.length >= 1 && refs.length <= 50, `${entry.id}: media-expanding package expected 1–50 media items, got ${refs.length}`);
    } else {
      assert(refs.length >= 8 && refs.length <= 50, `${entry.id}: expected one cover plus 7–49 gallery images, got ${refs.length} items`);
    }
    assert.equal(media.gallery.filter((item) => item.kind === 'cover' && item.file === media.cover).length, 1, `${entry.id}: expected exactly one cover metadata item`);
    assert.equal(refs.filter((file) => file !== media.cover).length, refs.length - 1, `${entry.id}: expected exactly one cover in the gallery`);
  }
  const assets = refs.map((file) => {
    const localBytes = readFileSync(join(dir, file));
    const dimensions = jpegDimensions(localBytes, `${entry.id}/${file}`);
    if (entry.tags?.includes('dynamic-continuous')) {
      if (entry.tags?.includes('media-expanding') && file === media.cover) {
        // Cover-first packages use the app's established 2:3 portrait cover.
        // Additional gallery media never inherits this portrait exception.
        assert(dimensions.width === 848 && dimensions.height === 1264, `${entry.id}/${file}: media-expanding cover must be 848x1264, got ${dimensions.width}x${dimensions.height}`);
      } else {
        const native = nativeSizes.some(({ width, height }) => dimensions.width === width && dimensions.height === height);
        assert(native, `${entry.id}/${file}: expected native size ${formatSizes(nativeSizes)}, got ${dimensions.width}x${dimensions.height}`);
      }
    }
    return { file, localBytes, dimensions };
  });
  return { dir, expected, assets };
}

/** Verify one manifest entry and every byte served for that story's media. */
export async function verify(base, transport = fetch, entry = entriesFor()[0], nativeSizes = defaultNativeSizes) {
  const { dir, expected, assets } = validateLocalEntry(entry, nativeSizes);

  async function get(path, type) {
    const url = `${base}/${path}`;
    await waitForRemoteRequestSlot();
    const res = await transport(url, { signal: AbortSignal.timeout(30_000) });
    assert.equal(res.status, 200, `${url}: HTTP ${res.status}`);
    assert.equal(res.headers.get('content-type')?.split(';')[0], type, `${url}: wrong content type`);
    return res;
  }
  const health = await (await get('health', 'application/json')).json();
  assert.equal(health.service, 'kissa-content-api');
  assert.equal(health.contentVersion, manifest.contentVersion);
  const remote = await (await get('manifest', 'application/json')).json();
  assert.equal(remote.contentVersion, manifest.contentVersion, 'manifest version not propagated');
  assert.equal(remote.minAppVersion, manifest.minAppVersion);
  const remoteEntry = remote.stories.find((story) => story.id === entry.id);
  const creatorId = remoteEntry?.creator?.id;
  if (creatorId !== undefined) assert.match(creatorId, /^creator_[0-9a-f]{32}$/, 'invalid public creator id');
  const withCreatorId = (value) => creatorId && value?.creator
    ? { ...value, creator: { ...value.creator, id: creatorId } }
    : value;
  assert.deepEqual(remoteEntry, withCreatorId(entry), 'remote listing differs');
  // v2.12: `?gallery=full` = what the app asks for (without it old apps get the first 8 images).
  const pkg = await (await get(`stories/${entry.storyDir}?gallery=full`, 'application/json')).json();
  for (const file of files) {
    const expectedFile = file === 'story' ? withCreatorId(expected[file]) : expected[file];
    assert.deepEqual(pkg[file], expectedFile, `package ${file} differs`);
    const body = await (await get(`stories/${entry.storyDir}/${file}.json${file === 'story' ? '?gallery=full' : ''}`, 'application/json')).json();
    assert.deepEqual(body, expectedFile, `${file}.json differs`);
  }
  const hashes = [];
  for (const { file, localBytes, dimensions } of assets) {
    const res = await get(`stories/${entry.storyDir}/${file}`, 'image/jpeg');
    const bytes = Buffer.from(await res.arrayBuffer());
    const hash = sha(bytes);
    assert.equal(hash, sha(localBytes), `${file}: deployed bytes differ`);
    hashes.push({ file, sha256: hash, bytes: bytes.length, ...dimensions });
  }

  // Canonical visual references are separate from the gallery, but remain in
  // the same story package and use the same Worker allowlist.
  const referenceFiles = Array.from(new Set([
    expected.characters.playerVisualReference?.file,
    ...expected.characters.characters.map((character) => character.visualReference?.file),
  ].filter((file) => typeof file === 'string')));
  const referenceHashes = [];
  for (const file of referenceFiles) {
    assert.match(file, /^assets\/references\/[a-z0-9][a-z0-9-]{0,63}\.jpg$/);
    const res = await get(`stories/${entry.storyDir}/${file}`, 'image/jpeg');
    const bytes = Buffer.from(await res.arrayBuffer());
    const hash = sha(bytes);
    assert.equal(hash, sha(readFileSync(join(dir, file))), `${file}: deployed bytes differ`);
    referenceHashes.push({ file, sha256: hash, bytes: bytes.length });
  }
  return {
    base, story: entry.id, contentVersion: remote.contentVersion,
    jsonFiles: files.length, images: hashes, references: referenceHashes,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const localOnly = args.includes('--local-only');
  const sizeArg = args.find((arg) => arg.startsWith('--native-size'));
  const nativeSizes = sizeArg ? parseNativeSizes(sizeArg) : defaultNativeSizes;
  const unknown = args.filter((arg) => arg.startsWith('--') && arg !== '--local-only' && arg !== sizeArg);
  assert.equal(unknown.length, 0, `unknown option(s): ${unknown.join(', ')}`);
  const ids = args.filter((arg) => !arg.startsWith('--'));
  const entries = entriesFor(ids);
  if (localOnly) {
    let imageCount = 0;
    for (const entry of entries) {
      const { assets } = validateLocalEntry(entry, nativeSizes);
      imageCount += assets.length;
      console.log(JSON.stringify({ story: entry.id, images: assets.map(({ file, localBytes, dimensions }) => ({ file, bytes: localBytes.length, ...dimensions })) }));
    }
    console.log(`::notice title=Local story media validated::${entries.length} stories and ${imageCount} native-size JPEG media files validated.`);
    return;
  }
  // New packages and the manifest can propagate separately. Require two
  // consecutive complete passes for every requested story on both hosts.
  const bases = ['https://beyondredeye.site/api', 'https://www.beyondredeye.site/api'];
  for (const base of bases) {
    let consecutive = 0;
    for (let attempt = 1; attempt <= 18; attempt++) {
      try {
        const results = [];
        for (const entry of entries) results.push(await verify(base, fetch, entry, nativeSizes));
        consecutive++;
        for (const result of results) console.log(JSON.stringify(result));
        if (consecutive === 2) {
          const imageCount = results.reduce((total, result) => total + result.images.length, 0);
          console.log(`::notice title=Published stories verified::${base}: ${entries.length} stories, contentVersion ${manifest.contentVersion}; all packages and ${imageCount} byte-identical cover/gallery images passed twice.`);
          break;
        }
      } catch (error) {
        consecutive = 0;
        console.error(`Readiness ${base}, attempt ${attempt}/18: ${error.message}`);
      }
      if (attempt === 18) throw new Error(`Content failed to stabilize at ${base}`);
      await delay(10_000);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
