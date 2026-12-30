import type { JSX } from "nsh";

import { placeName } from "./sidebar";
import { Page, type Back } from "./ui";

// Stand-ins until these pages arrive from their own branches. Then App.tsx imports them from their files, and this one goes.
type PageProps = { back: Back | null };
const page = (name: "activity" | "goals" | "tasks" | "skills") => (props: PageProps): JSX.Element => <Page testID={name} back={props.back} title={placeName(name)}>{null}</Page>;

export const ActivityPage = page("activity");
export const GoalsPage = page("goals");
export const TasksPage = page("tasks");
export const SkillsPage = page("skills");
