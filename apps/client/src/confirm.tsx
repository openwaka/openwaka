import { batch, platform, signal } from "nsh";
import { AlertDialog as SystemAlert } from "nsh/base";
import { t } from "nsh/i18n";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "nsh-ui";

import { note } from "./notes";

/** `mild` is for what takes nothing away. */
type Question = { title: string; about: string; yes: string; mild?: boolean };

const open = signal(false);
/** Stays while the dialog fades out, so its words do too. */
const asked = signal<Question | null>(null);
let answer: ((yes: boolean) => void) | null = null;

function settle(yes: boolean) {
  open.set(false);
  answer?.(yes);
  answer = null;
}

/** Asks before something is taken away, or happens to others: with the system's alert on a phone, and on a computer in `ConfirmDialog`. */
export async function confirm(question: Question): Promise<boolean> {
  if (!platform.desktop) {
    const { action } = await SystemAlert.show({
      title: question.title, description: question.about,
      actions: [{ id: "no", label: t("common.cancel"), role: "cancel" }, { id: "yes", label: question.yes, role: question.mild ? undefined : "destructive" }],
    });
    return action === "yes";
  }
  settle(false);
  return new Promise((resolve) => {
    answer = resolve;
    batch(() => { asked.set(question); open.set(true); });
  });
}

/** Holds the question of `confirm` on a computer. The app has one, over every page. */
export const ConfirmDialog = () => (
  // A press on the action closes the dialog before it says so itself. Only the reason tells it from Escape.
  <AlertDialog open={open()} onOpenChange={({ open: next, reason }) => { if (!next) settle(reason === "select"); }}>
    <AlertDialogContent class="max-w-[440px]">
      <AlertDialogHeader>
        <AlertDialogTitle>{asked()?.title ?? ""}</AlertDialogTitle>
        <AlertDialogDescription>{asked()?.about ?? ""}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
        <AlertDialogAction variant={asked()?.mild ? "default" : "destructive"}>{asked()?.yes ?? ""}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);

/** Says that something the person has just asked for did not work: in passing on a computer, and with the alert of a phone. */
export function report(title: string) {
  if (platform.desktop) void note(title, { kind: "error", duration: 8_000 });
  else void SystemAlert.show({ title, actions: [{ id: "close", label: t("common.close"), role: "cancel" }] });
}
