import { PageNotice } from "@/components/app/PageNotice";
import type { AppStatus } from "@/components/app/useAppStatus";

/**
 * Shown on Home and Settings while the server must be restarted because the
 * Node.js binary it runs from was removed (#309). Until then, routes the
 * server has not built yet may never answer, and designs are refused.
 */
export function RestartNotice({ status }: { status: AppStatus | null }) {
  if (!status?.server?.restartRequired) return null;
  return (
    <PageNotice tone="alert" title="Restart CreatorBrio to keep working">
      Node.js was updated on this computer while CreatorBrio was running. Designing is paused and some pages may not load until you stop CreatorBrio and start it
      again (for example with /stop and /start). Your projects are kept.
    </PageNotice>
  );
}
