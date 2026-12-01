/**
 * Shared helpers for the blog listing pages (index, paginated, tag archives,
 * category archives).
 *
 * Lives outside the page files so the index page, paginated pages, and tag/category
 * archive pages can share post fetching, page-size config, and tag-slug
 * conventions without drifting.
 *
 * Category binding is read from each post's frontmatter `category` field (a
 * controlled slug validated against the `categories` collection). Post ids are
 * flat: "{locale}/{slug}" — the category is NOT part of the id or the URL, so
 * re-categorizing a post never changes its canonical URL.
 *
 * `astro:content` is imported lazily inside the async data helpers so the pure
 * URL/slug helpers below stay importable in a plain Node test environment
 * (vitest) without the Astro content runtime.
 */
import type { CollectionEntry } from 'astro:content';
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
 * Strip the locale prefix from a blog entry's id to get its URL slug.
 * Post ids are flat: "{locale}/{slug}" → "slug". If the id has no recognizable
 * locale prefix (e.g. a bare slug), it is returned unchanged.
 */
export function getPostSlug(postId: string, locale: string = defaultLocale): string {
  const direct = `${locale}/`;
  if (postId.startsWith(direct)) return postId.slice(direct.length);
  // Defensive: strip any other configured locale prefix.
  for (const l of getLocales()) {
    const prefix = `${l}/`;
    if (postId.startsWith(prefix)) return postId.slice(prefix.length);
  }
  return postId;
}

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
 * Optional `category` filters to a single category (matched against the
 * post's frontmatter `category` slug).
 */
export async function getPublishedPosts(
  locale: string = defaultLocale,
  category?: string,
): Promise<CollectionEntry<'blog'>[]> {
  const { getCollection } = await import('astro:content');
  const all = await getCollection('blog', ({ data }) => {
    if (data.locale !== locale) return false;
    // Exclude drafts in production (keep them in dev for preview). Mirrors the
    // post-page filter in src/pages/blog/[...slug].astro and lib/rss.ts.
    if (import.meta.env.PROD && data.draft) return false;
    if (category && data.category !== category) return false;
    return true;
  });

  return all.sort(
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
  const { getCollection } = await import('astro:content');
  const categoryEntries = await getCollection('categories');
  const allPosts = await getPublishedPosts(locale);

  // Count posts per category by their frontmatter `category` slug.
  const counts = new Map<string, number>();
  for (const post of allPosts) {
    const cat = post.data.category;
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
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

/**
 * URL for a category archive page, locale-aware. `category` is the category
 * slug (the `categories` entry's filename, validated kebab-case by
 * `assertCategoriesMatch`), used verbatim — NOT run through the tag slugifier,
 * so the link target matches the route param emitted by
 * `blog/category/[category]/index.astro` exactly. (Previously this called
 * `tagToSlug(category)`, which was a no-op for already-slugified names but
 * would silently diverge from the route if a category filename were not
 * pre-slugified.)
 */
export function getCategoryUrl(
  category: string,
  locale: string = defaultLocale
): string {
  return localizedPath(`/blog/category/${category}`, locale);
}

/** URL for a category archive page number, locale-aware. */
export function getCategoryPageUrl(
  category: string,
  page: number,
  locale: string = defaultLocale
): string {
  return page <= 1
    ? getCategoryUrl(category, locale)
    : localizedPath(`/blog/category/${category}/page/${page}`, locale);
}

/** Total number of category archive pages for a locale × category. */
export async function getCategoryPageCount(
  locale: string,
  category: string
): Promise<number> {
  const posts = await getPublishedPosts(locale, category);
  return Math.max(1, Math.ceil(posts.length / BLOG_POSTS_PER_PAGE));
}
