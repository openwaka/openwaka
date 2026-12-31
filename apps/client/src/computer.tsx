import { cleanup, effect, lifecycle, platform, signal, Storage, Text, View } from "nsh";
import { Application, isAvailable, titleBar, Tray, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { checkForUpdate, downloadUpdate, installAndRestart } from "nsh/updater";
import { Button, Dialog, DialogContent, Field, FieldContent, FieldDescription, FieldLabel, Switch } from "nsh-ui";

import trayIcon from "../assets/tray.svg";
import { Mark } from "./mark";
import { asksToNotify, loadNotifications, notifies, permission, setNotifies } from "./notify";
import { Card, divided, IconButton, Page, ROW, Trouble, updateReady, type Back } from "./ui";

const STAYS = "stays";
const UPDATE_MS = 6 * 60 * 60_000;
const WINDOWS = platform.os === "windows";

/** Closing the window only hides it, so that Setall can still tell the person what waits for them. */
export const stays = signal(true);
const atLogin = signal(false);

const main = () => Window.get("main");
export const showWindow = () => main()?.focus();
export const hideWindow = () => main()?.hide();

/** What a desktop app does besides its window: its icon in the menu bar or the notification area, notifications and new versions. */
export function startOnComputer() {
  loadNotifications();
  if (!isAvailable) return;
  void Storage.getItem(STAYS).then((kept) => stays.set(kept !== "no"));
  // The person can change it in the system's settings.
  effect(() => { lifecycle(); void Application.launchAtLogin().then(atLogin.set); });
  Application.setQuitMode("lastWindowClosed");
  Application.on("reopen", showWindow);
  effect(() => Tray.set(stays() ? {
    // Windows shows the app's own icon there, and a Mac the mark alone.
    icon: platform.os === "macos" ? trayIcon : undefined, onClick: showWindow, menu: [{ label: t("computer.open"), onSelect: showWindow }, { role: "quit" }],
  } : null));
  void loadUpdate();
  const timer = setInterval(() => void loadUpdate(), UPDATE_MS);
  cleanup(() => clearInterval(timer));
}

/** The day on which the person put the bar about a new version away. */
const UPDATE_HIDDEN = "update-hidden";
const today = () => new Date().toDateString();
let downloaded = false;

/** Downloads a newer version while the person works. It waits for them to restart, and is brought up again on another day when they put it off. */
async function loadUpdate() {
  if (updateReady()) return;
  if (!downloaded) {
    const update = await checkForUpdate().catch(() => null);
    if (!update?.canInstall) return;
    downloaded = await downloadUpdate().then(() => true).catch(() => false);
  }
  if (downloaded && await Storage.getItem(UPDATE_HIDDEN) !== today()) updateReady.set(true);
}
function hideUpdate() {
  updateReady.set(false);
  void Storage.setItem(UPDATE_HIDDEN, today());
}

/** Says that a newer version waits, at the top of the window and beside its own buttons. */
export function UpdateBar() {
  const failed = signal(false);
  return (
    <View testID="update-bar" desktop={{ windowDrag: true }} class="min-h-11 flex-row items-center gap-3 bg-pale/60 py-1.5" style={{ paddingLeft: titleBar().left + 16, paddingRight: Math.max(titleBar().right, 12) }}>
      <Text accessibilityLiveRegion="polite" class="shrink flex-1 text-sm leading-5 text-foreground">{t(failed() ? "computer.update_failed" : "computer.update")}</Text>
      <Button size="sm" onPress={() => { failed.set(false); void installAndRestart().catch(() => failed.set(true)); }}>{t("computer.restart")}</Button>
      <IconButton icon="x" size={16} label={t("common.close")} onPress={hideUpdate} />
    </View>
  );
}

/** Asks once whether Setall may notify them here, when they have reached the home page. */
export function NotifyPanel(props: { ready: boolean }) {
  return (
    <Dialog open={props.ready && asksToNotify()} onOpenChange={({ open }) => { if (!open) void setNotifies(false); }} accessibilityLabel={t("computer.ask")}>
      <DialogContent closeButton={false} class="max-w-[400px] items-center gap-0 p-7">
        <Mark size={48} />
        <Text role="header" class="pt-5 text-pretty text-center text-lg font-semibold leading-[26px] text-foreground">{t("computer.ask")}</Text>
        <Text class="pb-5 pt-1 text-pretty text-center text-sm leading-5 text-muted-foreground">{t("computer.ask_about")}</Text>
        <View class="w-full gap-2">
          <Button onPress={() => void setNotifies(true)}>{t("computer.turn_on")}</Button>
          <Button variant="ghost" labelClass="text-link" onPress={() => void setNotifies(false)}>{t("computer.not_now")}</Button>
        </View>
      </DialogContent>
    </Dialog>
  );
}

/** One thing the person can turn on or off. Its words turn it too. `trouble` says why it did not. */
const Setting = (props: { testID: string; title: string; about: string; on: boolean; disabled?: boolean; trouble?: string | false; class?: string; onChange: (on: boolean) => void }) => (
  <Field testID={props.testID} orientation="horizontal" disabled={props.disabled} class={`items-center px-5 py-2.5 ${ROW} ${props.class ?? ""}`}>
    <FieldContent>
      <FieldLabel>{props.title}</FieldLabel>
      <FieldDescription class={`text-[13px] leading-5 ${props.disabled ? "opacity-50" : ""}`}>{props.about}</FieldDescription>
      <Trouble text={props.trouble} />
    </FieldContent>
    <Switch checked={props.on} accessibilityLabel={props.title} onChange={({ checked }) => props.onChange(checked)} />
  </Field>
);

/** What Setall may do on this computer. */
export function ComputerPage(props: { back: Back | null }) {
  const failed = signal(false);
  async function openAtLogin(on: boolean) {
    await Application.setLaunchAtLogin(on).catch(() => null);
    atLogin.set(await Application.launchAtLogin());
    failed.set(atLogin() !== on);
  }
  const keep = (on: boolean) => { stays.set(on); void Storage.setItem(STAYS, on ? "yes" : "no"); };
  const notifyAbout = () => permission() === "unavailable" ? "computer.unavailable" : permission() === "denied" ? "computer.notify_denied" : "computer.notify_about";
  /** What went wrong with one setting is over once the person changes another. */
  const setting = (act: (on: boolean) => unknown) => (on: boolean) => { failed.set(false); void act(on); };
  return (
    <Page testID="computer" back={props.back} title={t("computer.title")}>
      <Card>
        <Setting testID="set-notify" title={t("computer.notify")} about={t(notifyAbout())} on={notifies()} disabled={permission() === "unavailable"} onChange={setting(setNotifies)} />
        <Setting testID="set-login" class={divided(1)} title={t(WINDOWS ? "computer.login_windows" : "computer.login")} about={t("computer.login_about")} on={atLogin()} trouble={failed() && t("computer.login_failed")} onChange={setting(openAtLogin)} />
        <Setting testID="set-stays" class={divided(1)} title={t("computer.stays")} about={t(WINDOWS ? "computer.stays_about_windows" : "computer.stays_about")} on={stays()} onChange={setting(keep)} />
      </Card>
    </Page>
  );
}
