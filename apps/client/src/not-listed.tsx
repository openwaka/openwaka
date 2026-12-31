import { batch, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import { AskMessage, Colleagues, createAsk } from "./ask-colleague";
import { Choices, FormPanel, small } from "./places-ui";
import { api, openLink, teamPath, webPage } from "./session";
import { Cta, dense, Field, onOpening, TextButton, Trouble } from "./ui";

const WAYS = ["site", "key", "mcp", "ask"] as const;
type Way = typeof WAYS[number];
/** What this member may add here. `sites` is null while no one can let Setall use websites here. */
export type MayAdd = { sites: boolean | null; keys: boolean; mcp: boolean };

const withScheme = (text: string) => /^https?:\/\//.test(text.trim()) ? text.trim() : `https://${text.trim()}`;
const isAddress = (text: string) => URL.canParse(withScheme(text)) && new URL(withScheme(text)).hostname.includes(".");

/** Connects a tool that is not in the catalog: by its website, a key or an MCP server, or through the colleague who runs it. With `only` there is no choice of the way. `onChat` writes to Setall, which signs in to websites, and `onSaved` hears which way it was. */
export function NotListed(props: { open: boolean; may: MayAdd; only?: Way; name?: string; onChat: (text: string) => void; onSaved: (way: Way) => void; onClose: () => void }) {
  const way = signal<Way>("site");
  const name = signal("");
  const address = signal("");
  const secret = signal("");
  const busy = signal(false);
  const refused = signal<string | null>(null);
  const ask = createAsk(() => name().trim(), () => "/connector", () => null);
  onOpening(() => props.open, () => batch(() => { way.set(props.only ?? "site"); name.set(props.name ?? ""); address.set(""); secret.set(""); refused.set(null); ask.pick(null); }));

  /** Why this member cannot go this way. */
  const blocked = () => {
    if (way() === "site") return props.may.sites ? null : t(props.may.sites === null ? "tools.sites_none" : "tools.sites_off");
    if (way() === "key") return props.may.keys ? null : t("tools.admin_adds");
    return way() !== "mcp" || props.may.mcp ? null : t("tools.admin_adds");
  };
  const ready = () => {
    if (blocked()) return false;
    if (way() === "site") return isAddress(address());
    if (way() === "ask") return Boolean(name().trim() && ask.colleague());
    return Boolean(name().trim()) && isAddress(address()) && (way() === "mcp" || Boolean(secret().trim()));
  };
  const label = () => way() === "site" ? t("tools.open_chat") : way() === "ask" ? t(ask.copied() ? "common.copied" : "slack.copy_message") : t("apps.connect");

  async function go() {
    if (!ready() || busy()) return;
    if (way() === "ask") return ask.copy();
    if (way() === "site") {
      props.onClose();
      return props.onChat(`${t("tools.sites_ask")}${withScheme(address())}`);
    }
    const [path, body] = way() === "mcp"
      ? ["mcp-servers", { name: name().trim(), url: withScheme(address()) }] as const
      // As the web console suggests for a new API: a key in the usual header, and reading only.
      : ["custom-apis", { name: name().trim(), baseUrl: withScheme(address()), authType: "bearer", allowedMethods: ["GET"], credentials: { secret: secret().trim() } }] as const;
    batch(() => { busy.set(true); refused.set(null); });
    const response = await teamPath(path).then((to) => api(to, { method: "POST", body })).catch(() => null);
    const error = response?.ok ? null : (await response?.json().catch(() => null) as { error?: string } | null | undefined)?.error;
    busy.set(false);
    Haptics.notification(response?.ok ? "success" : "error");
    if (!response?.ok) return refused.set(t(error === "name_taken" ? "tools.name_taken" : "tools.mcp_refused"));
    props.onSaved(way());
    props.onClose();
  }

  return (
    <FormPanel
      open={props.open}
      testID="not-listed"
      size={560}
      title={t(props.only === "key" ? "tools.apis_add" : "tools.not_listed")}
      onClose={props.onClose}
      class={dense() && !props.only ? "min-h-[320px]" : ""}
      foot={<><Cta look="quiet" label={t("common.cancel")} onPress={props.onClose} /><Cta label={label()} busy={busy()} disabled={!ready()} onPress={() => void go()} /></>}
    >
      <If when={!props.only}>
        <Choices<Way>
          two
          label={t("tools.how")}
          disabled={busy()}
          options={WAYS.map((value) => ({ value, title: t(`tools.way_${value}`), about: t(`tools.way_${value}_about`) }))}
          value={way()}
          onChange={(next) => batch(() => { way.set(next); refused.set(null); })}
        />
      </If>
      <If when={blocked()} else={
        <>
          <If when={way() !== "site"}><Field label={t("tools.tool_name")} placeholder={t("tools.name_example")} value={name()} disabled={busy()} onChange={name.set} /></If>
          <If when={way() !== "ask"}>
            <Field
              label={t(way() === "site" ? "tools.web_address" : way() === "key" ? "tools.api_address" : "tools.address")}
              placeholder={way() === "site" ? t("tools.site_example") : way() === "key" ? "https://api.example.com/v1" : "https://mcp.example.com"}
              value={address()}
              disabled={busy()}
              onChange={address.set}
              onSubmit={() => void go()}
            />
          </If>
          <If when={way() === "key"}>
            <Field secret label={t("connectors.api_key")} value={secret()} disabled={busy()} onChange={secret.set} onSubmit={() => void go()} />
            <View class="flex-row flex-wrap items-center gap-x-1">
              <Text class={`shrink text-muted-foreground ${small()}`}>{t("tools.key_reads")}</Text>
              <TextButton label={t("connectors.console")} onPress={() => openLink(webPage("/connector?tab=mcp"))} />
            </View>
          </If>
          <If when={way() === "ask"}>
            <View class="gap-2">
              <Text class="text-sm font-medium text-foreground">{t("ask.who_runs")}</Text>
              <Colleagues chosen={ask.colleague()?.id ?? null} onPick={ask.pick} />
            </View>
            <If when={ask.colleague() && name().trim()}><AskMessage ask={ask} /></If>
          </If>
          <Trouble text={refused()} />
        </>
      }>
        {(why) => <Text class={`text-pretty text-muted-foreground ${small()}`}>{why()}</Text>}
      </If>
    </FormPanel>
  );
}
