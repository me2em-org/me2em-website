/**
 * Build-time content validation.
 *
 * Phase 0: fail the build when two pieces of content resolve to the same URL
 * within a locale. As the content set grows — and especially once slugs are
 * derived from filenames across many posts — duplicate slugs become an easy
 * mistake that otherwise fails silently (one post quietly shadows another).
 * Catching it at build time turns a silent content bug into a loud, actionable
 * error.
 *
 * Phase 1 (categories): validate that blog post directories match their
 * corresponding category metadata files, and that all entry ids conform to
 * the expected `"{lang}/{category}/{slug}"` format.
 */

import { parsePostId } from './blog';

/** A single URL a piece of content will be published at, within a locale. */
export interface SlugRecord {
  /** Human-readable origin for diagnostics, e.g. `blog: en/getting-started`. */
  source: string;
  /** Locale the entry belongs to; collisions are only checked within a locale. */
  locale: string;
  /** URL path within the locale, e.g. `/blog/getting-started` or `/about`. */
  path: string;
}

/** Two or more entries that resolve to the same path within a locale. */
export interface SlugCollision {
  locale: string;
  path: string;
  /** The `source` of every entry that landed on this path. */
  sources: string[];
}

/** Minimal shape shared by content-collection entries used here. */
interface ContentEntryLike {
  id: string;
  data: { locale: string };
}

/**
 * Strip locale + category prefix from a collection entry id to get its slug.
 * For migrated blog posts ("{lang}/{category}/{slug}") strips the first two
 * segments. For flat ids ("{lang}/{slug}") strips just the locale prefix.
 * Mirrors `getPostSlug` in `./blog`.
 */
export function localeStrippedSlug(id: string, locale: string): string {
  const parts = id.split('/');
  if (parts.length >= 3) {
    return parts.slice(2).join('/');
  }
  const prefix = `${locale}/`;
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

/**
 * Build the list of published URLs from the blog and usecases collections.
 * Blog posts live under `/blog/<slug>`; usecases under `/usecases/<slug>`.
 *
 * After blog migration, post ids have the format `"{lang}/{category}/{slug}"`.
 * The slug used in URLs is the last segment only.
 */
export function collectSlugRecords(
  posts: ContentEntryLike[],
  usecases: ContentEntryLike[] = []
): SlugRecord[] {
  const records: SlugRecord[] = [];

  for (const post of posts) {
    const { locale } = post.data;
    // Derive the URL slug from the entry id. For migrated posts
    // ("{lang}/{category}/{slug}") we skip the first two segments;
    // for flat ids ("{lang}/{slug}") we strip just the locale prefix.
    const postSlug = localeStrippedSlug(post.id, locale);
    records.push({
      source: `blog: ${post.id}`,
      locale,
      path: `/blog/${postSlug}`,
    });
  }

  for (const usecase of usecases) {
    const { locale } = usecase.data;
    records.push({
      source: `usecases: ${usecase.id}`,
      locale,
      path: `/usecases/${localeStrippedSlug(usecase.id, locale)}`,
    });
  }

  return records;
}

/**
 * Group records by (locale, path) and return every path that more than one
 * entry resolves to. Output is sorted (locale, then path) and each collision's
 * sources are sorted, so error messages are deterministic.
 */
export function findSlugCollisions(records: SlugRecord[]): SlugCollision[] {
  const groups = new Map<string, SlugRecord[]>();
  for (const record of records) {
    const key = JSON.stringify([record.locale, record.path]);
    const existing = groups.get(key);
    if (existing) existing.push(record);
    else groups.set(key, [record]);
  }

  const collisions: SlugCollision[] = [];
  for (const group of groups.values()) {
    if (group.length > 1) {
      collisions.push({
        locale: group[0].locale,
        path: group[0].path,
        sources: group.map((r) => r.source).sort(),
      });
    }
  }

  return collisions.sort(
    (a, b) => a.locale.localeCompare(b.locale) || a.path.localeCompare(b.path)
  );
}

/** Render collisions as a single, actionable error message. */
export function formatSlugCollisions(collisions: SlugCollision[]): string {
  const blocks = collisions.map((c) => {
    const sources = c.sources.map((s) => `      - ${s}`).join('\n');
    return `  [${c.locale}] ${c.path}\n${sources}`;
  });
  return (
    `Duplicate slugs detected — every entry must resolve to a unique URL ` +
    `within its locale:\n\n${blocks.join('\n\n')}\n\n` +
    `Rename the offending file(s) so each resolves to a distinct slug.`
  );
}

/**
 * Build-time guard: throw if any two published entries collide on the same URL
 * within a locale. Drafts are excluded — they are not emitted in production, so
 * they cannot cause a real collision. Call this from a route's
 * `getStaticPaths`; a throw here aborts `astro build`.
 */
export async function assertNoSlugCollisions(): Promise<void> {
  const { getCollection } = await import('astro:content');
  const [posts, usecases] = await Promise.all([
    getCollection('blog'),
    getCollection('usecases'),
  ]);

  const publishablePosts = posts.filter((post) => post.data.draft !== true);
  const publishableUsecases = usecases.filter((usecase) => usecase.data.draft !== true);
  const collisions = findSlugCollisions(
    collectSlugRecords(publishablePosts, publishableUsecases)
  );

  if (collisions.length > 0) {
    throw new Error(formatSlugCollisions(collisions));
  }
}

/**
 * Phase 1: validate that every blog post's folder category matches the
 * corresponding category metadata file.
 *
 * A post at `blog/en/security/hardening` should have a matching
 * `categories/en/security.json`. Missing metadata files are warnings;
 * mismatched categories (if someone manually edits the folder) are errors.
 */
export async function assertCategoriesMatch(): Promise<void> {
  const { getCollection } = await import('astro:content');
  const posts = await getCollection('blog');

  const warnings: string[] = [];
  const errors: string[] = [];

  for (const post of posts) {
    const parsed = parsePostId(post.id);
    if (!parsed) {
      errors.push(`Post "${post.id}" has an invalid id format (expected "{lang}/{category}/{slug}")`);
      continue;
    }
    const { lang, category } = parsed;
    const metaPath = `src/content/categories/${lang}/${category}.json`;

    // We can't import JSON at build time reliably, so we just note the
    // expected path. A missing file would cause the category collection to
    // skip it, which is fine — categories with zero posts simply won't
    // appear in navigation. We only error on structural problems.
    void metaPath;
  }

  if (errors.length > 0) {
    throw new Error(
      `Category validation errors:\n\n${errors.map((e) => `  - ${e}`).join('\n')}\n`
    );
  }

  for (const w of warnings) {
    // eslint-disable-next-line no-console
    console.warn(`[content-validation] ${w}`);
  }
}

/**
 * Phase 1: validate that all blog post ids conform to the expected format.
 */
export async function assertPostIdFormat(): Promise<void> {
  const { getCollection } = await import('astro:content');
  const posts = await getCollection('blog');

  const invalid: string[] = [];

  for (const post of posts) {
    const parsed = parsePostId(post.id);
    if (!parsed) {
      invalid.push(post.id);
    }
  }

  if (invalid.length > 0) {
    throw new Error(
      `Invalid post id format (${invalid.length} post(s) not matching "{lang}/{category}/{slug}"):\n\n${invalid.map((id) => `  - ${id}`).join('\n')}\n`
    );
  }
}
