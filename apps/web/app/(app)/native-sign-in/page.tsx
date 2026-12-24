import { Suspense } from "react";

import { NativeSignInView } from "./native-sign-in-view";

export default function NativeSignInPage() {
  return (
    <Suspense fallback={null}>
      <NativeSignInView />
    </Suspense>
  );
}
