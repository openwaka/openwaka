import { Suspense } from "react";

import { SetupView } from "@/components/setup-view";

export default function SetupPage() {
  return (
    <Suspense>
      <SetupView />
    </Suspense>
  );
}
