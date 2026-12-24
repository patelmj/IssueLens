"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

const TABS = [
  { label: "Table", href: "/plan" },
  { label: "Matrix", href: "/plan/matrix" },
  { label: "Board", href: "/plan/board" },
  { label: "Logic", href: "/plan/logic" },
];

export function PlanTabs() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const repoId = searchParams.get("repo_id");

  return (
    <div
      className="flex items-center gap-0.5 rounded-[9px] border border-(--color-border) bg-(--color-surface) p-0.5"
      data-testid="plan-tabs"
    >
      {TABS.map(({ label, href }) => (
        <Link
          key={href}
          href={repoId ? `${href}?repo_id=${encodeURIComponent(repoId)}` : href}
          aria-current={pathname === href ? "page" : undefined}
          className={`rounded-[7px] px-2.5 py-1 transition-all duration-150 ${
            pathname === href
              ? "bg-(--accent-tint) font-medium text-(--color-primary)"
              : "text-(--color-text-muted) hover:text-(--color-text)"
          }`}
        >
          {label}
        </Link>
      ))}
    </div>
  );
}
