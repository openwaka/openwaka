import type { Locale } from "@/lib/locale";

/**
 * The groups every Waka playbook belongs to, in display order. This is the one list behind the Solutions menu, the
 * playbook library (`/playbooks`) and the `/skills` gallery tabs; `category` in `skills/<slug>/solution.md` must be one
 * of these (scripts/build-managed-skills.mjs checks it at build time).
 */
export const PLAYBOOK_CATEGORIES = ["leads", "seo", "ads-social", "commerce"] as const;
export type PlaybookCategory = (typeof PLAYBOOK_CATEGORIES)[number];

/** A category's name and the one line that says what its playbooks get you. */
type PlaybookCategoryCopy = { label: string; blurb: string };

export const PLAYBOOK_CATEGORY_COPY: Record<PlaybookCategory, Record<Locale, PlaybookCategoryCopy>> = {
  leads: {
    en: { label: "Find customers", blurb: "Build a prospect list with contact details" },
    zh: { label: "找客户", blurb: "筛选潜在客户，整理联系方式" },
    "pt-BR": { label: "Encontrar clientes", blurb: "Encontre empresas e organize os contatos" },
  },
  seo: {
    en: { label: "SEO & AI search", blurb: "Check your visibility in search results and AI answers" },
    zh: { label: "SEO 与 AI 搜索", blurb: "了解品牌在搜索结果和 AI 回答中的表现" },
    "pt-BR": { label: "SEO e busca por IA", blurb: "Veja onde sua marca aparece nas buscas e nas respostas da IA" },
  },
  "ads-social": {
    en: { label: "Ads & social", blurb: "Compare competitors’ ads and follow trending topics" },
    zh: { label: "广告与社媒", blurb: "分析竞品广告，跟踪社媒热点" },
    "pt-BR": { label: "Anúncios e redes sociais", blurb: "Veja o que a concorrência anuncia e o que está em alta" },
  },
  commerce: {
    en: { label: "E-commerce", blurb: "Compare products and assess market demand" },
    zh: { label: "电商", blurb: "对比商品表现，评估类目机会" },
    "pt-BR": { label: "E-commerce", blurb: "Compare produtos e avalie a demanda por categoria" },
  },
};

/** Group items by category, in category order; each group keeps the items' own order. Empty categories are left out. */
export function groupByPlaybookCategory<T extends { category: PlaybookCategory }>(items: readonly T[]): { category: PlaybookCategory; items: T[] }[] {
  return PLAYBOOK_CATEGORIES.map((category) => ({ category, items: items.filter((item) => item.category === category) })).filter(
    (group) => group.items.length > 0,
  );
}
