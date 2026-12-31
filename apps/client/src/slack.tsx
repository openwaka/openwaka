import { cleanup, Clipboard, platform, signal, Storage, Text, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import { openLink, serverUrl, whenBack } from "./session";
import { Card, Cta, dense, Icon, Option, Options, Page, Panel, TextButton, type Back } from "./ui";

/** Where Setall introduces itself to a Slack admin, and where they add it. */
const PUBLIC_PAGE = "/slack";
const ASKED = "slack-asked";

/** Whether the person has written to their Slack admin, until Slack is connected. */
export const askedAdmin = signal(false);
void Storage.getItem(ASKED).then((asked) => { if (asked) askedAdmin.set(true); });
export function setAskedAdmin(asked: boolean) {
  if (asked === askedAdmin()) return;
  askedAdmin.set(asked);
  void (asked ? Storage.setItem(ASKED, "1") : Storage.removeItem(ASKED));
}

/** Connecting Slack happens in the browser. When the person comes back without it, the app says what else they can do. */
export function createSlackVisit(path: () => string | null, isConnected: () => boolean) {
  /** The person has gone to Slack's page. */
  const out = signal(false);
  const trouble = signal(false);
  function go() {
    const page = path();
    if (!page) return;
    trouble.set(false);
    out.set(true);
    openLink(page);
  }
  whenBack(() => {
    if (!out()) return;
    out.set(false);
    if (!isConnected()) trouble.set(true);
  });
  return { go, trouble };
}

export type SlackVisit = ReturnType<typeof createSlackVisit>;

const COPIED_MS = 1600;

/** Copies `text`, and says so for a moment where it was pressed. */
export function createCopy(text: () => string) {
  const copied = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const copy = () => void Clipboard.writeText(text()).then(() => {
    clearTimeout(timer);
    copied.set(true);
    timer = setTimeout(() => copied.set(false), COPIED_MS);
    Haptics.notification("success");
  });
  cleanup(() => clearTimeout(timer));
  return { copied, copy };
}

export function SlackTrouble(props: { visit: SlackVisit; onAsk: () => void; onLater: () => void }) {
  const { trouble, go } = props.visit;
  const link = createCopy(() => serverUrl(PUBLIC_PAGE));
  const leave = (next: () => void) => { trouble.set(false); next(); };
  return (
    <Panel open={trouble()} title={t("slack.trouble")} note={t("common.nothing_changed")} onClose={() => trouble.set(false)}>
      <Options>
        <Option look="solid" title={t("common.retry")} detail={t("slack.again_about")} onPress={go} />
        <Option title={t("slack.admin")} detail={t("slack.admin_about")} onPress={() => leave(props.onAsk)} />
        <If when={!platform.desktop}><Option title={t("slack.computer")} detail={t("slack.computer_about")} action={t(link.copied() ? "common.copied" : "common.copy_link")} onPress={link.copy} /></If>
        <Option title={t("slack.later")} detail={t("slack.later_about")} onPress={() => leave(props.onLater)} />
      </Options>
    </Panel>
  );
}

/** For someone whose company lets only a Slack admin add apps: what to send them, and what to do meanwhile. */
export function AskAdmin(props: { back: Back; visit: SlackVisit; onSetUp: () => void }) {
  const link = () => serverUrl(PUBLIC_PAGE);
  const message = createCopy(() => `${t("slack.ask_message")}\n${link()}`);
  const send = () => { message.copy(); setAskedAdmin(true); };
  const before = untracked(askedAdmin);
  /** The page of a computer keeps its words while the member is on it: only the button says that the message is copied. */
  const waits = () => dense() ? before : askedAdmin();
  return (
    <Page
      narrow
      back={props.back}
      title={t(waits() ? "slack.waiting" : "slack.ask")}
      note={t(waits() ? "slack.waiting_about" : "slack.ask_about")}
      foot={
        <>
          <If when={!waits()}><Cta label={t("slack.copy_message")} copied={message.copied()} onPress={send} /></If>
          <If when={askedAdmin()}>
            <Cta look={waits() ? "solid" : "pale"} label={t("slack.meanwhile")} onPress={props.onSetUp} />
            <Cta look="plain" label={t("slack.connect")} onPress={props.visit.go} />
          </If>
        </>
      }
    >
      <View class={`gap-4 ${dense() ? "" : "pt-6"}`}>
        <Each of={["slack.does_work", "slack.does_ask"] as const}>
          {(line) => (
            <View class="flex-row items-start gap-3">
              <View class="h-6 w-6 items-center justify-center"><Icon name="check" size={20} class="tint-success" /></View>
              <Text class="shrink flex-1 text-pretty text-base leading-6 text-foreground">{t(line())}</Text>
            </View>
          )}
        </Each>
      </View>
      <Card class="mt-6 gap-1 px-4 py-3.5">
        <View class="flex-row items-center justify-between gap-3">
          <Text class="shrink text-sm leading-5 text-muted-foreground">{t("slack.message_label")}</Text>
          <If when={waits()}><TextButton label={t(message.copied() ? "common.copied" : "slack.copy_message")} onPress={send} /></If>
        </View>
        <Text class="select-text text-[15px] leading-[22px] text-foreground">{t("slack.ask_message")}</Text>
        <Text class="select-text text-[15px] leading-[22px] text-link">{link().replace(/^https?:\/\//, "")}</Text>
      </Card>
    </Page>
  );
}
