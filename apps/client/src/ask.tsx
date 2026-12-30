import { platform, signal } from "nsh";
import { AlertDialog as SystemAlert } from "nsh/base";
import { t } from "nsh/i18n";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, toast } from "nsh-ui";

type Question = { title: string; about?: string; action: string; danger?: boolean };
type Asked = Question & { answer: (yes: boolean) => void };

/** The last question stays, so that its words do not go before the dialog has closed. */
const asked = signal<Asked | null>(null);
const open = signal(false);

function settle(yes: boolean) {
  open.set(false);
  asked()?.answer(yes);
}

/** Asks before something happens that cannot be taken back or that others would notice. A phone asks with its own alert. */
export async function confirm(question: Question): Promise<boolean> {
  if (!platform.desktop) {
    const { action } = await SystemAlert.show({
      title: question.title, description: question.about,
      actions: [{ id: "no", label: t("common.cancel"), role: "cancel" }, { id: "yes", label: question.action, role: question.danger ? "destructive" : undefined }],
    });
    return action === "yes";
  }
  if (open()) settle(false);
  return new Promise((answer) => { asked.set({ ...question, answer }); open.set(true); });
}

/** Says what became of something that the person has just asked for: in passing on a computer, and with the alert of a phone. */
export function report(title: string) {
  if (platform.desktop) void toast(title, { kind: "error", duration: 8_000 });
  else void SystemAlert.show({ title, actions: [{ id: "close", label: t("common.close"), role: "cancel" }] });
}

/** Where a computer shows the question. It stands once, at the root of the app. */
export const Questions = () => (
  <AlertDialog open={open()} onOpenChange={({ open: next }) => { if (!next && open()) settle(false); }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{asked()?.title}</AlertDialogTitle>
        <If when={asked()?.about}>{(about) => <AlertDialogDescription>{about()}</AlertDialogDescription>}</If>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
        <AlertDialogAction variant={asked()?.danger ? "destructive" : "default"} onPress={() => settle(true)}>{asked()?.action}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);
