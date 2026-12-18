"use client";
import { useEffect } from "react";
import { notFound } from "next/navigation";
import { rememberLeetcodeTab } from "@/lib/nav";
import { LEETCODE_TABS } from "@/lib/sections";
import { SenpaiPage } from "@/features/senpai/SenpaiPage";
import { TodayPage } from "./TodayPage";
import { DiscoverPage } from "./DiscoverPage";
import { TopicsPage } from "./TopicsPage";
import { InsightsPage } from "./InsightsPage";
import { PlaybookPage } from "./PlaybookPage";
import { HistoryPage } from "./HistoryPage";
import { ProblemsPage } from "./ProblemsPage";
import { SettingsPage } from "./SettingsPage";
import { FasanaraPage } from "@/features/fasanara/FasanaraPage";
import { QuickfirePage } from "./QuickfirePage";
import { VisualisePage } from "./VisualisePage";
import { SprintModal } from "@/features/run/SprintModal";
import { navigate } from "@/lib/navigate";

const PAGES: Record<string, (rest: string[]) => React.ReactNode> = {
  today: () => <TodayPage />,
  senpai: () => <SenpaiPage />,
  discover: () => <DiscoverPage />,
  topics: () => <TopicsPage />,
  insights: () => <InsightsPage />,
  playbook: () => <PlaybookPage />,
  history: () => <HistoryPage />,
  problems: () => <ProblemsPage />,
  settings: () => <SettingsPage />,
  fasanara: (rest) => <FasanaraPage view={rest[0]} />,   // temporary, not a tab: linked from the sidebar while the focus is on
  practice: () => <QuickfirePage />,
  sprint: () => <SprintModal onClose={() => navigate("/leetcode/today")} />,
  visualise: (rest) => <VisualisePage topic={rest[0]} />,
};

export function LeetcodeRoute({ tab, rest = [] }: { tab: string; rest?: string[] }) {
  const isTab = LEETCODE_TABS.some((t) => t.id === tab);
  const known = isTab || tab === "sprint" || tab === "fasanara";
  useEffect(() => { if (isTab) rememberLeetcodeTab(tab); }, [tab, isTab]);
  if (!known) notFound();
  const Page = PAGES[tab];
  return <section className="tab">{Page ? Page(rest) : <p className="empty">Coming soon.</p>}</section>;
}
