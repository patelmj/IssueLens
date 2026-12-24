import { Suspense } from "react";
import { LogicClient } from "./logic-client";

export default function LogicPage() {
  return (
    <Suspense fallback={null}>
      <LogicClient />
    </Suspense>
  );
}
