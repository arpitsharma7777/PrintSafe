import { createBrowserRouter } from "react-router-dom";
import { LandingPage } from "./pages/LandingPage";
import { QueuePage } from "./pages/QueuePage";
import { SessionEntryPage } from "./pages/SessionEntryPage";
import { LiveStatusPage } from "./pages/LiveStatusPage";
import { ExpiredPage } from "./pages/ExpiredPage";
import { ErrorPage } from "./pages/ErrorPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { LoginPage } from "./pages/LoginPage";
import { ProtectedRoute, ShopDashboardRedirect } from "./components/auth/ProtectedRoute";

export const router = createBrowserRouter([
  {
    path: "/",
    element: <LandingPage />,
  },
  {
    path: "/login",
    element: <LoginPage />,
  },
  {
    path: "/dashboard",
    element: <ShopDashboardRedirect />,
  },
  {
    path: "/dashboard/:shopSlug",
    element: (
      <ProtectedRoute />
    ),
    children: [
      {
        path: "",
        element: <QueuePage />,
      },
    ],
  },
  {
    path: "/session/:sessionId",
    element: <SessionEntryPage />,
  },
  {
    path: "/status/:jobId",
    element: <LiveStatusPage />,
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
