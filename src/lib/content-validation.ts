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
 * Phase 1 (categories): validate that every blog post's frontmatter `category`
 * references an existing entry in the `categories` collection for its locale,
 * and that all blog entry ids conform to the flat `"{locale}/{slug}"` format.
 */

import { getLocales } from '@/i18n';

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
 * Strip the locale prefix from a collection entry id to get its slug.
 * Entry ids are flat: "{locale}/{slug}" → "slug". Nested segments after the
 * locale prefix are kept intact (e.g. "en/guides/deploy" → "guides/deploy").
 * If the id has no matching locale prefix, it is returned unchanged.
 * Mirrors `getPostSlug` in `./blog`.
 */
export function localeStrippedSlug(id: string, locale: string): string {
  const prefix = `${locale}/`;
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

/**
 * Build the list of published URLs from the blog and usecases collections.
 * Blog posts live under `/blog/<slug>`; usecases under `/usecases/<slug>`.
 *
 * Entry ids are flat "{locale}/{slug}"; the slug used in URLs is everything
 * after the locale prefix.
 */
export function collectSlugRecords(
  posts: ContentEntryLike[],
  usecases: ContentEntryLike[] = []
): SlugRecord[] {
  const records: SlugRecord[] = [];

  for (const post of posts) {
    const { locale } = post.data;
    // Derive the URL slug from the entry id ("{locale}/{slug}" → "slug").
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
 * Phase 1: validate that every blog post's frontmatter `category` references an
 * existing entry in the `categories` collection for the post's locale.
 *
 * A post with `locale: en` and `category: security` requires a matching
 * `src/content/categories/en/security.json`. A missing or mistyped category
 * fails the build loudly instead of silently dropping the post from its
 * category archive (and leaving a dangling nav reference). Reports every
 * offender together so a bulk mistake lists all bad posts at once.
 */
export async function assertCategoriesMatch(): Promise<void> {
  const { getCollection } = await import('astro:content');
  const [posts, categories] = await Promise.all([
    getCollection('blog'),
    getCollection('categories'),
  ]);

  // Known "<locale>/<slug>" pairs from category metadata files, plus a
  // kebab-case check on each slug. The categories collection id is
  // "{locale}/{slug}.json" (or "{locale}/{slug}"); the slug is derived from
  // the filename and used verbatim in URLs (see getCategoryUrl), so a
  // non-kebab filename would make the route param and the link diverge.
  const slugRe = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const known = new Set<string>();
  const errors: string[] = [];
  for (const entry of categories) {
    const raw = entry.id.replace(/\.json$/, '');
    const slash = raw.indexOf('/');
    const loc = slash >= 0 ? raw.slice(0, slash) : '';
    const slug = slash >= 0 ? raw.slice(slash + 1) : raw;
    if (loc && slug) known.add(`${loc}/${slug}`);
    if (!slugRe.test(slug)) {
      errors.push(
        `Category metadata file "${entry.id}" has a non-kebab slug "${slug}" — ` +
          `rename the file to lowercase kebab-case (e.g. "machine-learning.json") ` +
          `so the route param and the getCategoryUrl link agree.`
      );
    }
  }

  for (const post of posts) {
    const key = `${post.data.locale}/${post.data.category}`;
    if (!known.has(key)) {
      errors.push(
        `Post "${post.id}" declares category "${post.data.category}" for locale "${post.data.locale}", ` +
          `but no categories/${post.data.locale}/${post.data.category}.json exists. ` +
          `Add the metadata file or fix the post's \`category\` frontmatter.`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Category validation errors (${errors.length}):\n\n${errors.map((e) => `  - ${e}`).join('\n')}\n`
    );
  }
}

/**
 * Phase 1: validate that all blog entry ids conform to the flat
 * `"{locale}/{slug}"` format (a configured locale, exactly one slash, a
 * non-empty slug). Collects every offender and reports them together rather
 * than throwing on the first, so a bulk import mistake lists all bad ids at
 * once.
 */
export async function assertPostIdFormat(): Promise<void> {
  const { getCollection } = await import('astro:content');
  const posts = await getCollection('blog');
  const locales = getLocales();

  const invalid: string[] = [];
  for (const post of posts) {
    const segs = post.id.split('/');
    if (segs.length !== 2 || !locales.includes(segs[0]) || !segs[1]) {
      invalid.push(post.id);
    }
  }

  if (invalid.length > 0) {
    throw new Error(
      `Invalid post id format (${invalid.length} post(s) not matching "{locale}/{slug}"):\n\n${invalid.map((id) => `  - ${id}`).join('\n')}\n`
    );
  }
}

/**
 * Phase 1: enforce separation between a post's `category` and its `tags`.
 *
 * A post's category is its primary topic (controlled vocabulary, one per post);
 * tags are secondary, cross-cutting descriptors. Listing the category again as
 * a tag duplicates the post across /blog/category/<x> and /blog/tag/<x> under
 * the same word, which is confusing for readers and SEO. Fails the build with
 * every offender listed.
 */
export async function assertTagsCategorySeparation(): Promise<void> {
  const { getCollection } = await import('astro:content');
  const posts = await getCollection('blog');

  const errors: string[] = [];
  for (const post of posts) {
    if (post.data.tags.includes(post.data.category)) {
      errors.push(
        `Post "${post.id}" lists its own category "${post.data.category}" as a tag. ` +
          `Remove "${post.data.category}" from \`tags\` — the category already classifies it.`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Tag/category overlap (${errors.length}):\n\n${errors.map((e) => `  - ${e}`).join('\n')}\n`
    );
  }
}
