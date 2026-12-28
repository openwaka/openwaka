/** Finding a team's own MCP tools and REST APIs. Their names and texts come from the team, so any language can appear. */

const key = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");

/** Whether `service` names this connection: its ID, its name, or whole words of its name. */
export function namesConnection(service: string, name: string, ...ids: string[]) {
  const wanted = key(service);
  return !!wanted && (ids.some(id => key(id) === wanted) || `_${key(name)}_`.includes(`_${wanted}_`));
}

/** The texts that contain at least `share` of the query's words, best first. A word in `name` counts more than one in `text`. */
export function rank<T>(query: string, items: T[], read: (item: T) => { name: string; text: string }, share = 0) {
  const words = [...new Set(key(query).split("_").map(word => word.length > 3 ? word.replace(/s$/, "") : word))].filter(Boolean);
  return items.map(item => {
    const { name, text } = read(item);
    const names = key(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2")), texts = key(text);
    const found = words.filter(word => names.includes(word) || texts.includes(word)).length;
    return { item, found, score: found + words.filter(word => names.includes(word)).length };
  }).filter(({ found }) => found > 0 && found >= words.length * share).sort((a, b) => b.score - a.score).map(({ item }) => item);
}
