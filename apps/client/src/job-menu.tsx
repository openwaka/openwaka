import { platform, signal, type JSX } from "nsh";
import { t } from "nsh/i18n";
import { ContextMenu, Field, FieldLabel, Input, type InputRef } from "nsh-ui";

import type { Job } from "../../../packages/protocol/src/api";
import { seenText, type Jobs } from "./jobs";
import { Choices, Form, HoldMenu, lasting, type Choice } from "./page-parts";
import { dense, onOpening, Panel, wide } from "./ui";

/** The server cuts a longer title. */
const TITLE_MAX = 80;

/** What the member can do with a conversation besides reading it. Renaming and deleting ask first. */
export type JobActions = Pick<Jobs, "pin" | "unarchive"> & { rename: (job: Job) => void; archive: (job: Job) => void; remove: (job: Job) => void };

/**
 * The same choices everywhere: in a list and in the conversation's own options. What concerns only the member's conversation needs
 * one, so a task that nobody has talked about can only be deleted. One that waits for an answer cannot be put away.
 */
export function jobChoices(job: Job, acts: JobActions): Choice[] {
  const { conversation, archivedAt, pinnedAt, state, from } = job;
  return [
    ...(conversation ? [{ id: "rename", label: t("job.rename"), onPress: () => acts.rename(job) }] : []),
    ...(conversation && !archivedAt ? [{ id: "pin", label: t(pinnedAt ? "job.unpin" : "job.pin"), onPress: () => void acts.pin(job, !pinnedAt) }] : []),
    ...(conversation && archivedAt ? [{ id: "unarchive", label: t("job.unarchive"), onPress: () => void acts.unarchive(job) }] : []),
    ...(conversation && !archivedAt && state !== "asks" ? [{ id: "archive", label: t("job.archive"), onPress: () => acts.archive(job) }] : []),
    ...(conversation || !from ? [{ id: "delete", label: t(from ? "job.delete_talk" : "job.delete"), danger: true, onPress: () => acts.remove(job) }] : []),
  ];
}

/** Has them for a conversation in a list: on a phone for a held finger, and on a computer under a right click, where `onOpen` hears that they show. */
export function JobMenu(props: { job: Job; acts: JobActions; onOpen?: (open: boolean) => void; children: JSX.Element }) {
  const choices = () => jobChoices(props.job, props.acts);
  if (!platform.desktop) return <HoldMenu title={props.job.title} note={seenText(props.job)} choices={choices()}>{props.children}</HoldMenu>;
  return <ContextMenu disabled={!choices().length} contentClass="min-w-44" trigger={props.children} onOpenChange={({ open }) => props.onOpen?.(open)}><Choices of={choices()} /></ContextMenu>;
}

/** Asks for another name of a conversation. Only the member sees it. */
export function RenamePanel(props: { job: Job | null; onSave: (job: Job, title: string) => void; onClose: () => void }) {
  const title = signal("");
  let name: InputRef | undefined;
  const job = lasting(() => props.job);
  onOpening(() => props.job !== null, () => title.set(props.job!.title));
  const words = () => title().trim();
  const save = () => {
    const now = props.job;
    if (!now || !words()) return;
    props.onClose();
    if (words() !== now.title) props.onSave(now, words());
  };
  return (
    <Panel open={props.job !== null} title={t("job.rename_title")} note={job()?.task ? t("job.rename_about") : undefined} size={440} onClose={props.onClose} onShown={() => name?.focus()}>
      <Form action={t("tasks.save")} ready={Boolean(words())} onAction={save} onClose={props.onClose}>
        <Field>
          <FieldLabel>{t("job.name")}</FieldLabel>
          <Input
            ref={name} testID="job-name" accessibilityLabel={t("job.name")} autoFocus={wide()} selectTextOnFocus maxLength={TITLE_MAX} value={title()} onChange={({ value }) => title.set(value)} onSubmit={save}
            class={dense() ? "" : "h-[50px] rounded-[14px] px-4"}
          />
        </Field>
      </Form>
    </Panel>
  );
}
