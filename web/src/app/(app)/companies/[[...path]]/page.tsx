import { notFound } from "next/navigation";
import { CompaniesHome } from "@/features/companies/CompaniesHome";
import { FasanaraPage } from "@/features/fasanara/FasanaraPage";

export default async function Page({ params }: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await params;
  if (!path.length) return <CompaniesHome />;
  if (path[0] === "fasanara" && path.length <= 2) return <FasanaraPage view={path[1]} />;
  notFound();
}
