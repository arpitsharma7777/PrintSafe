import { createBrowserRouter } from "react-router-dom";
import { LandingPage } from "./pages/LandingPage";
import { ExpiredPage } from "./pages/ExpiredPage";
import { ErrorPage } from "./pages/ErrorPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { ProtectedRoute } from "./components/auth/ProtectedRoute";

const loadingPage = <p role="status" className="p-6 text-center text-sm">Loading page…</p>;

export const router = createBrowserRouter([
  {
    path: "/",
    element: <LandingPage />,
  },
  {
    path: "/login",
    hydrateFallbackElement: loadingPage,
    lazy: async () => ({ Component: (await import("./pages/LoginPage")).LoginPage }),
  },
  {
    path: "/register",
    hydrateFallbackElement: loadingPage,
    lazy: async () => ({ Component: (await import("./pages/RegisterShopPage")).RegisterShopPage }),
  },
  {
    path: "/dashboard/:shopSlug?",
    hydrateFallbackElement: loadingPage,
    element: (
      <ProtectedRoute />
    ),
    children: [
      {
        path: "",
        lazy: async () => ({ Component: (await import("./pages/QueuePage")).QueuePage }),
      },
    ],
  },
  {
    path: "/session/:sessionId",
    hydrateFallbackElement: loadingPage,
    lazy: async () => ({ Component: (await import("./pages/SessionEntryPage")).SessionEntryPage }),
  },
  {
    path: "/status/:jobId",
    hydrateFallbackElement: loadingPage,
    lazy: async () => ({ Component: (await import("./pages/LiveStatusPage")).LiveStatusPage }),
  },
  {
    path: "/expired",
    element: <ExpiredPage />,
  },
  {
    path: "/error",
    element: <ErrorPage />,
  },
  {
    path: "*",
    element: <NotFoundPage />,
  },
]);
