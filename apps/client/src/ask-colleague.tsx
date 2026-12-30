import { Scroll, signal, Storage, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";

import type { MemberList } from "../../../packages/protocol/src/api";
import { FormPanel, named, Nothing, roomy, small, WaitingRows } from "./places-ui";
import { get, me, serverUrl, teamPath, webPage } from "./session";
import { createCopy } from "./slack";
import { Card, Cta, dense, divided, Face, Icon, panelHeight, SearchField } from "./ui";

type Member = MemberList["members"][number];

const key = () => `asked-tools:${me()?.orgId ?? ""}`;

/** The services asked for in one team, for every page and sheet at once. */
const kept = signal<{ key: string; services: string[] }>({ key: "", services: [] });

/** The services that the member has asked a colleague for, on this device. The server knows nothing of it. */
export function createAsked() {
  const asked = () => kept().key === key() ? kept().services : [];
  const read = async () => {
    const at = key();
    const services = await Storage.getItem(at);
    kept.set({ key: at, services: services ? JSON.parse(services) as string[] : [] });
  };
  if (kept().key !== key()) void read();
  const add = (service: string) => {
    if (asked().includes(service)) return;
    kept.set({ key: key(), services: [...asked(), service] });
    void Storage.setItem(key(), JSON.stringify(asked()));
  };
  return { asked, add };
}

/** The member's colleagues, to choose one from. */
export function Colleagues(props: { chosen: string | null; onPick: (member: Member) => void }) {
  const members = signal<Member[] | null>(null);
  const failed = signal(false);
  const query = signal("");
  async function load() {
    failed.set(false);
    const [list, session] = await Promise.all([
      teamPath("members").then((path) => get<MemberList>(path)).catch(() => null),
      get<{ user?: { id: string } } | null>("/api/auth/get-session").catch(() => null),
    ]);
    if (list) members.set(list.members.filter(({ userId }) => userId !== session?.user?.id));
    else failed.set(true);
  }
  void load();
  const found = () => members()?.filter(({ user }) => user.name.toLowerCase().includes(query().trim().toLowerCase())) ?? [];
  return (
    <View class="gap-3">
      <SearchField testID="colleague-search" label={t("people.search")} value={query()} onChange={query.set} />
      <If when={members()} else={<If when={failed()} else={<WaitingRows rows={3} />}><Nothing text={t("common.load_failed")} onRetry={() => void load()} /></If>}>
        <If when={found().length} else={<Nothing text={t(members()?.length ? "people.no_match" : "ask.alone")} />}>
          <View class={roomy() ? "overflow-hidden rounded-xl border border-border" : ""}>
            <Scroll style={{ maxHeight: Math.min(roomy() ? 340 : 1000, panelHeight() * 0.8) }} keyboardShouldPersistTaps="handled">
              <Each of={found()} key={(member) => member.id}>
                {(member, index) => (
                  <Button
                    accessibilityState={{ selected: props.chosen === member().id }}
                    onPress={() => props.onPick(member())}
                    class={`flex-row items-center active:bg-muted hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-link ${roomy() ? `min-h-[60px] gap-3.5 px-4 py-2 ${divided(index())}` : "min-h-[52px] gap-3 rounded-xl px-2"}`}
                  >
                    <Face round={roomy()} name={member().user.name} image={member().user.image} size={dense() ? 28 : 32} />
                    <View class="min-w-0 shrink flex-1">
                      <Text class={`truncate text-foreground ${roomy() ? named() : "text-base font-medium"}`}>{member().user.name}</Text>
                      <If when={roomy()}><Text class={`text-muted-foreground ${small()}`}>{t(member().role === "admin" ? "people.admin" : "people.member")}</Text></If>
                    </View>
                    <If when={props.chosen === member().id}><Icon name="check" size={16} class="tint-link" /></If>
                  </Button>
                )}
              </Each>
            </Scroll>
          </View>
        </If>
      </If>
    </View>
  );
}

/** The message for a colleague who runs a tool. The member sends it, because the server has no way to do so. `path` is where the tool is connected, in this team. */
export function createAsk(tool: () => string, path: () => string, onCopied: () => void) {
  const colleague = signal<Member | null>(null);
  const text = () => t("ask.message", { name: colleague()?.user.name.split(/\s+/)[0] ?? "", tool: tool() });
  const message = createCopy(() => `${text()}\n${serverUrl(webPage(path()))}`);
  const copy = () => { message.copy(); onCopied(); };
  const pick = (member: Member | null) => { message.copied.set(false); colleague.set(member); };
  return { colleague, text, copied: message.copied, copy, pick, link: () => serverUrl(webPage(path())).replace(/^https?:\/\//, "") };
}

export type Ask = ReturnType<typeof createAsk>;

/** What the chosen colleague gets to read. */
export const AskMessage = (props: { ask: Ask }) => (
  <Card class="gap-1 px-4 py-3">
    <Text class={`text-muted-foreground ${small()}`}>{t("ask.message_for", { name: props.ask.colleague()?.user.name ?? "" })}</Text>
    <Text class={`select-text text-pretty text-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{props.ask.text()}</Text>
    <Text class={`select-text text-link ${small()}`}>{props.ask.link()}</Text>
  </Card>
);

/** Asks whoever runs a service to connect it: first who, and then what to send them. */
export function AskPanel(props: { open: boolean; service: string; name: string; onAsked: () => void; onClose: () => void }) {
  const ask = createAsk(() => props.name, () => `/connector/${props.service}`, () => props.onAsked());
  const close = () => { ask.pick(null); props.onClose(); };
  return (
    <FormPanel
      open={props.open}
      testID="ask-colleague"
      size={448}
      title={t("ask.who", { tool: props.name })}
      note={t("ask.about")}
      onClose={close}
      foot={ask.colleague() ? (
        <>
          <Cta look="quiet" label={t("common.back")} onPress={() => ask.pick(null)} />
          <Cta label={t(ask.copied() ? "common.copied" : "slack.copy_message")} onPress={ask.copy} />
        </>
      ) : undefined}
    >
      <If when={ask.colleague()} else={<Colleagues chosen={null} onPick={ask.pick} />}><AskMessage ask={ask} /></If>
    </FormPanel>
  );
}
