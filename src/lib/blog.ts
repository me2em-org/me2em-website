/**
 * Shared helpers for the blog listing pages (index, paginated, tag archives).
 *
 * Lives outside the page files so the index page, paginated pages, and tag
 * archive pages can share post fetching, page-size config, and tag-slug
 * conventions without drifting.
 */
import { getCollection, type CollectionEntry } from 'astro:content';
import siteConfig from '@/config/site.config';
import { defaultLocale, localizedPath, isEnabled, getLocales } from '@/i18n';
import { tagToSlug, findTagBySlug } from '@/lib/tags';

/** Minimal shape shared by category metadata entries. */
interface CategoryMeta {
  title: string;
  description: string;
  icon?: string;
  order: number;
}

/** Parsed blog post ID: `"{lang}/{category}/{slug}"`. */
export interface PostIdParts {
  lang: string;
  category: string;
  slug: string;
}

/**
 * Parse a blog entry id into its components.
 * Expected format: `"{lang}/{category}/{slug}"`.
 */
export function parsePostId(id: string): PostIdParts {
  const segments = id.split('/');
  if (segments.length < 3) {
    throw new Error(
      `Invalid blog post id "${id}": expected format "{lang}/{category}/{slug}", got ${segments.length} segment(s).`
    );
  }
  return {
    lang: segments[0],
    category: segments[1],
    slug: segments.slice(2).join('/'),
  };
}

/**
 * Strip the locale prefix from a blog entry's id to get its URL slug
 * (e.g. "en/security/foo" → "foo").
 *
 * After migration, entry ids have the format `"{lang}/{category}/{slug}"`.
 * We strip the first two segments (locale + category) to get the single-segment
 * slug used in post URLs. For backwards compatibility (flat ids like "en/foo"),
 * we also strip just the locale prefix.
 */
export function getPostSlug(postId: string, locale: string = defaultLocale): string {
  // Try to strip locale + category: "{lang}/{category}/{slug}" → "{slug}"
  const parts = postId.split('/');
  if (parts.length >= 3) {
    return parts.slice(2).join('/');
  }
  // Fallback: strip only the locale prefix (flat structure, backwards compat)
  const localePrefix = new RegExp(`^(${[locale, ...getLocales()].join('|')})/`);
  return postId.replace(localePrefix, '');
}
export const BLOG_POSTS_PER_PAGE = siteConfig.blog?.postsPerPage ?? 12;

/**
 * How many of the most-used tags to surface in the blog tag cloud. Single
 * source for the index, paginated, and tag-archive routes so they can't drift.
 */
export const BLOG_TAG_CLOUD_LIMIT = siteConfig.blog?.tagCloudLimit ?? 10;

// Tag-slug helpers live in `lib/tags` so blog and project archives share one
// set of slug rules. Imported above so this module can build tag URLs, and
// re-exported here to keep existing import sites working.
export { tagToSlug, findTagBySlug };

/**
 * URL path for an individual blog post, locale-aware. The default locale stays
 * at the site root (`/blog/<slug>`); additional locales are prefixed
 * (`/<locale>/blog/<slug>`), matching `localizedPath` and the
 * canonical-id resolver in `lib/post-links`.
 */
export function getPostUrl(postId: string, locale: string = defaultLocale): string {
  return localizedPath(`/blog/${getPostSlug(postId, locale)}`, locale);
}

/** URL of the blog index for a locale (`/blog` or `/<locale>/blog`). */
export function getBlogBaseUrl(locale: string = defaultLocale): string {
  return localizedPath('/blog', locale);
}

/**
 * URL for a blog index page number, locale-aware. Page 1 is the blog root
 * (no `/page/1` segment), matching the routing in `blog/page/[page].astro`.
 */
export function getBlogPageUrl(page: number, locale: string = defaultLocale): string {
  return page <= 1 ? getBlogBaseUrl(locale) : localizedPath(`/blog/page/${page}`, locale);
}

/** URL for a tag archive page, locale-aware. */
export function getTagUrl(tag: string, locale: string = defaultLocale): string {
  return localizedPath(`/blog/tag/${tagToSlug(tag)}`, locale);
}

/**
 * URL of the RSS feed for a locale (`/rss.xml` or `/<locale>/rss.xml`).
 *
 * There used to be one feed. It carried the default locale's posts and
 * declared `<language>` to match, but every page in every locale linked to it,
 * so a Dutch reader was offered a feed of English posts.
 */
export function getRssUrl(locale: string = defaultLocale): string {
  return localizedPath('/rss.xml', locale);
}

/**
 * The non-default locales that should get their own prefixed blog routes
 * (`/<locale>/blog/...`). Empty when i18n is off or only one locale is
 * configured, so the locale-prefixed `getStaticPaths` emit nothing and
 * single-locale builds stay byte-for-byte unchanged.
 */
export function getSecondaryLocales(): string[] {
  if (!isEnabled()) return [];
  return getLocales().filter((locale) => locale !== defaultLocale);
}

/**
 * Get all published posts for a locale, newest first. Drafts are filtered
 * out in production, kept visible in dev so authors can preview them.
 * Optional `category` filters to a single category.
 */
export async function getPublishedPosts(
  locale: string = defaultLocale,
  category?: string,
): Promise<CollectionEntry<'blog'>[]> {
  const all = await getCollection('blog', ({ data }) => {
    if (data.locale !== locale) return false;
    // Exclude drafts in production (keep them in dev for preview). Mirrors the
    // post-page filter in src/pages/blog/[...slug].astro and lib/rss.ts.
    // NOTE: previously inverted (`data.draft !== true`) which excluded
    // published posts in prod, leaving listings empty or draft-only.
    if (import.meta.env.PROD && data.draft) return false;
    return true;
  });

  // Filter by category if provided (matches on the category segment of entry.id)
  let filtered = all;
  if (category) {
    filtered = all.filter((p) => {
      try {
        const parts = parsePostId(p.id);
        return parts.category === category;
      } catch {
        return false;
      }
    });
  }

  return filtered.sort(
    (a, b) => b.data.publishedAt.valueOf() - a.data.publishedAt.valueOf()
  );
}

/**
 * Total number of blog index pages for a locale. Page 1 carries the featured
 * posts plus the first slice of regular posts; pages 2..N hold the rest.
 * Shared by the default and locale-prefixed pagination routes so they agree
 * on the page count.
 */
export async function getBlogPageCount(locale: string = defaultLocale): Promise<number> {
  const posts = await getPublishedPosts(locale);
  const nonFeatured = posts.filter((p) => !p.data.featured);
  const regularPostsAll = nonFeatured.length > 0 ? nonFeatured : posts;
  return Math.max(1, Math.ceil(regularPostsAll.length / BLOG_POSTS_PER_PAGE));
}

/** All unique tags across the given posts, alphabetically sorted. */
export function collectTags(posts: CollectionEntry<'blog'>[]): string[] {
  return [...new Set(posts.flatMap((p) => p.data.tags))].sort();
}

/** Tag occurrence counts across the given posts, sorted by count desc then alpha. */
export function collectTagsWithCounts(
  posts: CollectionEntry<'blog'>[]
): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const p of posts) {
    for (const t of p.data.tags) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** The most-used tags across the given posts, capped at `limit`. */
export function collectTopTags(
  posts: CollectionEntry<'blog'>[],
  limit: number
): string[] {
  return collectTagsWithCounts(posts)
    .slice(0, limit)
    .map((t) => t.tag);
}

/** All published posts in a specific category for a locale. */
export async function getPostsByCategory(opts: {
  lang: string;
  category: string;
}): Promise<CollectionEntry<'blog'>[]> {
  return getPublishedPosts(opts.lang, opts.category);
}

/**
 * Get category metadata for a locale, sorted by `order` → post count desc → alpha.
 * Only categories that have at least one published post are included.
 */
export async function getCategories(locale: string = defaultLocale): Promise<
  Array<CategoryMeta & { slug: string; postCount: number }>
> {
  const categoryEntries = await getCollection('categories');

  const allPosts = await getPublishedPosts(locale);

  // Count posts per category
  const counts = new Map<string, number>();
  for (const post of allPosts) {
    try {
      const parts = parsePostId(post.id);
      counts.set(parts.category, (counts.get(parts.category) ?? 0) + 1);
    } catch {
      // skip posts with invalid ids
    }
  }

  // Categories are stored as {locale}/{category}.json — extract locale from id
  return categoryEntries
    .filter((entry) => entry.id.startsWith(`${locale}/`))
    .map((entry) => {
      const slug = entry.id.replace(/^.*?\//, '').replace(/\.json$/, '');
      return {
        slug,
        title: entry.data.title,
        description: entry.data.description,
        icon: entry.data.icon,
        order: entry.data.order,
        postCount: counts.get(slug) ?? 0,
      };
    })
    .filter((c) => c.postCount > 0)
    .sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      if (b.postCount !== a.postCount) return b.postCount - a.postCount;
      return a.slug.localeCompare(b.slug);
    });
}

/** Return secondary category slugs for a locale (top categories for the nav). */
export function getSecondaryCategories(_locale: string): string[] {
  return [];
}

/** Featured posts for a locale, newest first. */
export async function getFeaturedPosts(opts: {
  lang: string;
  limit?: number;
}): Promise<CollectionEntry<'blog'>[]> {
  const posts = await getPublishedPosts(opts.lang);
  const featured = posts.filter((p) => p.data.featured);
  const limit = opts.limit ?? 3;
  return featured.slice(0, limit);
}

/**
 * Latest posts for a locale, excluding given entry ids.
 * Newest first, limited to `limit`.
 */
export async function getLatestPosts(opts: {
  lang: string;
  limit: number;
  excludeIds?: string[];
}): Promise<CollectionEntry<'blog'>[]> {
  const posts = await getPublishedPosts(opts.lang);
  const exclude = new Set(opts.excludeIds ?? []);
  const latest = posts.filter((p) => !exclude.has(p.id));
  return latest.slice(0, opts.limit);
}

/** URL for a category archive page, locale-aware. */
export function getCategoryUrl(
  category: string,
  locale: string = defaultLocale
): string {
  return localizedPath(`/blog/category/${tagToSlug(category)}`, locale);
}

/** URL for a category archive page number, locale-aware. */
export function getCategoryPageUrl(
  category: string,
  page: number,
  locale: string = defaultLocale
): string {
  return page <= 1
    ? getCategoryUrl(category, locale)
    : localizedPath(`/blog/category/${tagToSlug(category)}/page/${page}`, locale);
}

/** Total number of category archive pages for a locale × category. */
export async function getCategoryPageCount(
  locale: string,
  category: string
): Promise<number> {
  const posts = await getPublishedPosts(locale, category);
  return Math.max(1, Math.ceil(posts.length / BLOG_POSTS_PER_PAGE));
}
