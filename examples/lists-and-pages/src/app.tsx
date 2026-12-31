import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ScreensProvider } from "@metaobjectsdev/react";
import { AppPages } from "./generated/screens.pages";
import { screens } from "./screens";

createRoot(document.getElementById("app")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <ScreensProvider screens={screens}>
      <nav><a href="/courses">Courses</a> <a href="/teachers">Teachers</a></nav>
      <main><AppPages otherwise={<p>There is no such page.</p>} /></main>
    </ScreensProvider>
  </QueryClientProvider>,
);
