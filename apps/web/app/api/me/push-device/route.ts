import { registerPushDevice } from "@/lib/api/push-device";

export const dynamic = "force-dynamic";

/** The app on a phone gives the token that Waka notifies it with. */
export const POST = (request: Request) => registerPushDevice(request);
