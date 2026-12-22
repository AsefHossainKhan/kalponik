#!/usr/bin/env node
// Decides whether a pushed kalponik-vX.Y.Z tag may become a release, and turns
// its message into release notes. The release workflow
// (.github/workflows/kalponik-android.yml) runs this first, before anything is
// built, and again just before publishing. It refuses, with a one-line reason:
//
//   - a tag that isn't kalponik-vX.Y.Z;
//   - a tag without a message (a "lightweight" tag), or with no notes in it;
//   - a version already published, or not higher than every published one.
//     Drafts don't count: a failed run leaves one, and it never reached a phone.
//
// Usage:
//   node scripts/kalponik-release-check.mjs --tag kalponik-v0.12.30 \
//     --tag-type tag --message-file message.txt --releases releases.ndjson \
//     --notes-out notes.md
//
// `--tag-type` is `git cat-file -t <tag>`: "tag" for an annotated tag, "commit"
// for a lightweight one. `--releases` is the same file the manifest script
// reads. Prints "version=X.Y.Z" and "draft=true|false" (whether an earlier run
// left a draft to reuse), ready for $GITHUB_OUTPUT.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  compareVersions,
  parseArgs,
  parseReleaseList,
  releaseBodyToNotes,
  versionFromTag,
} from './kalponik-release-manifest.mjs';

// Stricter than versionFromTag: the phone compares versions as semver, which
// has no leading zeros, and Tauri's Android versionCode is
// major*1000000 + minor*1000 + patch, so a part over 999 breaks the ordering.
const RELEASE_VERSION_RE = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){2}$/;

const SIGNATURE_RE = /^-----BEGIN (?:PGP SIGNATURE|PGP MESSAGE|SSH SIGNATURE|SIGNED MESSAGE)-----/m;

// A tag message as release notes, one change per line. Every line counts, the
// first one too; a signed tag's signature is part of its message in git.
export const tagMessageToNotes = (message) =>
  releaseBodyToNotes((message || '').split(SIGNATURE_RE)[0]);

export const checkRelease = ({ tag, tagType, message, releases }) => {
  const version = versionFromTag(tag);
  if (!version || !RELEASE_VERSION_RE.test(version)) {
    throw new Error(`Tag must look like kalponik-vX.Y.Z (each part 0-999), got ${tag}`);
  }

  const ours = releases.filter((r) => versionFromTag(r?.tag_name) === version);
  if (ours.some((r) => !r.draft)) {
    throw new Error(`${tag} is already published. Use a higher version.`);
  }
  if (ours.length > 1) {
    throw new Error(`${ours.length} draft releases exist for ${tag}. Delete them, then re-run.`);
  }

  const published = releases
    .filter((r) => r && !r.draft && !r.prerelease)
    .map((r) => versionFromTag(r.tag_name))
    .filter((v) => v !== null)
    .sort(compareVersions);
  const last = published.at(-1);
  if (last && compareVersions(version, last) <= 0) {
    throw new Error(`${version} is not higher than the last release, ${last}.`);
  }

  // A lightweight tag has no message of its own (git would show the commit's).
  if (tagType !== 'tag') {
    throw new Error(`${tag} has no message. Delete it and tag again with: git tag -a ${tag} -m "..."`);
  }
  const notes = tagMessageToNotes(message);
  if (notes.length === 0) {
    throw new Error(`${tag}'s message has no release notes. Write one change per line.`);
  }

  return { version, notes, draft: ours.length === 1 };
};

const main = () => {
  const args = parseArgs(process.argv.slice(2));
  const { tag, 'tag-type': tagType, 'message-file': messageFile } = args;
  const { releases: releasesFile, 'notes-out': notesOut } = args;
  if (!tag || !tagType || !messageFile || !releasesFile || !notesOut) {
    throw new Error('Needs --tag, --tag-type, --message-file, --releases and --notes-out');
  }
  const { version, notes, draft } = checkRelease({
    tag,
    tagType,
    message: readFileSync(messageFile, 'utf8'),
    releases: parseReleaseList(readFileSync(releasesFile, 'utf8')),
  });
  writeFileSync(notesOut, notes.map((note) => `- ${note}\n`).join(''));
  console.log(`version=${version}\ndraft=${draft}`);
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (err) {
    // stderr, as stdout goes to $GITHUB_OUTPUT. GitHub shows it on the run page.
    console.error(`::error::${err.message}`);
    process.exit(1);
  }
}
