import { ConnectApi } from "./connect-api";

export const metadata = { referrer: "no-referrer" };

export default async function ConnectApiPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <ConnectApi key={token} token={token} />;
}
