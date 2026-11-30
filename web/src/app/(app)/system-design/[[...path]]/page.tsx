import { SystemDesignRoute } from "@/features/legacy-routes/SystemDesignRoute";
import { PrinciplesPage } from "@/features/system-design/PrinciplesPage";
import { LivePage } from "@/features/system-design/live/LivePage";

export default async function Page({ params, searchParams }: { params: Promise<{ path?: string[] }>; searchParams: Promise<{ session?: string; case?: string }> }) {
  const { path = [] } = await params;
  if (path.join("/") === "principles") return <PrinciplesPage />;
  const { session, case: caseId } = await searchParams;
  if (path[0] === "live") return <LivePage id={path[1]} caseId={caseId} />;
  return <SystemDesignRoute view={path.join("/") || "home"} sessionId={session} />;
}
