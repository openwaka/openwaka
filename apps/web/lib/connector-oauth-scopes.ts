export const OAUTH_SCOPE_LIMIT = 256;

export type OAuthScopeOption = {
  id: string;
  label: string;
  description: string | null;
  required: boolean;
  defaultSelected: boolean;
  risk: "standard" | "sensitive" | "destructive";
  requires: string[];
};

/** Provider consoles display a saved secret masked (`****`, `ab••••yz`); real client secrets never contain such a run. */
export function maskedOAuthSecret(value: string): boolean {
  return /^[\s*•·●∙]+$/.test(value) || /[*•·●∙]{4,}/.test(value);
}

export function isOAuthScope(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(value);
}

/**
 * Only explicit OOMOL options declare selectable scopes; raw oauthScopes are not a capability signal. Some providers, such as
 * SharePoint, declare only extras beyond their ordinary scopes, so no option is in oauthScopes. A selection replaces the
 * provider's defaults, so the ordinary scopes are then offered too, already selected.
 */
export function readOAuthScopeOptions(config: Record<string, unknown> | null | undefined): OAuthScopeOption[] {
  const options = new Map<string, OAuthScopeOption>();
  if (Array.isArray(config?.authorizationOptions)) for (const value of config.authorizationOptions) {
    if (!value || typeof value !== "object" || !isOAuthScope(value.id)) continue;
    options.set(value.id, {
      id: value.id,
      label: typeof value.label === "string" && value.label.trim() ? value.label.slice(0, 256) : value.id,
      description: typeof value.description === "string" && value.description.trim() ? value.description.slice(0, 2_000) : null,
      required: value.required === true,
      defaultSelected: value.defaultSelected === true,
      risk: value.risk === "sensitive" || value.risk === "destructive" ? value.risk : "standard",
      requires: Array.isArray(value.requires) ? [...new Set<string>(value.requires.filter(isOAuthScope))] : [],
    });
  }
  const ordinary: string[] = Array.isArray(config?.oauthScopes) ? config.oauthScopes.filter(isOAuthScope) : [];
  if (options.size === 0 || ordinary.some((id) => options.has(id))) return [...options.values()];
  return [
    ...[...new Set(ordinary)].map((id): OAuthScopeOption => ({ id, label: id, description: null, required: false, defaultSelected: true, risk: "standard", requires: [] })),
    ...options.values(),
  ];
}

function withOAuthScopeDependencies(options: OAuthScopeOption[], scopes: string[]): string[] {
  const selected = new Set(scopes);
  const byId = new Map(options.map((option) => [option.id, option]));
  for (const id of selected) for (const required of byId.get(id)?.requires ?? []) selected.add(required);
  return [...selected];
}

export function requiredOAuthScopes(options: OAuthScopeOption[]): string[] {
  return withOAuthScopeDependencies(options, options.filter((option) => option.required).map((option) => option.id));
}

export function initialOAuthScopes(options: OAuthScopeOption[]): string[] {
  return withOAuthScopeDependencies(options, options.filter((option) => option.required || option.defaultSelected).map((option) => option.id));
}

export function toggleOAuthScope(options: OAuthScopeOption[], scopes: string[], id: string, checked: boolean): string[] {
  if (checked) return withOAuthScopeDependencies(options, [...scopes, id]);
  if (requiredOAuthScopes(options).includes(id)) return scopes;
  const selected = new Set(scopes);
  selected.delete(id);
  // Removing a dependency also clears its dependents, without adding any permissions.
  let changed = true;
  while (changed) {
    changed = false;
    for (const option of options) if (selected.has(option.id) && option.requires.some((dependency) => !selected.has(dependency))) {
      selected.delete(option.id);
      changed = true;
    }
  }
  return [...selected];
}

export function validOAuthScopeSelection(options: OAuthScopeOption[], scopes: string[]): boolean {
  const selected = new Set(scopes);
  const allowed = new Set(options.map((option) => option.id));
  return (options.length === 0 || selected.size > 0)
    && scopes.every((id) => allowed.has(id))
    && requiredOAuthScopes(options).every((id) => selected.has(id))
    && options.every((option) => !selected.has(option.id) || option.requires.every((id) => selected.has(id)));
}
